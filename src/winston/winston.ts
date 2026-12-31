import winston, { LogEntry, LoggerOptions } from "winston";
import Transport from "winston-transport";
import {
  Logger,
  LoggerFactory,
  LogRecord,
  LoggingConfig,
} from "../types";
import {
  isLogRecordTransport,
  Logging,
  MiniLogger,
  resolveTransportList,
  stripReservedLogMeta,
} from "../logging";
import { LogLevel, LoggingMode, NumericLogLevels } from "../constants";

const WinstonLevels: Record<LogLevel, number> = {
  [LogLevel.benchmark]: NumericLogLevels.benchmark,
  [LogLevel.fatal]: NumericLogLevels.fatal,
  [LogLevel.critical]: NumericLogLevels.critical,
  [LogLevel.error]: NumericLogLevels.error,
  [LogLevel.warn]: NumericLogLevels.warn,
  [LogLevel.info]: NumericLogLevels.info,
  [LogLevel.verbose]: NumericLogLevels.verbose,
  [LogLevel.debug]: NumericLogLevels.debug,
  [LogLevel.trace]: NumericLogLevels.trace,
  [LogLevel.silly]: NumericLogLevels.silly,
};

const fromWinstonLevel = (level?: string): LogLevel | undefined => {
  if (!level) return undefined;
  return Object.values(LogLevel).includes(level as LogLevel)
    ? (level as LogLevel)
    : undefined;
};

const JSON_FORMAT_MAX_DEPTH = 1000;

const isSafeNativeWinstonTransport = (candidate: unknown): boolean => {
  if (
    !candidate ||
    (typeof candidate !== "object" && typeof candidate !== "function")
  )
    return false;
  let logValue: unknown;
  try {
    logValue = (candidate as { log?: unknown }).log;
  } catch {
    return false;
  }
  if (typeof logValue === "function") return true;
  if (logValue !== undefined) return false;
  try {
    return typeof (candidate as { write?: unknown }).write === "function";
  } catch {
    return false;
  }
};

const guardedWinstonTransports = new WeakSet<object>();
const activeWinstonTransports = new WeakSet<object>();

const isReadableStreamPipeErrorListener = (listener: unknown): boolean => {
  if (typeof listener !== "function") return false;
  let name: string;
  let source: string;
  try {
    name = (listener as { name?: string }).name ?? "";
    source = Function.prototype.toString.call(listener);
  } catch {
    return false;
  }
  if (
    source.includes("unpipe(") &&
    /removeListener\(['"]error['"]/.test(source)
  ) {
    return true;
  }
  return name === "onerror" && source.includes("unpipe");
};

const reportWinstonTransportError = (
  transport: unknown,
  error: unknown
): void => {
  try {
    const candidate = transport as {
      emit?: unknown;
      listeners?: (event: string) => unknown[];
      listenerCount?: (event: string) => number;
      parent?: {
        emit?: unknown;
        listeners?: (event: string) => unknown[];
        listenerCount?: (event: string) => number;
      };
    };
    if (typeof candidate.emit !== "function") return;
    const record = transport as Record<string, unknown>;
    const autoHandler = record.__winstonerror ?? record.__winstonError;
    const listenerCount = (value: unknown): number =>
      value &&
      typeof (value as { listenerCount?: unknown }).listenerCount ===
        "function"
        ? (
            value as { listenerCount: (event: string) => number }
          ).listenerCount("error")
        : 0;
    const notify = (
      emitter: { emit: (event: string, ...args: unknown[]) => unknown },
      args: unknown[]
    ): void => {
      try {
        emitter.emit("error", ...args);
      } catch {
        return;
      }
    };
    const parent = candidate.parent;
    if (
      parent &&
      typeof parent.emit === "function" &&
      listenerCount(parent) > 0
    ) {
      notify(
        parent as { emit: (event: string, ...args: unknown[]) => unknown },
        [error, transport]
      );
    }
    if (typeof candidate.listeners === "function") {
      let transportListeners: unknown[] = [];
      try {
        transportListeners = candidate.listeners("error");
      } catch {
        transportListeners = [];
      }
      transportListeners
        .filter(
          (listener) =>
            listener !== autoHandler &&
            !isReadableStreamPipeErrorListener(listener)
        )
        .forEach((listener) => {
          try {
            (listener as (err: unknown) => void).call(transport, error);
          } catch {
            return;
          }
        });
    } else if (
      listenerCount(transport) > 0 &&
      (!parent || listenerCount(parent) > 0)
    ) {
      notify(
        candidate as { emit: (event: string, ...args: unknown[]) => unknown },
        [error]
      );
    }
  } catch {
    return;
  }
};

const guardWinstonTransport = <T>(transport: T): T => {
  if (
    !transport ||
    (typeof transport !== "object" && typeof transport !== "function")
  ) {
    return transport;
  }
  const target = transport as object;
  if (guardedWinstonTransports.has(target)) return transport;
  const record = transport as Record<string, unknown>;
  let methodName: "log" | "write" | undefined;
  try {
    if (typeof record.log === "function") methodName = "log";
    else if (typeof record.write === "function") methodName = "write";
  } catch {
    return transport;
  }
  if (!methodName) return transport;
  let original: unknown;
  try {
    original = record[methodName];
  } catch {
    return transport;
  }
  if (typeof original !== "function") return transport;
  const originalLength = (original as { length?: number }).length ?? 0;
  const guarded = function (this: unknown, ...args: unknown[]): unknown {
    const callbackIndex = args.length - 1;
    const rawCallback =
      callbackIndex >= 0 && typeof args[callbackIndex] === "function"
        ? (args[callbackIndex] as (...cbArgs: unknown[]) => void)
        : undefined;
    let called = false;
    const onceCallback = rawCallback
      ? (...cbArgs: unknown[]): void => {
          if (called) return;
          called = true;
          rawCallback(...cbArgs);
        }
      : undefined;
    const settle = (): void => {
      if (!onceCallback || called) return;
      try {
        onceCallback();
      } catch {
        return;
      }
    };
    const forwarded = onceCallback
      ? [...args.slice(0, callbackIndex), onceCallback]
      : args;
    if (activeWinstonTransports.has(target)) {
      settle();
      return undefined;
    }
    activeWinstonTransports.add(target);
    try {
      return (original as (...a: unknown[]) => unknown).apply(
        this ?? transport,
        forwarded
      );
    } catch (error) {
      reportWinstonTransportError(transport, error);
      settle();
      return undefined;
    } finally {
      activeWinstonTransports.delete(target);
    }
  };
  try {
    Object.defineProperty(guarded, "length", { value: originalLength });
  } catch {
    return transport;
  }
  try {
    Object.defineProperty(record, methodName, {
      value: guarded,
      configurable: true,
      writable: true,
    });
  } catch {
    return transport;
  }
  guardedWinstonTransports.add(target);
  return transport;
};

/**
 * @description A logger implementation that uses Winston.
 * @summary This class extends {@link MiniLogger} to provide logging functionality using the Winston library. It configures Winston with the appropriate transports and formats based on the logging configuration. Native `child()` bindings are passed through the effective metadata filter chain so credentials and auth headers are redacted before reaching Winston, and errors serialized into native Winston output are redacted copies while record-aware transports still receive the live {@link Error}. Retained native transports are wrapped by the guard installed in {@link WinstonLogger.resolveNativeTransports}: synchronous throws from `log`/`write` are isolated, callback completion is settled at most once, reentrant writes are suppressed, and existing transport `'error'` listeners are notified safely without recursion.
 * @param {string} [cont] - The context (typically the class name) that this logger is associated with.
 * @param {Partial<LoggingConfig>} [conf] - Optional configuration to override global settings.
 * @param {winston.Logger} [driver] - An optional, pre-existing Winston logger instance to use.
 * @class WinstonLogger
 * @example
 * // Create a Winston logger for a class
 * const logger = new WinstonLogger('MyClass');
 *
 * // Log messages at different levels
 * logger.info('Application started');
 * logger.error(new Error('Something went wrong'));
 *
 * // Create a child logger for a specific method
 * const methodLogger = logger.for('myMethod');
 * methodLogger.debug('Processing data...');
 */
export class WinstonLogger extends MiniLogger implements Logger {
  protected winston: winston.Logger;
  private emitting = false;

  constructor(
    cont?: string,
    conf?: Partial<LoggingConfig>,
    driver?: winston.Logger
  ) {
    super(cont, conf);
    if (driver) {
      this.winston = driver;
      const derivedLevel = fromWinstonLevel(
        (driver as unknown as { level?: string }).level
      );
      if (derivedLevel) this.setConfig({ level: derivedLevel });
      return;
    }
    const config = Object.assign(
      {},
      Logging.getConfig(),
      this.conf || {}
    ) as LoggingConfig<Transport>;

    const transports = this.resolveNativeTransports(
      (config.transports as Transport[] | undefined) || undefined
    );
    const format = this.resolveFormat(config);

    const winstonConfig = {
      level: config.level,
      levels: WinstonLevels,
      transports,
      format,
    } as LoggerOptions & { levels: Record<LogLevel, number> };
    this.winston = winston.createLogger(winstonConfig);
  }

  private resolveFormat(
    config: LoggingConfig
  ): LoggerOptions["format"] | undefined {
    if (config.format === LoggingMode.JSON) {
      const formatsApi = winston.format as unknown as Record<
        string,
        undefined | ((...args: unknown[]) => unknown)
      >;
      const parts = [
        formatsApi.errors ? formatsApi.errors({ stack: true }) : undefined,
        formatsApi.timestamp && config.timestamp
          ? formatsApi.timestamp()
          : undefined,
        formatsApi.json ? formatsApi.json({ maximumDepth: JSON_FORMAT_MAX_DEPTH }) : undefined,
      ].filter(Boolean) as unknown[];
      if (formatsApi.combine) {
        return formatsApi.combine(...parts) as LoggerOptions["format"];
      }
      return parts as unknown as LoggerOptions["format"];
    }
    return winston.format.printf(({ message }) =>
      typeof message === "string" ? message : JSON.stringify(message)
    ) as LoggerOptions["format"];
  }

  /**
   * @description Resolves the native Winston transports for a configuration.
   * @summary Returns a default Winston `Console` transport when no transports are configured (missing or empty list). Otherwise deduplicates the list with {@link resolveTransportList}, removes record-aware transports (via {@link isLogRecordTransport}) so they are dispatched by {@link WinstonLogger.emit} rather than handed to Winston as native transports, and pre-validates each remaining non-record-aware entry with the native-transport safety check. Malformed, proxy, and thrower entries are dropped: a `log` getter that throws, a defined non-callable `log`, and entries with neither a callable `log` nor a callable `write` (including a `write` getter that throws or non-object/non-function values) are excluded. Healthy `{ log() }` transports and `{ write }` stream-style transports are retained, wrapped by a guard, and passed to `winston.createLogger`. The guard isolates synchronous throws from `log`/`write` so they cannot escape into the application, settles any trailing callback exactly once, blocks reentrant writes with a per-transport reentrancy guard, and notifies existing `'error'` listeners safely without recursive error emission.
   * @param {Transport[]} [transports] - The configured transports to resolve.
   * @returns {Transport[]} The deduplicated, validated native Winston transports, defaulting to a Console transport.
   */
  private resolveNativeTransports(transports?: Transport[]): Transport[] {
    if (!transports || !transports.length) {
      return [new winston.transports.Console()];
    }
    return (
      resolveTransportList(transports).filter(
        (transport) =>
          !isLogRecordTransport(transport) &&
          isSafeNativeWinstonTransport(transport)
      ) as Transport[]
    ).map((transport) => guardWinstonTransport(transport));
  }

  /**
   * @description Emits a normalized record through Winston alongside configured record-aware transports.
   * @summary First delivers the filtered record to record-aware transports via {@link MiniLogger.dispatchTransports} with `recordAwareOnly: true` and `record.filteredMessage` as the rendered fallback; record-aware transports are excluded from the native Winston transport list in the constructor and remaining non-record-aware transports are deduplicated, pre-validated (malformed/proxy/thrower entries without a safe callable `log` or `write` are dropped), and wrapped by the write guard before being handed to Winston. Guarded native transport `log`/`write` calls isolate synchronous throws, settle callbacks exactly once, suppress reentrancy, and notify existing `'error'` listeners safely without recursion. In `json` mode the record is passed as native info fields with the native `json`/`errors`/`timestamp` formats installed using the already-filtered metadata; in `raw` mode the original `printf` pass-through output is preserved. Error payloads (`err`/`stack`) are produced through {@link MiniLogger.serializeError}, so the serialized name, message, stack and extra own properties are filtered while the live {@link Error} instance remains on the record for record-aware transports. Action entries are emitted through Winston's `benchmark` channel, which is enabled at every configured level, so they stay level-independent. Caller-supplied `meta` is sanitized with {@link stripReservedLogMeta} before merge, so reserved envelope keys are stripped and decaf/engine-owned fields remain authoritative.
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

    if (!structured) {
      const renderedMessage = this.renderRecord({
        ...record,
        timestamp: record.timestamp,
      });
      const logData: LogEntry = { level, message: renderedMessage };
      if (record.correlationId !== undefined)
        logData["correlationId"] = record.correlationId;
      if (record.error)
        logData["err"] = this.serializeError(
          record.error,
          record.config,
          record.context
        );
      if (isAction) {
        logData["action"] = record.action;
        if (record.actionCode !== undefined)
          logData["actionCode"] = record.actionCode;
      }
      this.callWinston(logData);
      return;
    }

    const info: Record<string, unknown> = {};
    const showMeta = isAction || Boolean(record.config.meta);
    const safeMeta = stripReservedLogMeta(record.meta);
    if (showMeta && safeMeta) Object.assign(info, safeMeta);
    info.level = level;
    info.message = isAction
      ? (record.action as string)
      : record.filteredMessage;
    info.context = record.context.join(record.config.contextSeparator || ".");
    if (record.correlationId !== undefined)
      info.correlationId = record.correlationId;
    if (record.error) {
      info.stack = this.serializeError(
        record.error,
        record.config,
        record.context
      ).stack;
      if (record.error.name) info.errorName = record.errorName;
    }
    if (record.errorCode !== undefined) info.errorCode = record.errorCode;
    if (isAction) {
      info.action = record.action;
      if (record.actionCode !== undefined) info.actionCode = record.actionCode;
    }
    this.callWinston(info as LogEntry);
  }

  private callWinston(entry: LogEntry): void {
    try {
      this.winston.log(entry);
    } catch {
      return;
    }
  }

  /**
   * @description Creates a child logger that extends this logger's context.
   * @summary Mirrors Winston's native `child` contract: the supplied `bindings` are first passed through the effective metadata filter chain by {@link MiniLogger.applyMetaFilters} (defensive clone via {@link sanitizeMeta} plus each filter's `filterMeta`), producing `safeBindings` so auth headers and credentials in child bindings are redacted under the default {@link RedactingFilter}, and then forwarded to `winston.child` so they become searchable native child bindings. If filtering throws, an empty bindings object is used (fail-closed). The decaf `nextContext` is derived from the already-filtered `safeBindings.context`/`name` values, so a secret-bearing `context`/`name` binding is redacted in both the extended decaf context stack and the native Winston child bindings. When the backing driver has no `child` method the new logger reuses the same driver and only extends the context. The child shares this logger's configuration.
   * @param {Record<string, unknown>} [bindings] - Native Winston bindings (filtered before forwarding); filtered `context`/`name` also extend the decaf context.
   * @return {WinstonLogger} A child logger with the extended context and native bindings.
   */
  child(bindings: Record<string, unknown> = {}): WinstonLogger {
    let safeBindings: Record<string, unknown>;
    try {
      safeBindings = this.applyMetaFilters(
        bindings,
        this.getContextSegments(),
        this.getConfigSnapshot()
      ) as Record<string, unknown>;
    } catch {
      safeBindings = {};
    }
    const nextContext =
      typeof safeBindings.context === "string"
        ? safeBindings.context
        : typeof safeBindings.name === "string"
          ? safeBindings.name
          : undefined;
    const childInstance =
      typeof this.winston.child === "function"
        ? this.winston.child(safeBindings)
        : this.winston;
    const childLogger = new WinstonLogger(undefined, this.conf, childInstance);
    childLogger.baseContext = [...this.baseContext];
    childLogger.context = nextContext
      ? [...this.getContextSegments(), nextContext]
      : [...this.getContextSegments()];
    return childLogger;
  }

  /**
   * @description Flushes pending log output from record-aware transports and the backing Winston logger.
   * @summary Starts the `flush()` hooks of configured record-aware transports via {@link MiniLogger.flushTransports} with `recordAwareOnly: true`, and flushes the backing Winston driver when it exposes a `flush` method. Both operations run concurrently and the returned Promise settles after both complete. Transport flush failures are isolated by the lifecycle runner; the driver `flush` lookup and invocation are guarded and a driver flush error (throwing getter, synchronous throw, callback error or rejected Promise) is reported through the callback or rejects the Promise. Exposes dual callback-vs-Promise semantics and supports both callback-style driver flush (`flush(cb)`) and Promise-returning `flush()`: when `cb` is supplied the method returns `void` and invokes the callback once both settle (with a driver error if one occurred); when `cb` is omitted it returns a `Promise<void>` that resolves once both settle, or resolves after transport flushing when the driver has no `flush` method. Callers awaiting completion should omit the callback; callers using event-style completion should pass one.
   * @param {function(Error): void} [cb] - Optional callback invoked with a flush error when the driver supports it; passing it switches the method to callback mode.
   * @return {void | Promise<void>} `void` in callback mode, otherwise a Promise that resolves when transport and driver flushing complete.
   */
  override flush(cb?: (err?: Error) => void): void | Promise<void> {
    const transports = this.flushTransports(true);
    const driver = (): Promise<void> =>
      new Promise((resolve, reject) => {
        let flushFn: unknown;
        try {
          flushFn = (this.winston as unknown as { flush?: unknown }).flush;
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
          ).call(this.winston, (err?: Error) => done(err));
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
   * @description Tears down record-aware transports and the backing Winston logger.
   * @summary Starts the optional `close()` hook of configured record-aware transports via {@link MiniLogger.closeTransports} with `recordAwareOnly: true` without awaiting it, then delegates to the driver's native `close` so its native transports release resources (file handles, sockets) and stop accepting new writes. Safe to call when the driver exposes no `close` method: the driver step then becomes a no-op. Transport property probes and close errors are isolated by the lifecycle runner, and the driver `close` lookup and invocation are guarded so a throwing getter or thrown close error is caught; call this on shutdown after the final {@link WinstonLogger.flush}.
   * @return {void}
   */
  override close(): void {
    void this.closeTransports(true);
    try {
      const closeFn = (this.winston as unknown as { close?: unknown }).close;
      if (typeof closeFn === "function") {
        (closeFn as () => void).call(this.winston);
      }
    } catch {
      return;
    }
  }
}

/**
 * @description A factory function for creating Winston loggers.
 * @summary This is a {@link LoggerFactory} implementation that creates {@link WinstonLogger} instances.
 * @param {string} [context] - The context (typically the class name) for the logger.
 * @param {Partial<LoggingConfig>} [conf] - Optional configuration to override global settings.
 * @param {...any} args - Additional arguments to pass to the WinstonLogger constructor.
 * @return {WinstonLogger} A new WinstonLogger instance.
 * @const WinstonFactory
 * @memberOf module:Logging
 */
export const WinstonFactory: LoggerFactory = (
  context?: string,
  conf?: Partial<LoggingConfig>,
  ...args: any[]
): WinstonLogger => {
  const [driver] = args as [winston.Logger | undefined];
  return new WinstonLogger(context, conf, driver);
};
