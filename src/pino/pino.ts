import pino, {
  DestinationStream,
  Logger as PinoBaseLogger,
  LoggerOptions as PinoLoggerOptions,
  multistream,
} from "pino";
import {
  Logging,
  MiniLogger,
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

const isDestinationStream = (
  candidate: unknown
): candidate is DestinationStream => {
  if (!candidate || typeof candidate !== "object") return false;
  return typeof (candidate as DestinationStream).write === "function";
};

const buildDestination = (
  transports?: DestinationStream[]
): DestinationStream | undefined => {
  if (!transports || transports.length === 0) return undefined;
  const streams = transports.filter(isDestinationStream);
  if (streams.length <= 1) return streams[0];
  return multistream(streams.map((stream) => ({ stream })));
};

/**
 * @description A logger that is powered by the Pino logging library.
 * @summary This class extends {@link MiniLogger} and uses Pino as its underlying logging engine.
 * @param {string} [context] - The context (typically the class name) that this logger is associated with.
 * @param {Partial<LoggingConfig>} [conf] - Optional configuration to override global settings.
 * @param {PinoBaseLogger} [driver] - An optional, pre-existing Pino logger instance to use.
 * @class PinoLogger
 */
export class PinoLogger extends MiniLogger implements Logger {
  protected pino: PinoBaseLogger;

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
   * @description Delegates a level-less action entry to the backing pino instance.
   * @summary Actions carry no severity, so they are emitted through pino's `benchmark` channel - the only level that is always enabled at every configured threshold - and tagged with their `action`/`actionCode`. In `json` mode the record is passed as native structured fields; in `raw` mode the rendered line is preserved for backwards compatibility. Caller-supplied `meta` is sanitized with {@link stripReservedLogMeta} before merge, so reserved envelope keys are stripped and decaf/engine-owned fields remain authoritative.
   * @param {LogRecord} record - The structured record to emit.
   * @return {void}
   */
  protected override emit(record: LogRecord): void {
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
      if (record.error) payload.err = record.error;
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
    if (record.error) payload.err = record.error;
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
   * @summary In addition to extending the decaf context this creates a native `pino.child` binding, so `for('method')` produces searchable native child bindings instead of only formatting the context into the message.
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
   * @summary Mirrors pino's `child(bindings, options)` contract while keeping the decaf context in sync. A `context` (or `name`) binding extends the decaf context stack. In `json` mode the `context` binding is stripped before it reaches pino, because the record already writes a single stringified `context` field - this avoids duplicating the context as both a binding and a field. In `raw` mode the binding is kept so the native child still carries searchable context.
   * @param {Record<string, unknown>} [bindings] - Native pino bindings; `context`/`name` also extend the decaf context.
   * @param {Record<string, unknown>} [options] - Native pino child options forwarded unchanged.
   * @return {PinoLogger} A child logger wrapping the native child instance.
   */
  child(
    bindings: Record<string, unknown> = {},
    options?: Record<string, unknown>
  ): PinoLogger {
    const nextContext =
      typeof bindings.context === "string"
        ? bindings.context
        : typeof bindings.name === "string"
          ? bindings.name
          : undefined;

    let nativeBindings = bindings;
    if (this.config("format") === LoggingMode.JSON) {
      nativeBindings = { ...bindings };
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
   * @description Flushes pending log output from the backing pino logger.
   * @summary Provides dual callback-vs-Promise semantics so the call shape works with both pino's callback `flush(cb)` and its Promise-returning `flush()`. When `cb` is supplied the flush is callback-driven and the method returns `void`; when `cb` is omitted the method returns whatever the driver returns (a `Promise<void>` on modern pino). When the driver exposes no `flush` method the callback is invoked immediately, or the method resolves without work. This widened `(cb?) => void | Promise<void>` signature is what lets callers `await logger.flush()` and still support callback-style teardown.
   * @param {function(Error): void} [cb] - Optional callback invoked with a flush error; passing it switches to callback mode.
   * @return {void | Promise<void>} `void` in callback mode, otherwise the driver's flush result (a Promise).
   */
  flush(cb?: (err?: Error) => void): void | Promise<void> {
    const flushFn = (this.pino as unknown as { flush?: unknown }).flush;
    if (typeof flushFn !== "function") {
      if (cb) cb();
      return;
    }
    if (cb) {
      (flushFn as (callback: (err?: Error) => void) => void).call(
        this.pino,
        cb
      );
      return;
    }
    return (flushFn as () => Promise<void> | void).call(this.pino);
  }

  get level(): string | undefined {
    return this.pino.level;
  }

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
