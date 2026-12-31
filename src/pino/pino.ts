import pino, {
  DestinationStream,
  Logger as PinoBaseLogger,
  LoggerOptions as PinoLoggerOptions,
  multistream,
} from "pino";
import {
  isLogRecordTransport,
  Logging,
  MiniLogger,
  resolveTransportList,
  ROOT_CONTEXT_SYMBOL,
  stripReservedLogMeta,
} from "../logging";
import {
  Logger,
  LoggerFactory,
  LogMeta,
  LogRecord,
  LoggingConfig,
  StringLike,
} from "../types";
import { LogLevel, LoggingMode } from "../constants";
import { getObjectName, isClass, isFunction, isInstance } from "../utils";

type PinoLogMethod = LogLevel;

const PinoCustomLevels: Record<LogLevel, number> = {
  [LogLevel.benchmark]: 100,
  [LogLevel.fatal]: 90,
  [LogLevel.critical]: 80,
  [LogLevel.error]: 70,
  [LogLevel.warn]: 60,
  [LogLevel.info]: 50,
  [LogLevel.verbose]: 40,
  [LogLevel.debug]: 30,
  [LogLevel.trace]: 20,
  [LogLevel.silly]: 10,
};

const toPinoLevel = (level?: LogLevel): PinoLogMethod => level ?? LogLevel.info;

const fromPinoLevel = (level?: string): LogLevel | undefined => {
  if (!level) return undefined;
  return Object.values(LogLevel).includes(level as LogLevel)
    ? (level as LogLevel)
    : undefined;
};

const isLogLevel = (value: unknown): value is LogLevel =>
  typeof value === "string" &&
  (Object.values(LogLevel) as string[]).includes(value);

const isoTimeFragment = (): string => `,"time":"${new Date().toISOString()}"`;

const joinContext = (segments: string[], separator: string): string => {
  if (!segments.length) return "Logger";
  return segments.join(separator);
};

const buildPinoOptions = (
  context: string,
  config: LoggingConfig
): PinoLoggerOptions => {
  const passthrough = (config.pinoOptions || {}) as Record<string, unknown>;
  const options = {
    ...passthrough,
    level: toPinoLevel(config.level),
    name: context,
    customLevels: PinoCustomLevels,
    useOnlyCustomLevels: true,
  } as PinoLoggerOptions & {
    customLevels: Record<LogLevel, number>;
    useOnlyCustomLevels: boolean;
  };
  options.timestamp = config.timestamp ? isoTimeFragment : false;
  return options;
};

/**
 * @description Tests whether a candidate transport can act as a Pino destination stream.
 * @summary Rejects non-objects, record-aware transports (via {@link isLogRecordTransport}), and objects whose `write` property is not callable or whose `write` getter throws. Used by the constructor to keep record-aware transports out of Pino's destination list and to drop malformed string-only entries.
 * @param {unknown} candidate - The configured transport to test.
 * @returns {boolean} `true` when the candidate is a non-record-aware object with a callable `write`.
 */
const isDestinationStream = (
  candidate: unknown
): candidate is DestinationStream => {
  if (!candidate || typeof candidate !== "object") return false;
  if (isLogRecordTransport(candidate)) return false;
  try {
    return typeof (candidate as DestinationStream).write === "function";
  } catch {
    return false;
  }
};

/**
 * @description Flushes every underlying Pino destination stream and aggregates their results.
 * @summary Invokes each stream's optional `flush` hook, supporting callback-style (`flush(cb)`), Promise-returning (`flush()` returning a thenable), and synchronous/absent flushes. Each `flush` getter lookup and invocation is guarded (a throwing getter or call is reported as that stream's error), every stream is awaited before completion, and the first error encountered is propagated to `cb`; later errors are ignored. A stream with no flushable `flush` settles immediately.
 * @param {DestinationStream[]} streams - The deduplicated destination streams backing the combined multistream.
 * @param {function(Error): void} [cb] - Optional callback invoked once every stream has settled, with the first error if any.
 * @returns {void}
 */
const flushDestinationStreams = (
  streams: DestinationStream[],
  cb?: (err?: Error) => void
): void => {
  let pending = streams.length;
  let firstError: Error | undefined;
  let completed = false;
  const complete = (): void => {
    if (completed) return;
    completed = true;
    if (cb) cb(firstError);
  };
  if (pending === 0) {
    complete();
    return;
  }
  const settle = (err?: unknown): void => {
    if (err && !firstError) {
      firstError = err instanceof Error ? err : new Error(String(err));
    }
    pending -= 1;
    if (pending === 0) complete();
  };
  streams.forEach((stream) => {
    let settled = false;
    const done = (err?: unknown): void => {
      if (settled) return;
      settled = true;
      settle(err);
    };
    let flushFn: unknown;
    try {
      flushFn = (stream as unknown as { flush?: unknown }).flush;
    } catch (err) {
      done(err);
      return;
    }
    if (typeof flushFn !== "function") {
      done();
      return;
    }
    try {
      if ((flushFn as { length?: number }).length === 0) {
        const result = (
          flushFn as (callback?: (err?: unknown) => void) => unknown
        ).call(stream, done);
        if (
          result !== null &&
          result !== undefined &&
          typeof (result as PromiseLike<unknown>).then === "function"
        ) {
          (result as PromiseLike<unknown>).then(
            () => done(),
            (err) => done(err)
          );
        } else {
          done();
        }
      } else {
        const result = (
          flushFn as (callback: (err?: Error) => void) => unknown
        ).call(stream, (err?: Error) => done(err));
        if (
          result !== null &&
          result !== undefined &&
          typeof (result as PromiseLike<unknown>).then === "function"
        ) {
          (result as PromiseLike<unknown>).then(
            () => done(),
            (err) => done(err)
          );
        }
      }
    } catch (err) {
      done(err);
    }
  });
};

const activeDestinationStreams = new WeakSet<object>();

const reportDestinationError = (
  stream: DestinationStream,
  error: unknown
): void => {
  try {
    const candidate = stream as unknown as {
      emit?: unknown;
      listenerCount?: unknown;
    };
    if (typeof candidate.emit !== "function") return;
    const listeners =
      typeof candidate.listenerCount === "function"
        ? (candidate.listenerCount as (event: string) => number).call(
            stream,
            "error"
          )
        : 0;
    if (listeners > 0) {
      (candidate.emit as (event: string, err: unknown) => unknown).call(
        stream,
        "error",
        error
      );
    }
  } catch {
    return;
  }
};

const guardDestinationStream = (
  stream: DestinationStream
): DestinationStream => {
  const target = stream as unknown as Record<string | symbol, unknown>;
  let originalWrite: unknown;
  try {
    originalWrite = target.write;
  } catch {
    return stream;
  }
  if (typeof originalWrite !== "function") return stream;
  const descriptor = Object.getOwnPropertyDescriptor(stream, "write");
  if (descriptor && !descriptor.configurable && !descriptor.writable) {
    return stream;
  }
  return new Proxy(stream as object, {
    get(obj, prop) {
      if (prop === "write") {
        return (chunk: string): void => {
          if (activeDestinationStreams.has(obj)) return;
          activeDestinationStreams.add(obj);
          try {
            (originalWrite as (this: unknown, msg: string) => void).call(
              obj,
              chunk
            );
          } catch (error) {
            reportDestinationError(stream, error);
          } finally {
            activeDestinationStreams.delete(obj);
          }
        };
      }
      const value = Reflect.get(obj, prop, obj);
      if (prop === "constructor") return value;
      return typeof value === "function" ? value.bind(obj) : value;
    },
  }) as DestinationStream;
};

/**
 * @description Builds the Pino destination from configured transports.
 * @summary Returns `undefined` when no transports are configured, deduplicates the list with {@link resolveTransportList}, and filters to valid destination streams with {@link isDestinationStream} (dropping record-aware transports and entries with a missing/throwing/non-callable `write`). Each retained stream is wrapped by a guarded Proxy whose `write` delegates to the configured stream: synchronous throws from the native destination are caught and never escape into the application, a reentrancy guard prevents recursive writes or duplicate emission while a write is active, and any existing `'error'` listeners on the stream are notified safely. A single configured stream is returned as that guarded Proxy (delegating all other property access to the configured stream); multiple streams are combined with Pino's `multistream` over the guarded streams and given an aggregating `flush(cb)` backed by {@link flushDestinationStreams} that flushes every underlying destination, waits for all of them, and propagates the first error.
 * @param {DestinationStream[]} [transports] - The configured string-only transports.
 * @returns {DestinationStream | undefined} The single guarded destination, aggregated multistream, or `undefined`.
 */
const buildDestination = (
  transports?: DestinationStream[]
): DestinationStream | undefined => {
  if (!transports || transports.length === 0) return undefined;
  const streams = resolveTransportList(transports).filter(
    isDestinationStream
  ) as DestinationStream[];
  const guarded = streams.map(guardDestinationStream);
  if (guarded.length <= 1) return guarded[0];
  const combined = multistream(guarded.map((stream) => ({ stream })));
  (
    combined as DestinationStream & {
      flush?: (cb?: (err?: Error) => void) => void;
    }
  ).flush = (cb?: (err?: Error) => void) => flushDestinationStreams(streams, cb);
  return combined;
};

/**
 * @description A logger that is powered by the Pino logging library.
 * @summary This class extends {@link MiniLogger} and uses Pino as its underlying logging engine. Native `child()` bindings are passed through the effective metadata filter chain so credentials and auth headers are redacted before reaching Pino, and errors serialized into native Pino payloads are redacted copies while record-aware transports still receive the live {@link Error}. Destination writes are isolated by the guarded proxy built in {@link buildDestination}: a throwing native destination stream cannot throw into application code, reentrant writes are suppressed to prevent recursion or duplicate emission, and existing stream `'error'` listeners are notified safely.
 * @param {string} [context] - The context (typically the class name) that this logger is associated with.
 * @param {Partial<LoggingConfig>} [conf] - Optional configuration to override global settings.
 * @param {PinoBaseLogger} [driver] - An optional, pre-existing Pino logger instance to use.
 * @class PinoLogger
 */
export class PinoLogger extends MiniLogger implements Logger {
  protected pino: PinoBaseLogger;
  private emitting = false;

  constructor(
    context?: string,
    conf?: Partial<LoggingConfig>,
    driver?: PinoBaseLogger
  ) {
    super(context, conf);
    if (driver) {
      this.pino = driver;
      const derivedLevel = fromPinoLevel(driver.level);
      if (derivedLevel) this.setConfig({ level: derivedLevel });
      return;
    }

    const globalConfig = Logging.getConfig();
    const config = Object.assign(
      {},
      globalConfig,
      this.conf || {}
    ) as LoggingConfig<DestinationStream>;

    const separator =
      (config.contextSeparator as string) ||
      (Logging.getConfig().contextSeparator as string);
    const contextName = joinContext(
      Array.isArray(this.context) ? this.context : [],
      separator
    );
    const options = buildPinoOptions(contextName, config);
    const hasWorkerTransport = Boolean(
      (options as { transport?: unknown }).transport
    );
    const destination = hasWorkerTransport
      ? undefined
      : buildDestination(
          (config.transports as DestinationStream[] | undefined) || undefined
        );
    this.pino = pino(options, destination);
  }

  /**
   * @description Emits a normalized record through Pino alongside configured transports.
   * @summary First delivers the filtered record to record-aware transports via {@link MiniLogger.dispatchTransports} with `recordAwareOnly: true` and `record.filteredMessage` as the rendered fallback; string-only transports are excluded from this dispatch and are instead deduplicated and wired as guarded Pino destination streams or multistream targets in the constructor (unless a native Pino worker `transport` option is configured). Guarded destination writes isolate throwing native streams (caught, never thrown into the application), suppress reentrant/duplicate emits with a reentrancy guard, and notify existing stream `'error'` listeners safely. The record is then emitted through the backing pino instance: actions carry no severity, so they are emitted through pino's `benchmark` channel - the only level that is always enabled at every configured threshold - and tagged with their `action`/`actionCode`. In `json` mode the record is passed as native structured fields using the already-filtered metadata; in `raw` mode the rendered line is preserved for backwards compatibility. Error payloads (`err` and stack) are produced through {@link MiniLogger.serializeError}, so the serialized message, stack and extra own properties are filtered while the live {@link Error} instance remains on the record for record-aware transports. Caller-supplied `meta` is sanitized with {@link stripReservedLogMeta} before merge, so reserved envelope keys are stripped and decaf/engine-owned fields remain authoritative.
   * @param {LogRecord} record - The structured record to emit.
   * @return {void}
   */
  protected override emit(record: LogRecord): void {
    if (this.emitting) return;
    this.emitting = true;
    try {
      this.emitRecord(record);
    } finally {
      this.emitting = false;
    }
  }

  private emitRecord(record: LogRecord): void {
    this.dispatchTransports(record, record.filteredMessage, true);
    const isAction = record.action !== undefined;
    const level = isAction ? LogLevel.benchmark : (record.level as LogLevel);
    const structured = record.config.format === LoggingMode.JSON;

    if (structured) {
      const payload: Record<string, unknown> = {};
      const showMeta = isAction || Boolean(record.config.meta);
      const safeMeta = stripReservedLogMeta(record.meta);
      if (showMeta && safeMeta) Object.assign(payload, safeMeta);
      if (record.correlationId !== undefined)
        payload.correlationId = record.correlationId;
      if (record.error)
        payload.err = this.serializeError(
          record.error,
          record.config,
          record.context
        );
      if (record.errorCode !== undefined) payload.errorCode = record.errorCode;
      if (record.errorName !== undefined) payload.errorName = record.errorName;
      if (isAction) {
        payload.action = record.action;
        if (record.actionCode !== undefined)
          payload.actionCode = record.actionCode;
      }
      payload.context = record.context.join(
        record.config.contextSeparator || "."
      );
      const message = isAction
        ? (record.action as string)
        : record.filteredMessage;
      this.callPino(level, payload, message);
      return;
    }

    const renderedMessage = this.renderRecord({
      ...record,
      timestamp: undefined,
    });
    const payload: Record<string, unknown> = {};
    if (record.error)
      payload.err = this.serializeError(
        record.error,
        record.config,
        record.context
      );
    if (isAction) {
      payload.action = record.action;
      if (record.actionCode !== undefined)
        payload.actionCode = record.actionCode;
    }
    if (Object.keys(payload).length === 0) {
      this.callPino(level, renderedMessage);
      return;
    }
    this.callPino(level, payload, renderedMessage);
  }

  private callPino(level: LogLevel, ...args: unknown[]): void {
    try {
      const methodName = toPinoLevel(level);
      const emitter = (this.pino as unknown as Record<string, unknown>)[
        methodName
      ];
      if (typeof emitter === "function") {
        (emitter as (...a: unknown[]) => void).apply(this.pino, args);
        return;
      }
      const fallback = (this.pino as unknown as { log?: unknown }).log;
      if (typeof fallback !== "function") return;
      if (args.length === 1 && typeof args[0] === "string") {
        (fallback as (payload: unknown) => void).call(this.pino, {
          level: methodName,
          msg: args[0],
        });
        return;
      }
      const payload =
        args[0] && typeof args[0] === "object"
          ? { ...(args[0] as Record<string, unknown>) }
          : {};
      (fallback as (payload: unknown) => void).call(this.pino, {
        ...payload,
        level: methodName,
        msg: args[1],
      });
    } catch {
      return;
    }
  }

  /**
   * @description Logs a message with the specified log level, or accepts a NestJS `LoggerService`-style `(message, context)` call.
   * @summary When the first argument is a {@link LogLevel} this behaves exactly like the internal logger. Otherwise it is treated as the NestJS `log(message, context?)` shape, resolving the trailing string as the logger context so no message is dropped.
   * @param {LogLevel|StringLike|Error} levelOrMessage - The log level or the message.
   * @param {StringLike|Error|LogMeta} [msgOrContext] - The message or the NestJS context.
   * @param {Error} [error] - Optional error when called with a level.
   * @param {LogMeta} [meta] - Optional metadata when called with a level.
   * @return {void}
   */
  override log(
    levelOrMessage: LogLevel | StringLike | Error,
    msgOrContext?: StringLike | Error | LogMeta,
    error?: Error,
    meta?: LogMeta
  ): void {
    if (isLogLevel(levelOrMessage)) {
      super.log(
        levelOrMessage,
        msgOrContext as StringLike | Error,
        error,
        meta
      );
      return;
    }
    const context =
      typeof msgOrContext === "string" ? msgOrContext : undefined;
    const target = context ? this.for(context) : this;
    target.info(levelOrMessage as StringLike | Error);
  }

  /**
   * @description Creates a child logger whose context is extended by the supplied method/class.
   * @summary In addition to extending the decaf context this creates a native `pino.child` instance: in `raw` mode it installs a `context` child binding so `for('method')` produces searchable native child bindings, while in `json` mode the child is created with empty bindings so the single top-level `context` field is not duplicated.
   * @param {string|Function|object} [method] - The method, class, instance or context name.
   * @param {Partial<LoggingConfig>} [config] - Optional configuration overrides.
   * @param {...any[]} args - Reserved for factory compatibility.
   * @return {this} A logger with the extended context.
   */
  override for(
    method?:
      | string
      | ((...args: any[]) => any)
      | { new (...args: any[]): any }
      | object
      | Partial<LoggingConfig>,
    config?: Partial<LoggingConfig>,
    ...args: any[]
  ): this {
    let contextName: string | undefined;
    let childConfig = config;
    if (typeof method === "string") {
      contextName = method;
    } else if (
      method !== undefined &&
      (isClass(method) || isInstance(method) || isFunction(method))
    ) {
      contextName = getObjectName(method);
    } else if (!childConfig && method && typeof method === "object") {
      childConfig = method as Partial<LoggingConfig>;
    }

    if (!contextName) {
      if (config === undefined) return super.for(method as any);
      return super.for(method as any, config, ...args);
    }

    const mergedConfig = childConfig
      ? { ...(this.conf || {}), ...childConfig }
      : this.conf;
    const effectiveFormat = mergedConfig?.format ?? this.config("format");
    const childPino =
      typeof this.pino.child === "function"
        ? this.pino.child(
            effectiveFormat === LoggingMode.JSON ? {} : { context: contextName }
          )
        : this.pino;
    const child = new PinoLogger(undefined, mergedConfig, childPino);
    child.baseContext = [...this.baseContext];
    child.context = [...this.getContextSegments(), contextName];
    (child as unknown as Record<symbol, unknown>)[ROOT_CONTEXT_SYMBOL] = [
      ...child.baseContext,
    ];
    return child as this;
  }

  /**
   * @description Creates a child logger using pino's native child bindings.
   * @summary Mirrors pino's `child(bindings, options)` contract while keeping the decaf context in sync. Before reaching pino, `bindings` are passed through the effective metadata filter chain by {@link MiniLogger.applyMetaFilters} (defensive clone via {@link sanitizeMeta} plus each filter's `filterMeta`), so auth headers and credentials in child bindings are redacted under the default {@link RedactingFilter}. If filtering throws, an empty bindings object is used (fail-closed). The decaf `nextContext` is then derived from the already-filtered `nativeBindings.context`/`name` values, so a secret-bearing `context`/`name` binding is redacted in both the extended decaf context stack and the raw native Pino binding; in `json` mode the `context` binding is stripped before it reaches pino (after `nextContext` is derived), because the record already writes a single stringified `context` field - this avoids duplicating the context as both a binding and a field. In `raw` mode the filtered binding is kept so the native child still carries searchable, redacted context.
   * @param {Record<string, unknown>} [bindings] - Native pino bindings (filtered before emission); filtered `context`/`name` also extend the decaf context.
   * @param {Record<string, unknown>} [options] - Native pino child options forwarded unchanged.
   * @return {PinoLogger} A child logger wrapping the native child instance.
   */
  child(
    bindings: Record<string, unknown> = {},
    options?: Record<string, unknown>
  ): PinoLogger {
    let nativeBindings: Record<string, unknown>;
    try {
      nativeBindings = this.applyMetaFilters(
        bindings,
        this.getContextSegments(),
        this.getConfigSnapshot()
      ) as Record<string, unknown>;
    } catch {
      nativeBindings = {};
    }
    const nextContext =
      typeof nativeBindings.context === "string"
        ? nativeBindings.context
        : typeof nativeBindings.name === "string"
          ? nativeBindings.name
          : undefined;
    if (this.config("format") === LoggingMode.JSON) {
      nativeBindings = { ...nativeBindings };
      delete nativeBindings.context;
    }

    const childInstance =
      typeof this.pino.child === "function"
        ? this.pino.child(nativeBindings, options)
        : this.pino;
    const childLogger = new PinoLogger(
      nextContext ??
        joinContext(
          this.context,
          (this.config("contextSeparator") as string) || "."
        ),
      this.conf,
      childInstance
    );
    childLogger.context = nextContext
      ? [...this.context, nextContext]
      : [...this.context];
    return childLogger;
  }

  /**
   * @description Flushes pending log output from record-aware transports and the backing pino logger.
   * @summary Starts the `flush()` hooks of configured record-aware transports via {@link MiniLogger.flushTransports} with `recordAwareOnly: true`, and flushes the backing pino driver when it exposes a `flush` method. When the Pino adapter built a multi-destination `multistream`, the installed aggregating `flush(cb)` flushes every underlying destination stream, waits for all of them, and propagates the first error. Both operations run concurrently and the returned Promise settles after both complete. Transport flush failures are isolated by the lifecycle runner; the driver `flush` lookup and invocation are guarded and a driver flush error (throwing getter, synchronous throw, callback error or rejected Promise) is reported through the callback or rejects the Promise. Supports both callback-style driver flush (`flush(cb)`) and Promise-returning `flush()`: when `cb` is supplied the method returns `void` and invokes the callback once both settle (with a driver error if one occurred); when `cb` is omitted it returns a Promise that resolves when both settle. When the driver exposes no `flush` method it resolves without driver work.
   * @param {function(Error): void} [cb] - Optional callback invoked with a flush error; passing it switches to callback mode.
   * @return {void | Promise<void>} `void` in callback mode, otherwise a Promise that resolves when transport and driver flushing complete.
   */
  override flush(cb?: (err?: Error) => void): void | Promise<void> {
    const transports = this.flushTransports(true);
    const driver = (): Promise<void> =>
      new Promise((resolve, reject) => {
        let flushFn: unknown;
        try {
          flushFn = (this.pino as unknown as { flush?: unknown }).flush;
        } catch (err) {
          reject(err);
          return;
        }
        if (typeof flushFn !== "function") {
          resolve();
          return;
        }
        let settled = false;
        const done = (err?: unknown): void => {
          if (settled) return;
          settled = true;
          if (err) reject(err);
          else resolve();
        };
        try {
          const result = (
            flushFn as (callback: (err?: Error) => void) => unknown
          ).call(this.pino, (err?: Error) => done(err));
          if (
            result !== null &&
            result !== undefined &&
            typeof (result as PromiseLike<unknown>).then === "function"
          ) {
            (result as PromiseLike<unknown>).then(
              () => done(),
              (err) => done(err)
            );
          } else if ((flushFn as { length?: number }).length === 0) {
            done();
          }
        } catch (err) {
          done(err);
        }
      });
    if (cb) {
      Promise.all([transports, driver()]).then(
        () => cb(),
        (err) => cb(err as Error)
      );
      return;
    }
    return Promise.all([transports, driver()]).then(() => undefined);
  }

  /**
   * @description Closes record-aware transports and the backing pino logger.
   * @summary Starts the optional `close()` hook of configured record-aware transports via {@link MiniLogger.closeTransports} with `recordAwareOnly: true` without awaiting it, then calls the pino driver's native `close` method when present. String-only transports remain owned by Pino's own destination lifecycle. Transport property probes and close errors are isolated by the lifecycle runner, and the driver `close` getter lookup as well as the invocation are guarded so a throwing getter or thrown close error is caught and shutdown cannot fail from this call.
   * @return {void}
   */
  override close(): void {
    void this.closeTransports(true);
    try {
      const closeFn = (this.pino as unknown as { close?: unknown }).close;
      if (typeof closeFn === "function") {
        (closeFn as () => void).call(this.pino);
      }
    } catch {
      return;
    }
  }

  /**
   * @description Returns the active native Pino level name.
   * @summary Reads the level directly from the backing Pino logger instance.
   * @returns {string | undefined} The Pino level name.
   */
  get level(): string | undefined {
    return this.pino.level;
  }

  /**
   * @description Updates the native Pino level and the decaf level mapping.
   * @summary A falsy value is ignored; otherwise sets the backing Pino level and,
   * when mappable, updates this logger's local decaf level configuration.
   * @param {string | undefined} value - New Pino level name.
   */
  set level(value: string | undefined) {
    if (!value) return;
    this.pino.level = value;
    const mapped = fromPinoLevel(value);
    if (mapped) this.setConfig({ level: mapped });
  }
}

/**
 * @description A factory for creating {@link PinoLogger} instances.
 * @summary This factory function creates a new {@link PinoLogger} instance, and can optionally accept a pre-existing Pino logger instance.
 * @const {LoggerFactory} PinoFactory
 * @memberOf module:Logging
 */
export const PinoFactory: LoggerFactory = (
  context?: string,
  conf?: Partial<LoggingConfig>,
  ...args: any[]
) => {
  const [driver] = args as [PinoBaseLogger | undefined];
  return new PinoLogger(context, conf, driver);
};
