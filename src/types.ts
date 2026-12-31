import { styles } from "styled-string-builder";
import { LoggingMode, LogLevel } from "./constants";

/**
 * @description A string-compatible value that can be accepted by the logging APIs.
 * @summary Represents either a literal string or an object that has a `toString()` method. This allows for the lazy stringification of complex payloads.
 * @typedef {(string|Object)} StringLike
 * @memberOf module:Logging
 */
export type StringLike = string | { toString: () => string };

/**
 * @description A structured metadata bag attached to a log entry.
 * @summary Maps arbitrary caller-supplied field names to values. Metadata is defensively cloned via {@link sanitizeMeta} before metadata filters run — stripping `__proto__`/`toJSON`, dropping functions and symbols, converting BigInt values to strings, normalizing opaque objects (`Date`, `RegExp`, `Error`, `Map`, `Set`, `ArrayBuffer`, buffer views) to safe string/object/placeholder representations, and replacing unreadable, cyclic or over-deep entries — then filtered by the active filter chain (by default through {@link RedactingFilter}, or by any configured {@link LoggingFilter} that implements {@link LoggingFilter.filterMeta}) and structured backends strip reserved envelope keys before merging it into the emitted record.
 * @typedef {Object<string, unknown>} LogMeta
 * @memberOf module:Logging
 */
export type LogMeta = Record<string, unknown>;

/**
 * @description A record-aware log transport contract.
 * @summary Receives the normalized {@link LogRecord} produced by {@link MiniLogger} instead of a pre-rendered string. A transport is treated as record-aware when it exposes a callable `log(record)` method that declares at most one argument ({@link isLogRecordTransport}); the logger dispatches every emitted record to it. A transport may also expose an optional stable non-empty string `id` (used to deduplicate the resolved transport list by id), an optional `flush()` hook awaited by `logger.flush()`, and an optional `close()` hook invoked by `logger.close()`. Errors thrown by `log()` are isolated so one broken transport cannot block other transports or the native backend. Pino and Winston adapters dispatch record-aware transports alongside their native driver and exclude them from the native transport list.
 * @interface LogRecordTransport
 * @memberOf module:Logging
 */
export interface LogRecordTransport {
  /**
   * @description Optional stable identifier for transport deduplication.
   * @summary When set to a non-empty string, only the first transport carrying a given `id` is kept in the resolved transport list; repeated object references are also deduplicated. Non-string or empty values are ignored, and a throwing `id` getter is treated as absent.
   */
  readonly id?: string;
  /**
   * @description Delivers a normalized log record to the destination.
   * @summary Called by {@link MiniLogger.dispatchTransports} for every emitted record. The method must accept zero or one declared argument so it is classified as record-aware rather than as a string-only `write` transport; a second declared parameter prevents record-transport detection. Transport detection probes `log` defensively, so a throwing getter is treated as absent.
   * @param {LogRecord} record - The normalized record carrying the raw and filtered message, filtered structured meta, error details, context segments and configuration snapshot.
   * @returns {void}
   */
  log(record: LogRecord): void;
  /**
   * @description Flushes buffered output.
   * @summary Optional lifecycle hook invoked by {@link MiniLogger.flush} and by the Pino/Winston `flush` overrides, and awaited when it returns a Promise. The `flush` property probe is guarded against throwing getters; thrown errors and rejected promises are isolated and never fail the logger flush.
   * @returns {void | Promise<void>}
   */
  flush?(): void | Promise<void>;
  /**
   * @description Releases transport resources.
   * @summary Optional lifecycle hook invoked by {@link MiniLogger.close} and by the Pino/Winston `close` overrides. The `close` property probe is guarded against throwing getters. It is fire-and-forget: a returned Promise is not awaited, though its rejection is handled, and thrown errors are isolated.
   * @returns {void | Promise<void>}
   */
  close?(): void | Promise<void>;
}

/**
 * @description A string-only transport contract for legacy destinations.
 * @summary Receives each rendered log line as a string through `write(chunk)`. It is recognized when the object is not record-aware and exposes a callable `write(chunk)` method ({@link isLogStringTransport}). String-only transports remain compatible with the Pino destination-stream path and the Winston transport list, while the core {@link MiniLogger} writes the rendered string to them. Optional `id`, `flush()` and `close()` follow the same deduplication and lifecycle rules as {@link LogRecordTransport}.
 * @interface LogStringTransport
 * @memberOf module:Logging
 */
export interface LogStringTransport {
  /**
   * @description Optional stable identifier for transport deduplication.
   * @summary When set to a non-empty string, only the first transport carrying a given `id` is kept in the resolved transport list; repeated object references are also deduplicated. Non-string or empty values are ignored, and a throwing `id` getter is treated as absent.
   */
  readonly id?: string;
  /**
   * @description Writes a rendered log line to the destination.
   * @summary Called by the core {@link MiniLogger} with the fully formatted line, and used natively by the Pino adapter as a destination stream `write` method. Record-aware transports are never treated as string transports; the `write` property probe is guarded against throwing getters.
   * @param {string} chunk - The rendered log line or structured payload chunk to write.
   * @returns {void}
   */
  write(chunk: string): void;
  /**
   * @description Flushes buffered output.
   * @summary Optional lifecycle hook invoked by {@link MiniLogger.flush} and awaited when it returns a Promise. The `flush` property probe is guarded against throwing getters; thrown errors and rejected promises are isolated and never fail the logger flush.
   * @returns {void | Promise<void>}
   */
  flush?(): void | Promise<void>;
  /**
   * @description Releases transport resources.
   * @summary Optional lifecycle hook invoked by {@link MiniLogger.close}. The `close` property probe is guarded against throwing getters. It is fire-and-forget: a returned Promise is not awaited, though its rejection is handled, and thrown errors are isolated.
   * @returns {void | Promise<void>}
   */
  close?(): void | Promise<void>;
}

/**
 * @description A transport accepted by the logging configuration.
 * @summary Union of a record-aware {@link LogRecordTransport} and a string-only {@link LogStringTransport}. The logger classifies each configured transport at dispatch time, deduplicates the list by object identity and non-empty string `id` via {@link resolveTransportList}, and isolates failures from individual transports.
 * @typedef {(LogRecordTransport|LogStringTransport)} LogTransport
 * @memberOf module:Logging
 */
export type LogTransport = LogRecordTransport | LogStringTransport;

/**
 * @description Configuration for built-in log redaction.
 * @summary Controls the {@link RedactingFilter} that {@link MiniLogger} installs by default when `filters` is omitted. Set `enabled: false` to disable the default redaction (or to make an explicitly configured {@link RedactingFilter} a pass-through), override `replacement` to change the masking text, and replace `keys` and/or `patterns` to customize which structured field names and string patterns are redacted. Invalid regular expression patterns are skipped rather than throwing.
 * @typedef {object} LogRedactionConfig
 * @property {boolean} [enabled=true] - Whether redaction is active. `false` disables redaction for the default filter and makes an explicit {@link RedactingFilter} return input unchanged.
 * @property {string} [replacement="[REDACTED]"] - Text substituted for redacted keys and pattern matches. Defaults to {@link DefaultRedactionReplacement}.
 * @property {string[]} [keys] - Structured metadata field names to redact. Configured names and candidate fields are normalized (lowercased, non-alphanumeric stripped) and matched on equality; configured keys with a normalized length of at least four also match field names that start with or end with them, covering variants such as `clientSecret`, `PASSWORD_HASH`, `userPassword` and `x-api-key`. Defaults to {@link DefaultRedactionKeys}.
 * @property {string[]} [patterns] - Regular-expression source strings applied to message text and string metadata values with the `gi` flags, including quoted JSON keys/values, prefixed env/header names and `authorization`/`cookie`/`set-cookie` headers. Defaults to {@link DefaultRedactionPatterns}; empty or invalid entries are skipped.
 * @memberOf module:Logging
 */
export type LogRedactionConfig = {
  enabled?: boolean;
  replacement?: string;
  keys?: string[];
  patterns?: string[];
};

/**
 * @description A minimal, internal structured form of a single log entry.
 * @summary Built once by {@link MiniLogger} and shared by every renderer and adapter, so the console, pino and winston backends all start from the same normalized fields instead of re-deriving them from a formatted string. The rendered-only fields (`filteredMessage`, `metaString`, `stack`, `stackLabel`) let the default renderer stay byte-identical to the pre-record pipeline.
 * @typedef {object} LogRecord
 * @property {LogLevel} [level] - The severity level. Omitted (`undefined`) for action entries, which carry no level.
 * @property {string} message - The raw message exactly as supplied to the logger: the literal string, or the `message` of an {@link Error} argument. It is never mutated by filters.
 * @property {string[]} context - The resolved context segments (class, method, etc.) joined by the renderer to form the context column.
 * @property {LogMeta} [meta] - The structured metadata to render, present only when metadata was supplied and display is enabled (or the entry is an action, whose meta is always shown).
 * @property {Error} [error] - The live {@link Error} the entry describes, whether passed explicitly or supplied as the message itself. Native Pino/Winston output serializes a redacted copy (filtered message, stack and extra own properties) while this original instance is preserved unchanged for record-aware transports.
 * @property {string} [timestamp] - ISO-8601 timestamp captured when `config.timestamp` is enabled; `undefined` otherwise.
 * @property {string} [correlationId] - The configured correlation identifier, stringified for safe rendering and adapter passthrough.
 * @property {string} [action] - The action name for a level-less action entry. Its presence marks the record as an action and routes it through the always-enabled channel.
 * @property {number} [actionCode] - The optional numeric classification code that accompanies an action name.
 * @property {number} [errorCode] - The numeric `code` carried by the error object, when present.
 * @property {string} [errorName] - The non-empty `name` carried by the error object, when present.
 * @property {string} [stack] - The fully rendered stack suffix (label plus styled trace, prefixed for inline rendering). Distinct from {@link LogRecord.stackLabel}: `stack` is the display-ready block, while `stackLabel` is only its leading label.
 * @property {string} [stackLabel] - The human-readable label introducing the stack trace (the filtered message, or the filtered error message when no string message was supplied). This is the bare label extracted from the rendered `stack`.
 * @property {string} filteredMessage - The message after the configured {@link LoggingFilter} chain has run. This is what renderers display, and it differs from `message` whenever filters rewrite the text.
 * @property {string} [metaString] - The filtered JSON/string rendering of `meta`, produced once so the default renderer and adapters share the same metadata text.
 * @property {LoggingConfig} config - A snapshot of the logger configuration captured at record-build time, so later config changes cannot retroactively alter an in-flight record.
 * @property {string} [app] - The configured application name, surfaced in the output when the pattern references it.
 * @property {string} [separator] - The configured component separator captured for this record.
 * @memberOf module:Logging
 */
export type LogRecord = {
  level?: LogLevel;
  message: string;
  context: string[];
  meta?: LogMeta;
  error?: Error;
  timestamp?: string;
  correlationId?: string;
  action?: string;
  actionCode?: number;
  errorCode?: number;
  errorName?: string;
  stack?: string;
  stackLabel?: string;
  filteredMessage: string;
  metaString?: string;
  config: LoggingConfig;
  app?: string;
  separator?: string;
};

/**
 * @description A generic function signature for loosely typed callbacks.
 * @summary This type covers variadic functions where the arguments and return types are not constrained, which enables the logging layer to accept any callable.
 * @typedef {function(...any[]): any} AnyFunction
 * @memberOf module:Logging
 */
export type AnyFunction = (...args: any[]) => any;

/**
 * @description A constructable class type.
 * @summary Describes a constructor that produces instances of type `T`. This allows APIs to accept class references for context-aware logging.
 * @template T
 * @typedef Class
 * @memberOf module:Logging
 */
export type Class<T> = {
  new (...args: any[]): T;
};

/**
 * @description A context descriptor that is accepted when requesting a logger instance.
 * @summary Allows the logging system to resolve context names from strings, constructors, or functions.
 * @typedef {(string|Class<any>|AnyFunction)} LoggingContext
 * @memberOf module:Logging
 */
export type LoggingContext = string | Class<any> | AnyFunction;

/**
 * @description An interface for factories that create contextual clones of the receiver.
 * @summary Declares a `for` method that returns another instance of `THIS` using the provided arguments. This enables chained logger customization.
 * @template THIS
 * @template ARGS
 * @interface Impersonatable
 * @memberOf module:Logging
 */
export interface Impersonatable<THIS, ARGS extends any[] = any[]> {
  /**
   * @description Produce a lightweight child copy of the current instance with altered context without mutating the receiver.
   * @summary Called by logging utilities to derive child objects with supplemental configuration and context metadata. Implementations return a new child view (for example via `Object.create` and own-field copy in `MiniLogger.createChild`) that preserves the concrete logger subclass and leaves the receiver and its parent/sibling configuration objects untouched.
   * @param {ARGS} args - Arguments forwarded to the impersonation strategy.
   * @return {THIS} Derived child instance using the provided arguments; the receiver is unchanged.
   */
  for(...args: ARGS): THIS;
}

/**
 * @description An interface for loggers that support multiple verbosity levels.
 * @summary This interface declares severity-specific log methods, configuration overrides, and factory helpers that are used throughout the logging toolkit.
 * @interface Logger
 * @memberOf module:Logging
 */
export interface Logger
  extends Impersonatable<
    Logger,
    [
      (
        | string
        | { new (...args: any[]): any }
        | AnyFunction
        | Partial<LoggingConfig>
      ),
      Partial<LoggingConfig>,
      ...any[],
    ]
  > {
  /**
   * @description Logs a benchmark message.
   * @summary Emits high-frequency performance metrics at the `benchmark` log level.
   * @param {StringLike} msg - Message or payload to emit.
   * @return {void}
   */
  benchmark(msg: StringLike, meta?: LogMeta): void;

  /**
   * @description Logs a named action: a discrete event carrying its own metadata rather than a severity level or a message.
   * @summary Action entries are a separate, more controlled channel from the rest of this interface - they carry no message, are not tied to a {@link LogLevel}, and always print regardless of the configured minimum level. The action name (plus optional numeric code) is rendered where a level would otherwise appear, and `meta` is always rendered too, regardless of the logger's `meta` display setting. An entry's payload is exactly: the action string, an optional code, and meta.
   * @param {string} action - The action name/identifier.
   * @param {number} [code] - An optional numeric classification code for the action.
   * @param {LogMeta} [meta] - Optional structured metadata, always rendered regardless of the `meta` display setting.
   * @return {void}
   */
  action(action: string, meta?: LogMeta): void;
  action(action: string, code: number, meta?: LogMeta): void;

  /**
   * @description Logs a fatal message.
   * @summary Emits the most severe failure events at the `fatal` log level.
   * @param {StringLike|Error} msg - Message or payload to emit.
   * @param {Error|LogMeta} [error] - Optional error or metadata to include.
   * @param {LogMeta} [meta] - Optional metadata when an error object is supplied.
   * @return {void}
   */
  fatal(msg: StringLike | Error, error?: Error | LogMeta, meta?: LogMeta): void;

  /**
   * @description Logs a critical message.
   * @summary Emits highly severe failure events at the `critical` log level.
   * @param {StringLike|Error} msg - Message or payload to emit.
   * @param {Error|LogMeta} [error] - Optional error or metadata to include.
   * @param {LogMeta} [meta] - Optional metadata when an error object is supplied.
   * @return {void}
   */
  critical(
    msg: StringLike | Error,
    error?: Error | LogMeta,
    meta?: LogMeta
  ): void;

  /**
   * @description Logs a `way too verbose` or a silly message.
   * @summary Emits playful or extremely verbose details at the `silly` log level.
   * @param {StringLike} msg - Message or payload to emit.
   * @return {void}
   */
  silly(msg: StringLike, verbosity?: number | LogMeta, meta?: LogMeta): void;

  /**
   * @description Logs developer trace messages.
   * @summary Emits detailed execution trace information at the `trace` log level.
   * @param {StringLike} msg - Message or payload to emit.
   * @return {void}
   */
  trace(msg: StringLike, meta?: LogMeta): void;
  /**
   * @description Logs a verbose message.
   * @summary Writes diagnostic output governed by the configured verbosity threshold.
   * @param {StringLike} msg - Message or payload to emit.
   * @param {number} [verbosity] - Verbosity level required for the message to pass through.
   * @return {void}
   */
  verbose(
    msg: StringLike,
    verbosityOrMeta?: number | LogMeta,
    meta?: LogMeta
  ): void;

  /**
   * @description Logs an info message.
   * @summary Emits general informational events that describe application progress.
   * @param {StringLike} msg - Message or payload to emit.
   * @return {void}
   */
  info(msg: StringLike, meta?: LogMeta): void;

  /**
   * @description Logs an error message.
   * @summary Records errors and exceptions, including optional stack traces.
   * @param {StringLike|Error} msg - Message or {@link Error} instance to log.
   * @param {Error} [e] - Optional secondary error or cause.
   * @return {void}
   */
  error(msg: StringLike | Error, error?: Error | LogMeta, meta?: LogMeta): void;

  /**
   * @description Logs a debug message.
   * @summary Emits fine-grained diagnostic details useful during development and troubleshooting.
   * @param {StringLike} msg - Message or payload to emit.
   * @return {void}
   */
  debug(msg: StringLike, meta?: LogMeta): void;

  /**
   * @description Logs a debug message.
   * @summary Emits fine-grained diagnostic details useful during development and troubleshooting.
   * @param {StringLike} msg - Message or payload to emit.
   * @return {void}
   */
  warn(msg: StringLike, meta?: LogMeta): void;

  /**
   * @description Creates a lightweight child logger for a specific method, context, or configuration overlay.
   * @summary Produces a non-mutating child view whose context extends the receiver's context and whose configuration is the parent configuration with the supplied overlay merged into a new object. The receiver's context and configuration are left unchanged, and implementations preserve the concrete logger subclass.
   * @param {any} method - Method name, callback, constructor, instance, or partial configuration used to seed the child logger.
   * @param {Partial<LoggingConfig>} [config] - Optional configuration overrides merged into a new child configuration object.
   * @param {...any[]} args - Extra arguments forwarded to factory implementations.
   * @return {this} A new child logger with the extended context and merged configuration; the receiver is unchanged.
   */
  for(config: Partial<LoggingConfig>): this;
  for(
    context: string | { new (...args: any[]): any } | AnyFunction | object
  ): this;
  for(
    method:
      | string
      | { new (...args: any[]): any }
      | AnyFunction
      | object
      | Partial<LoggingConfig>,
    config?: Partial<LoggingConfig>,
    ...args: any[]
  ): this;

  /**
   * @description Clears any contextual overrides applied via {@link Logger.for} without mutating the receiver.
   * @summary Returns a reset child view whose context is restored to the logger's base/root context while its configuration overrides are preserved. The receiver's own context is left unchanged, so callers must use the returned logger for the reset context.
   * @return {this} A reset child logger preserving the concrete instance type and configuration overrides; the receiver is unchanged.
   */
  clear(): this;

  /**
   * @description Updates the logger configuration.
   * @summary Merges the given options into a new configuration object local to this logger instance. The receiver's parent and sibling loggers are never mutated, and any cached configuration snapshot on this logger is invalidated.
   * @param {Partial<LoggingConfig>} config - Configuration overrides to apply.
   * @return {void}
   */
  setConfig(config: Partial<LoggingConfig>): void;

  /**
   * @description Immutable base context for the logger instance.
   * @summary Returned as a copy so callers cannot mutate the internal base context while still allowing inspection.
   */
  readonly root: string[];
}

/**
 * @description An interface for filters that can mutate or reject log messages.
 * @summary This allows for custom pre-processing of log entries before they are formatted or emitted.
 * @interface LoggingFilter
 * @memberOf module:Logging
 */
export interface LoggingFilter {
  /**
   * @description Apply filtering logic to an incoming message.
   * @summary Receives the active configuration, original message, and context stack to produce the final message string.
   * @param {LoggingConfig} config - Active logging configuration.
   * @param {string} message - Message submitted for logging.
   * @param {string[]} context - Context identifiers associated with the message.
   * @return {string} Filtered message string.
   */
  filter(config: LoggingConfig, message: string, context: string[]): string;
  /**
   * @description Apply filtering logic to structured metadata.
   * @summary Optional companion to {@link LoggingFilter.filter}. When present, the logger runs it on the metadata bag (after a defensive clone via {@link sanitizeMeta}) so structured fields and nested string values can be redacted before both rendered and structured emission. Returning a non-object value, throwing, or omitting the method leaves the current metadata unchanged for that filter; filters run in configured order.
   * @param {LoggingConfig} config - Active logging configuration.
   * @param {LogMeta} meta - Current structured metadata clone to filter.
   * @param {string[]} context - Context identifiers associated with the message.
   * @returns {LogMeta} The filtered metadata object, or the input value when no change is required.
   */
  filterMeta?(
    config: LoggingConfig,
    meta: LogMeta,
    context: string[]
  ): LogMeta;
}

/**
 * @description Configuration for the logging system.
 * @summary Defines the log level, verbosity, filtering, redaction, transports, and other settings for logging.
 * @template TRANSPORT The transport type accepted by the `transports` array.
 * @typedef {object} LoggingConfig
 * @property {string} env - The environment, e.g., "development", "production".
 * @property {LogLevel} level - The logging level.
 * @property {boolean} [logLevel] - Whether to display the log level in the output.
 * @property {number} verbose - The verbosity level.
 * @property {string} contextSeparator - The separator to use between context entries.
 * @property {string} separator - The separator to use between log components.
 * @property {boolean} [style] - Whether to apply styling to the log output.
 * @property {boolean} [timestamp] - Whether to include timestamps in log messages.
 * @property {string} [timestampFormat] - The format for timestamps.
 * @property {boolean} [context] - Whether to include context information in log messages.
 * @property {boolean} [meta] - Whether to render structured metadata in the output. Action entries render their metadata regardless of this setting.
 * @property {Theme} [theme] - The theme to use for styling log messages.
 * @property {LoggingMode} format - The output format for log messages.
 * @property {string} pattern - The pattern to use for formatting log messages.
 * @property {(string|number)} [correlationId] - A correlation ID for tracking related log messages.
 * @property {(string[]|LoggingFilter[])} [filters] - Explicit filter chain for messages and metadata. When omitted (`undefined`), the logger uses the built-in {@link RedactingFilter} unless `redaction.enabled` is `false`; when an array is supplied (including an empty array or a custom filter list), it replaces the default filter chain entirely.
 * @property {TRANSPORT[]} [transports] - Configured transports. Entries may be record-aware {@link LogRecordTransport} instances (`log(record)`) or string-only {@link LogStringTransport} instances (`write(chunk)`); the list is deduplicated by object identity and non-empty string `id` before dispatch.
 * @property {LogRedactionConfig} [redaction] - Built-in redaction settings applied by {@link RedactingFilter}: enable/disable, replacement text, sensitive metadata keys and string patterns. Defaults come from {@link DefaultRedactionConfig}.
 * @property {Record<string, unknown>} [pinoOptions] - Native pino driver options forwarded to the pino constructor (e.g. `redact`, `serializers`, `transport`). Decaf-owned keys stay controlled by the adapter.
 * @memberOf module:Logging
 */
export type LoggingConfig<TRANSPORT = object> = {
  env: "development" | "production" | "test" | "staging" | string;
  level: LogLevel;
  logLevel?: boolean;
  verbose: number;
  contextSeparator: string;
  separator: string;
  style?: boolean;
  timestamp?: boolean;
  timestampFormat?: string;
  context?: boolean;
  meta?: boolean;
  theme?: Theme;
  format: LoggingMode;
  pattern: string;
  correlationId?: string | number;
  /**
   * @description Explicit filter chain for messages and metadata.
   * @summary When omitted, {@link MiniLogger} installs a default {@link RedactingFilter} unless `redaction.enabled` is `false`. Supplying any array — including `[]` or a custom filter list — replaces that default chain; include a {@link RedactingFilter} instance explicitly if custom filters should still redact.
   */
  filters?: string[] | LoggingFilter[];
  transports?: TRANSPORT[];
  /**
   * @description Built-in redaction configuration.
   * @summary Controls the default {@link RedactingFilter}: `enabled` toggles redaction, `replacement` overrides the masking text, and `keys`/`patterns` override the default sensitive field names and string patterns. When `enabled` is `false`, the default filter is not installed and an explicitly configured {@link RedactingFilter} becomes a pass-through.
   */
  redaction?: LogRedactionConfig;
  /**
   * @description Native pino driver options forwarded to the pino constructor.
   * @summary Lets consumers pass through pino-native capabilities such as `redact`, `serializers`, `formatters`, `hooks`, `base`, `mixin` and `transport` without the adapter re-implementing them. Decaf-owned keys (`level`, `name`, `customLevels`, `useOnlyCustomLevels`, `timestamp`) remain controlled by the adapter so level mapping and the timestamp contract stay consistent.
   */
  pinoOptions?: Record<string, unknown>;
};

/**
 * @description A frozen snapshot of the effective global logging configuration.
 * @summary Read-only view returned by {@link Logging.getConfig}. It carries every resolved {@link LoggingConfig} field plus the optional application identifier (`app`). The object is frozen and cached per configuration revision, so callers must not mutate it; changing the global configuration or the underlying environment produces a new snapshot on the next lookup.
 * @typedef {Readonly<LoggingConfig & { app?: string }>} LoggingConfigSnapshot
 * @memberOf module:Logging
 */
export type LoggingConfigSnapshot = Readonly<LoggingConfig & { app?: string }>;

/**
 * @description A factory signature for creating logger instances.
 * @summary This allows consumers to override the logger construction with custom implementations.
 * @template L
 * @typedef {function(string, Partial<LoggingConfig>, ...any[]): L} LoggerFactory
 * @memberOf module:Logging
 */
export type LoggerFactory<L extends Logger = Logger> = (
  object?: string,
  config?: Partial<LoggingConfig>,
  ...args: any[]
) => L;

/**
 * @description A theme option that is applied to a specific log element.
 * @summary This interface configures the foreground and background colors, as well as additional style directives for styled console output.
 * @property {(number|number[])} [fg] - Foreground color value accepted by `styled-string-builder`.
 * @property {(number|number[])} [bg] - Background color value accepted by `styled-string-builder`.
 * @property {Array} [style] - Additional style directives accepted by `styled-string-builder`.
 * @interface ThemeOption
 * @memberOf module:Logging
 */
export interface ThemeOption {
  fg?: number | [number] | [number, number, number];
  bg?: number | [number] | [number, number, number];
  style?: number[] | [keyof typeof styles];
}

/**
 * @description A mapping between log levels and theme overrides.
 * @summary This enables level-specific styling by associating each {@link LogLevel} with a {@link ThemeOption} configuration.
 * @typedef {Partial<Record<LogLevel, ThemeOption>>} ThemeOptionByLogLevel
 * @memberOf module:Logging
 */
export type ThemeOptionByLogLevel = Partial<Record<LogLevel, ThemeOption>>;

/**
 * @description A theme definition that is applied to the console output.
 * @summary This interface specifies the styling for each console log element and supports overrides based on {@link LogLevel} values.
 * @interface Theme
 * @memberOf module:Logging
 */
export interface Theme {
  /**
   * @description Styling for application identifiers in the output.
   */
  app: ThemeOption | ThemeOptionByLogLevel;
  /**
   * @description Styling for separators inserted between log sections.
   */
  separator: ThemeOption | ThemeOptionByLogLevel;
  /**
   * @description Styling for class names in the output.
   */
  class: ThemeOption | ThemeOptionByLogLevel;

  /**
   * @description Styling for timestamps in the output.
   */
  timestamp: ThemeOption | ThemeOptionByLogLevel;

  /**
   * @description Styling for the main message text in the output.
   */
  message: ThemeOption | ThemeOptionByLogLevel;

  /**
   * @description Styling for action identifiers in the output.
   */
  action: ThemeOption | ThemeOptionByLogLevel;

  /**
   * @description Styling for method names in the output.
   */
  method: ThemeOption | ThemeOptionByLogLevel;

  /**
   * @description Styling for identifier elements in the output.
   */
  id: ThemeOption | ThemeOptionByLogLevel;

  /**
   * @description Styling for stack trace blocks in the output.
   */
  stack: ThemeOption;

  /**
   * @description Styling overrides keyed by {@link LogLevel}.
   */
  logLevel: ThemeOptionByLogLevel;
}
