import winston, { LogEntry, LoggerOptions } from "winston";
import Transport from "winston-transport";
import {
  Logger,
  LoggerFactory,
  LogRecord,
  LoggingConfig,
} from "../types";
import { Logging, MiniLogger, stripReservedLogMeta } from "../logging";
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

/**
 * @description A logger implementation that uses Winston.
 * @summary This class extends {@link MiniLogger} to provide logging functionality using the Winston library. It configures Winston with the appropriate transports and formats based on the logging configuration.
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

    const transports = this.resolveTransports(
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

  private resolveTransports(transports?: Transport[]): Transport[] {
    if (transports && transports.length) return transports;
    return [new winston.transports.Console()];
  }

  /**
   * @description Emits a structured record through Winston.
   * @summary In `json` mode the record is passed as native info fields with the native `json`/`errors`/`timestamp` formats installed; in `raw` mode the original `printf` pass-through output is preserved. Action entries are emitted through Winston's `benchmark` channel, which is enabled at every configured level, so they stay level-independent. Caller-supplied `meta` is sanitized with {@link stripReservedLogMeta} before merge, so reserved envelope keys are stripped and decaf/engine-owned fields remain authoritative.
   * @param {LogRecord} record - The structured record to emit.
   * @return {void}
   */
  protected override emit(record: LogRecord): void {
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
      if (record.error) logData["err"] = record.error;
      if (isAction) {
        logData["action"] = record.action;
        if (record.actionCode !== undefined)
          logData["actionCode"] = record.actionCode;
      }
      this.winston.log(logData);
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
      info.stack = record.error.stack;
      if (record.error.name) info.errorName = record.errorName;
    }
    if (record.errorCode !== undefined) info.errorCode = record.errorCode;
    if (isAction) {
      info.action = record.action;
      if (record.actionCode !== undefined) info.actionCode = record.actionCode;
    }
    this.winston.log(info as LogEntry);
  }

  /**
   * @description Creates a child logger that extends this logger's context.
   * @summary Mirrors Winston's native `child` contract: the supplied `bindings` are forwarded to `winston.child` so they become searchable native child bindings, and a `context` (or `name`) binding additionally extends the decaf context stack. When the backing driver has no `child` method the new logger reuses the same driver and only extends the context. The child shares this logger's configuration.
   * @param {Record<string, unknown>} [bindings] - Native Winston bindings to attach to the child; `context`/`name` also extend the decaf context.
   * @return {WinstonLogger} A child logger with the extended context and native bindings.
   */
  child(bindings: Record<string, unknown> = {}): WinstonLogger {
    const nextContext =
      typeof bindings.context === "string"
        ? bindings.context
        : typeof bindings.name === "string"
          ? bindings.name
          : undefined;
    const childInstance =
      typeof this.winston.child === "function"
        ? this.winston.child(bindings)
        : this.winston;
    const childLogger = new WinstonLogger(undefined, this.conf, childInstance);
    childLogger.baseContext = [...this.baseContext];
    childLogger.context = nextContext
      ? [...this.getContextSegments(), nextContext]
      : [...this.getContextSegments()];
    return childLogger;
  }

  /**
   * @description Flushes pending log output from the backing Winston logger.
   * @summary Exposes dual callback-vs-Promise semantics. When `cb` is supplied the flush is callback-driven: the callback is invoked with an optional error and the method returns `void`. When `cb` is omitted the method returns a `Promise<void>` that settles once the driver finishes flushing, or resolves immediately when the driver has no `flush` method. Callers awaiting completion should omit the callback; callers using event-style completion should pass one.
   * @param {function(Error): void} [cb] - Optional callback invoked with a flush error when the driver supports it; passing it switches the method to callback mode.
   * @return {void | Promise<void>} `void` in callback mode, otherwise a Promise that resolves when flushing completes.
   */
  flush(cb?: (err?: Error) => void): void | Promise<void> {
    const flushFn = (this.winston as unknown as { flush?: unknown }).flush;
    if (typeof flushFn === "function") {
      if (cb) {
        (flushFn as (callback: (err?: Error) => void) => void).call(
          this.winston,
          cb
        );
        return;
      }
      return (flushFn as () => Promise<void> | void).call(this.winston);
    }
    if (cb) {
      cb();
      return;
    }
    return Promise.resolve();
  }

  /**
   * @description Tears down the backing Winston logger.
   * @summary Delegates to the driver's native `close` so its transports release resources (file handles, sockets) and stop accepting new writes. Safe to call when the driver exposes no `close` method: it then becomes a no-op. Call this on shutdown after the final {@link WinstonLogger.flush}.
   * @return {void}
   */
  close(): void {
    const closeFn = (this.winston as unknown as { close?: unknown }).close;
    if (typeof closeFn === "function") {
      (closeFn as () => void).call(this.winston);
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
