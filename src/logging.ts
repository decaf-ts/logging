import {
  LoggerFactory,
  LoggingConfig,
  LoggingConfigSnapshot,
  LoggingContext,
  LoggingFilter,
  LogMeta,
  LogRecord,
  LogRecordTransport,
  LogStringTransport,
  StringLike,
  Theme,
  ThemeOption,
  ThemeOptionByLogLevel,
  Logger,
} from "./types";
import { RedactingFilter, sanitizeMeta } from "./filters/RedactingFilter";
import { ColorizeOptions, style, StyledString } from "styled-string-builder";
import {
  DefaultLoggingConfig,
  DefaultTheme,
  LogLevel,
  NumericLogLevels,
} from "./constants";
import {
  compileLogPattern,
  logParameterRegistry,
  LogParameterPayload,
  renderPattern,
  LogParameterDescriptor,
} from "./logParameters";
import {
  Environment,
  getEnvironmentRevision,
  LoggedEnvironment,
} from "./environment";
import { getObjectName, isClass, isFunction, isInstance } from "./utils";

/**
 * @description Symbol key marking the root context of a logger child chain.
 * @summary Attached to each logger instance with a copy of its base context so
 * child loggers created by `for`/`clear` can distinguish root context segments
 * from per-call context extensions.
 * @constant {symbol}
 * @memberOf module:Logging
 */
export const ROOT_CONTEXT_SYMBOL = Symbol("MiniLoggerRootContext");

/**
 * @description The allowlist of keys included in the global logging configuration snapshot.
 * @summary Combines the keys of {@link DefaultLoggingConfig} with the optional logging-only keys `app`, `correlationId`, `transports`, and `pinoOptions`, de-duplicated through a `Set`. {@link Logging.resolveConfigSnapshot} iterates only these keys, so unrelated environment entries accumulated into {@link LoggedEnvironment} (for example database credentials or arbitrary application settings) never leak into the frozen logging snapshot and never force environment proxy traversal.
 * @type {string[]}
 */
const LOGGING_CONFIG_KEYS = Array.from(
  new Set<string>([
    ...Object.keys(DefaultLoggingConfig),
    "app",
    "correlationId",
    "transports",
    "pinoOptions",
  ])
);

/**
 * @description Per-logger cache of resolved configuration snapshots.
 * @summary Maps each logger instance to the configuration snapshot built for it and the {@link Logging.getConfigVersion} revision at which it was built. Using a `WeakMap` instead of an instance field keeps the cache out of the logger's own enumerable keys (so object hashing and serialization never walk cached configuration or environment proxies) and allows entries to be garbage-collected with their logger. {@link MiniLogger.getConfigSnapshot} reuses an entry while its version matches the current revision, and {@link MiniLogger.setConfig} deletes the entry to force recomputation.
 * @type {WeakMap<object, {version: number, snapshot: LoggingConfig}>}
 */
const configSnapshotCache = new WeakMap<
  object,
  { version: number; snapshot: LoggingConfig }
>();

/**
 * @description Produces a plain, proxy-free deep clone of a configuration value.
 * @summary Returns primitives and objects with a non-plain prototype unchanged, guards arrays and plain objects against cycles with `seen`, clones arrays recursively, and copies enumerable string-keyed own properties of plain objects (`Object.prototype` or `null` prototype) through their property descriptors so getters are not invoked and property attributes are preserved. Used by {@link Logging.resolveConfigSnapshot} for nested configuration such as `theme` and `redaction` so the frozen snapshot contains detached plain objects rather than `Environment` proxies.
 * @param {unknown} value - The configuration value to clone.
 * @param {WeakSet<object>} [seen=new WeakSet()] - The set of currently visited objects used to break cycles.
 * @return {unknown} A plain clone for arrays and plain objects, or the original value for primitives and non-plain objects.
 */
const clonePlainConfigValue = (value: unknown, seen = new WeakSet<object>()): unknown => {
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return value;
  if (Array.isArray(value)) {
    seen.add(value);
    const cloned = value.map((entry) => clonePlainConfigValue(entry, seen));
    seen.delete(value);
    return cloned;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  seen.add(value);
  const cloned: Record<string, unknown> = {};
  Object.keys(value as Record<string, unknown>).forEach((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor) return;
    if ("value" in descriptor) {
      Object.defineProperty(cloned, key, {
        ...descriptor,
        value: clonePlainConfigValue(descriptor.value, seen),
      });
    } else {
      Object.defineProperty(cloned, key, descriptor);
    }
  });
  seen.delete(value);
  return cloned;
};

const defaultRedactingFilter = new RedactingFilter();
const activeTransportObjects = new WeakSet<object>();
const activeTransportIds = new Set<string>();

/**
 * @description Determines whether a value is a record-aware transport.
 * @summary Returns `true` for a non-null object or function exposing a callable `log` method that declares at most one argument. The arity check distinguishes the record transport contract `log(record)` from string-only `write(chunk)` transports and rejects functions that expect additional arguments. The `log` property probe is guarded so a throwing getter is treated as absent and returns `false`. This predicate is used by {@link MiniLogger.dispatchTransports} and by the Pino/Winston adapters to separate record-aware transports from native destination transports.
 * @param {unknown} value - The candidate transport value to inspect.
 * @returns {boolean} `true` when `value` structurally implements {@link LogRecordTransport}; otherwise `false`.
 * @function isLogRecordTransport
 * @example
 * const recordTransport = { log(record) { console.log(record.filteredMessage); } };
 * isLogRecordTransport(recordTransport); // true
 * @memberOf module:Logging
 */
export const isLogRecordTransport = (
  value: unknown
): value is LogRecordTransport => {
  if (!value || (typeof value !== "object" && typeof value !== "function"))
    return false;
  try {
    const log = (value as { log?: unknown }).log;
    return typeof log === "function" && log.length <= 1;
  } catch {
    return false;
  }
};

/**
 * @description Determines whether a value is a string-only transport.
 * @summary Returns `true` for a non-null object or function that is not already record-aware (see {@link isLogRecordTransport}) and exposes a callable `write` method. The `log` and `write` property probes are guarded so throwing getters are treated as absent. This is the compatibility contract for legacy `{ write(chunk) }` transports, Pino destination streams, and Winston transports; record-aware transports that also happen to define `write` are classified only as record transports.
 * @param {unknown} value - The candidate transport value to inspect.
 * @returns {boolean} `true` when `value` structurally implements {@link LogStringTransport}; otherwise `false`.
 * @function isLogStringTransport
 * @example
 * isLogStringTransport({ write(chunk) { process.stdout.write(chunk); } }); // true
 * @memberOf module:Logging
 */
export const isLogStringTransport = (
  value: unknown
): value is LogStringTransport => {
  if (!value || (typeof value !== "object" && typeof value !== "function"))
    return false;
  if (isLogRecordTransport(value)) return false;
  try {
    return typeof (value as { write?: unknown }).write === "function";
  } catch {
    return false;
  }
};

const getTransportId = (transport: unknown): string | undefined => {
  try {
    const idValue = (transport as { id?: unknown }).id;
    return typeof idValue === "string" && idValue.length ? idValue : undefined;
  } catch {
    return undefined;
  }
};

/**
 * @description Resolves and deduplicates a configured transport list.
 * @summary Normalizes the `transports` configuration into an ordered array of usable values. Non-array input yields an empty array; nullish or non-object/non-function entries are dropped; repeated object references are kept only once; and when a transport exposes a readable non-empty string `id`, only the first transport carrying that id is kept. The `id` probe is guarded so a throwing getter is treated as absent. The first-seen order is preserved, and the input array is never mutated. Pino and Winston also use this helper before filtering record-aware entries out of their native transport lists.
 * @param {unknown} transports - The raw `transports` configuration value to resolve.
 * @returns {unknown[]} A new array of valid, deduplicated transports in first-seen order.
 * @function resolveTransportList
 * @example
 * const first = { id: "sink", write() {} };
 * const duplicate = { id: "sink", write() {} };
 * resolveTransportList([first, first, duplicate, null]);
 * // => [first]
 * @memberOf module:Logging
 */
export const resolveTransportList = (transports: unknown): unknown[] => {
  if (!Array.isArray(transports)) return [];
  const seenObjects = new Set<unknown>();
  const seenIds = new Set<string>();
  const resolved: unknown[] = [];
  transports.forEach((transport) => {
    if (
      !transport ||
      (typeof transport !== "object" && typeof transport !== "function")
    )
      return;
    if (seenObjects.has(transport)) return;
    seenObjects.add(transport);
    const id = getTransportId(transport);
    if (id !== undefined) {
      if (seenIds.has(id)) return;
      seenIds.add(id);
    }
    resolved.push(transport);
  });
  return resolved;
};

/**
 * @description Envelope keys owned by the logging engine rather than by callers.
 * @summary Structured backends (pino/winston) write these fields themselves to describe the log entry. Caller-supplied `meta` must never be allowed to spoof or overwrite them, so they are stripped before metadata is merged into an emitted record. The reserved keys are: `level`, `time`, `timestamp`, `pid`, `hostname`, `name`, `msg`, `message`, `err`, `stack`, `errorCode`, `errorName`, `action`, `actionCode`, `context`, `correlationId`.
 * @const {ReadonlySet<string>} RESERVED_LOG_META_KEYS
 * @memberOf module:Logging
 */
export const RESERVED_LOG_META_KEYS: ReadonlySet<string> = new Set([
  "level",
  "time",
  "timestamp",
  "pid",
  "hostname",
  "name",
  "msg",
  "message",
  "err",
  "stack",
  "errorCode",
  "errorName",
  "action",
  "actionCode",
  "context",
  "correlationId",
]);

/**
 * @description Removes reserved envelope keys from caller-supplied metadata.
 * @summary Returns a shallow copy of `meta` without any {@link RESERVED_LOG_META_KEYS}, so adapters can merge user metadata without letting it override engine-owned fields. The unsafe keys `__proto__` and `toJSON` are also dropped. Non-reserved keys are preserved unchanged, and the original object is never mutated.
 * @param {LogMeta} [meta] - The caller-supplied metadata to sanitize.
 * @return {LogMeta | undefined} A sanitized copy, or the original `undefined`/empty input.
 * @function stripReservedLogMeta
 * @memberOf module:Logging
 */
export const stripReservedLogMeta = (
  meta: LogMeta | undefined
): LogMeta | undefined => {
  if (!meta) return meta;
  const sanitized: LogMeta = {};
  Object.keys(meta).forEach((key) => {
    if (
      key === "__proto__" ||
      key === "toJSON" ||
      RESERVED_LOG_META_KEYS.has(key)
    )
      return;
    sanitized[key] = meta[key];
  });
  return sanitized;
};

/**
 * @description A minimal logger implementation.
 * @summary MiniLogger is a lightweight logging class that implements the Logger interface. It provides basic logging functionality with support for different log levels, verbosity, context-aware logging, and customizable formatting.
 * @param {string} [context] - The context (typically class name) this logger is associated with.
 * @param {Partial<LoggingConfig>} [conf] - Optional configuration to override global settings.
 * @param {string[]} [baseContext=[]] - The base context for the logger.
 * @class MiniLogger
 * @example
 * // Create a new logger for a class
 * const logger = new MiniLogger('MyClass');
 *
 * // Log messages at different levels
 * logger.info('This is an info message');
 * logger.debug('This is a debug message');
 * logger.error('Something went wrong');
 *
 * // Create a child logger for a specific method
 * const methodLogger = logger.for('myMethod');
 * methodLogger.verbose('Detailed information', 2);
 *
 * // Log with custom configuration
 * logger.for('specialMethod', { style: true }).info('Styled message');
 */
export class MiniLogger implements Logger {
  protected context: string[];
  protected baseContext: string[];
  /**
   * @description This logger's local configuration overrides, if any.
   * @summary Defined as a non-enumerable own property by the constructor and by {@link MiniLogger.createChild}, so `Object.keys`, object hashing, and serialization on a logger never traverse its local configuration or any environment proxies referenced by it. When present it is overlaid on the global snapshot in {@link MiniLogger.getConfigSnapshot} and read first by {@link MiniLogger.config}.
   * @type {Partial<LoggingConfig> | undefined}
   */
  protected conf?: Partial<LoggingConfig>;

  constructor(
    context?: string,
    conf?: Partial<LoggingConfig>,
    baseContext: string[] = []
  ) {
    Object.defineProperty(this, "conf", {
      value: conf,
      writable: true,
      enumerable: false,
      configurable: true,
    });
    this.baseContext = Array.isArray(baseContext) ? [...baseContext] : [];
    if (context) this.baseContext.push(context);
    this.context = [...this.baseContext];
    (this as any)[ROOT_CONTEXT_SYMBOL] = [...this.baseContext];
  }

  protected config<K extends keyof LoggingConfig>(key: K): LoggingConfig[K] {
    if (this.conf && key in this.conf)
      return this.conf[key] as LoggingConfig[K];
    return (Logging.getConfig() as LoggingConfig)[key];
  }

  /**
   * @description Creates a lightweight child logger without mutating the receiver.
   * @summary Allocates the child with `Object.create(Object.getPrototypeOf(this))`, copies the receiver's own fields, then assigns fresh `baseContext`/`context` copies, defines the child `conf` as a non-enumerable own property, and sets the root-context marker. Because the prototype and copied fields are preserved, the child keeps the concrete logger subclass (`MiniLogger`, `PinoLogger`, `WinstonLogger`, or a custom subclass) and any subclass-specific state captured on the receiver. The per-logger snapshot cache is keyed by logger identity, so the new child starts with no cached configuration snapshot.
   * @param {string[]} context - The child's full context segments.
   * @param {Partial<LoggingConfig>} [conf] - The child configuration override object, stored by reference on the child.
   * @return {this} A new child logger of the same concrete type; the receiver is unchanged.
   */
  protected createChild(
    context: string[],
    conf: Partial<LoggingConfig> | undefined
  ): this {
    const child = Object.create(Object.getPrototypeOf(this)) as this;
    Object.assign(child, this as unknown as Record<string, unknown>);
    child.baseContext = [...this.baseContext];
    child.context = [...context];
    Object.defineProperty(child, "conf", {
      value: conf,
      writable: true,
      enumerable: false,
      configurable: true,
    });
    (child as any)[ROOT_CONTEXT_SYMBOL] = [...child.baseContext];
    return child;
  }

  for(config: Partial<LoggingConfig>): this;
  for(
    method:
      | string
      | ((...args: any[]) => any)
      | { new (...args: any[]): any }
      | object
  ): this;
  for(
    method:
      | string
      | ((...args: any[]) => any)
      | { new (...args: any[]): any }
      | object
      | Partial<LoggingConfig>,
    config: Partial<LoggingConfig>,
    ...args: any[]
  ): this;
  /**
   * @description Creates a lightweight child logger for a specific method, context, or configuration overlay.
   * @summary Returns a non-mutating child view created by {@link MiniLogger.createChild}: the child preserves the concrete subclass (`MiniLogger`, `PinoLogger`, `WinstonLogger`, or a custom subclass), extends the current context with the resolved method/class name, and receives a new configuration object when an overlay is supplied (parent `conf` merged with the overlay). The receiver's context and configuration are never mutated.
   * @param {string | Function | object | Partial<LoggingConfig>} [method] - The method name, function, class, instance, or configuration overlay to create a logger for.
   * @param {Partial<LoggingConfig>} [config] - Optional configuration overrides merged into a new child configuration object.
   * @param {...any[]} args - Reserved for factory compatibility.
   * @return {this} A new lightweight child logger with the extended context and merged configuration; the receiver is unchanged.
   */
  for(
    method?:
      | string
      | ((...args: any[]) => any)
      | { new (...args: any[]): any }
      | object
      | Partial<LoggingConfig>,
    config?: Partial<LoggingConfig>,
    ...args: any[] // eslint-disable-line @typescript-eslint/no-unused-vars
  ): this {
    let contextName: string | undefined;
    let childConfig = config;
    const parentContext = this.getContextSegments();

    if (typeof method === "string") {
      contextName = method;
    } else if (method !== undefined) {
      if (isClass(method) || isInstance(method) || isFunction(method)) {
        contextName = getObjectName(method);
      } else if (!childConfig && method && typeof method === "object") {
        childConfig = method as Partial<LoggingConfig>;
      }
    }

    const contextSegments = contextName
      ? [...parentContext, contextName]
      : [...parentContext];
    const conf = childConfig
      ? { ...(this.conf || {}), ...childConfig }
      : this.conf;

    return this.createChild(contextSegments, conf);
  }

  /**
   * @description Resolves the effective configuration for this logger, cached by global configuration revision.
   * @summary Overlays this logger's local `conf` on the frozen global configuration snapshot from {@link Logging.getConfig}, which is restricted to the logging allowlist and contains plain values rather than environment proxies. The result is cached per logger in the module-level {@link configSnapshotCache} `WeakMap` keyed by {@link Logging.getConfigVersion}, so repeated lookups reuse the same object until the global logging configuration or environment changes or {@link MiniLogger.setConfig} deletes the cache entry. Because the cache lives outside the instance, it adds no enumerable or hidden fields to the logger. Record building captures this snapshot once so every field of a single {@link LogRecord} is rendered from one consistent configuration.
   * @return {LoggingConfig} The effective configuration snapshot for this logger.
   */
  protected getConfigSnapshot(): LoggingConfig {
    const version = Logging.getConfigVersion();
    const cached = configSnapshotCache.get(this);
    if (cached && cached.version === version) return cached.snapshot;
    const global = Logging.getConfig() as LoggingConfig;
    const snapshot: LoggingConfig = this.conf
      ? ({ ...global, ...this.conf } as LoggingConfig)
      : global;
    configSnapshotCache.set(this, { version, snapshot });
    return snapshot;
  }

  protected getContextSegments(): string[] {
    if (Array.isArray(this.context)) return [...this.context];
    if (typeof this.context === "string" && this.context) return [this.context];
    return [];
  }

  /**
   * @description Resolves the effective filter chain for a configuration snapshot.
   * @summary When `config.filters` is omitted (`undefined`), returns the shared default {@link RedactingFilter} unless `config.redaction.enabled` is explicitly `false`, in which case it returns an empty chain. When `config.filters` is an explicit array (including `[]` or a custom filter list), it replaces the default chain entirely and only entries that are non-null objects with a callable `filter` method are kept. This is why `redaction.enabled: false` disables the default redaction, while an explicit empty or custom `filters` array also opts out of it.
   * @param {LoggingConfig} config - The configuration snapshot whose `filters` and `redaction` settings are resolved.
   * @returns {LoggingFilter[]} The ordered filter chain to apply to messages and metadata.
   */
  protected resolveFilters(config: LoggingConfig): LoggingFilter[] {
    const candidate = config.filters;
    if (candidate === undefined) {
      return config.redaction?.enabled === false
        ? []
        : [defaultRedactingFilter];
    }
    if (!Array.isArray(candidate)) return [];
    return candidate.filter(
      (entry): entry is LoggingFilter =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as LoggingFilter).filter === "function"
    );
  }

  protected applyFilters(
    message: string,
    context: string[],
    config: LoggingConfig
  ): string {
    const filters = this.resolveFilters(config);
    if (!filters.length) return message;
    return filters.reduce((current, filter) => {
      try {
        const next = filter.filter(config, current, [...context]);
        return typeof next === "string" ? next : current;
      } catch {
        return current;
      }
    }, message);
  }

  /**
   * @description Applies metadata filtering to a structured metadata object.
   * @summary First creates a defensive clone with {@link sanitizeMeta} so the caller's metadata object is never mutated and circular or overly deep structures are made safe; the clone also strips `__proto__`/`toJSON`, drops functions and symbols, converts BigInt to strings, normalizes opaque values to safe placeholders, and replaces unreadable getters fail-closed. It then runs only the filters in the effective chain that implement {@link LoggingFilter.filterMeta}, in configured order, passing a fresh context copy to each. A filter returning an object replaces the current metadata; a non-object return, thrown error, or missing `filterMeta` leaves the metadata as-is. The returned object becomes `LogRecord.meta` and is therefore the filtered metadata consumed by console raw/JSON output, Pino and Winston.
   * @param {LogMeta} meta - The caller-supplied metadata to clone and filter.
   * @param {string[]} context - The resolved context segments for the log entry.
   * @param {LoggingConfig} config - The configuration snapshot providing the effective filter chain and redaction settings.
   * @returns {LogMeta} A filtered, caller-safe metadata object for the normalized record.
   */
  protected applyMetaFilters(
    meta: LogMeta,
    context: string[],
    config: LoggingConfig
  ): LogMeta {
    const filters = this.resolveFilters(config).filter(
      (filter) => typeof filter.filterMeta === "function"
    );
    let current = sanitizeMeta(meta);
    for (const filter of filters) {
      const filterMeta = filter.filterMeta;
      if (typeof filterMeta !== "function") continue;
      try {
        const next = filterMeta.call(filter, config, current, [...context]);
        if (next && typeof next === "object") current = next;
      } catch {
        continue;
      }
    }
    return current;
  }

  /**
   * @description Creates a formatted log string.
   * @summary Generates a log string with timestamp, colored log level, context, and message.
   * @param {LogLevel} [level] - The log level for this message. Omitted (`undefined`) for action entries, which carry no severity level.
   * @param {StringLike | Error} message - The message to log or an Error object.
   * @param {Error} [error] - Optional error to extract stack trace to include in the log.
   * @return {string} A formatted log string with all components.
   */
  protected createLog(
    level: LogLevel | undefined,
    message: StringLike | Error,
    error?: Error,
    meta?: LogMeta,
    action?: string,
    actionCode?: number
  ): string {
    return this.renderRecord(
      this.buildRecord(level, message, error, meta, action, actionCode)
    );
  }

  /**
   * @description Normalizes a log call into a single structured {@link LogRecord}.
   * @summary The first half of the normalize→render→emit contract: it captures a consistent configuration snapshot (via {@link MiniLogger.getConfigSnapshot}) and context, applies the configured {@link LoggingFilter} chain to the message and (via {@link MiniLogger.applyMetaFilters}) to a defensively cloned metadata object, extracts error details (`code`, `name`, stack label and rendered stack, filtering the error message/stack text and the derived `errorName` as well) and resolves timestamp/correlation fields. The live `LogRecord.error` keeps the original `Error` instance (including its original `name`) for record-aware transports, while `errorName` stores the filtered name for rendered output. Metadata is redacted by default through the built-in {@link RedactingFilter} unless disabled or replaced by an explicit filter list; the filtered object is stored on `LogRecord.meta`, and `metaString` is additionally run through the message filter chain for rendered output compatibility. Every logging method funnels through here, so all backends see the same normalized fields rather than re-deriving them. Adapters override {@link MiniLogger.emit} rather than this method unless they need to change normalization itself.
   * @param {LogLevel} [level] - The severity level for the entry. Omitted (`undefined`) when building an action record.
   * @param {StringLike | Error} message - The message to normalize, or an {@link Error} whose message should be used.
   * @param {Error} [error] - Optional error to extract stack trace and code/name metadata from.
   * @param {LogMeta} [meta] - Optional structured metadata; retained only when display is enabled or the entry is an action.
   * @param {string} [action] - The action name; its presence marks the record as an action entry.
   * @param {number} [actionCode] - Optional numeric code accompanying the action name.
   * @return {LogRecord} The normalized record shared by every renderer and adapter.
   */
  protected buildRecord(
    level: LogLevel | undefined,
    message: StringLike | Error,
    error?: Error,
    meta?: LogMeta,
    action?: string,
    actionCode?: number
  ): LogRecord {
    const configSnapshot = this.getConfigSnapshot();
    const styleEnabled = Boolean(configSnapshot.style);
    const separator = configSnapshot.separator;
    const app = (configSnapshot as LoggingConfig & { app?: string }).app;
    const timestamp = configSnapshot.timestamp
      ? new Date().toISOString()
      : undefined;
    const contextSegments = this.getContextSegments();
    const rawMessage =
      typeof message === "string"
        ? message
        : message instanceof Error
          ? message.message
          : String(message);
    const filteredMessage = this.applyFilters(
      rawMessage,
      contextSegments,
      configSnapshot
    );
    const isAction = action !== undefined;
    const showMeta = isAction || Boolean(configSnapshot.meta);
    const metaPayload = showMeta && meta ? meta : undefined;
    const filteredMeta = metaPayload
      ? this.applyMetaFilters(metaPayload, contextSegments, configSnapshot)
      : undefined;
    const metaString = filteredMeta
      ? this.formatMeta(filteredMeta)
      : undefined;
    const filteredMetaString = metaString
      ? this.applyFilters(metaString, contextSegments, configSnapshot)
      : undefined;
    const correlationIdValue = configSnapshot.correlationId;
    const correlationId =
      correlationIdValue !== undefined && correlationIdValue !== null
        ? String(correlationIdValue)
        : undefined;

    let stack: string | undefined;
    let stackLabel: string | undefined;
    let errorCode: number | undefined;
    let errorName: string | undefined;
    let caught: Error | undefined;
    if (error || message instanceof Error) {
      const candidate = error || (message as Error);
      caught = candidate;
      const candidateCode = (candidate as { code?: unknown }).code;
      if (typeof candidateCode === "number") {
        errorCode = candidateCode;
      }
      const candidateName = (candidate as { name?: unknown }).name;
      if (typeof candidateName === "string" && candidateName.length) {
        errorName = this.applyFilters(
          candidateName,
          contextSegments,
          configSnapshot
        );
      }
      if (candidate.stack) {
        stackLabel =
          typeof message === "string"
            ? filteredMessage
            : this.applyFilters(
                String(candidate.message ?? ""),
                contextSegments,
                configSnapshot
              );
        const filteredStack = this.applyFilters(
          candidate.stack,
          contextSegments,
          configSnapshot
        );
        const styledStack = styleEnabled
          ? Logging.theme(filteredStack, "stack", level)
          : filteredStack;
        stack = ` | ${stackLabel} - Stack trace:\n${styledStack}`;
      }
    }

    return {
      level,
      message: rawMessage,
      context: contextSegments,
      meta: filteredMeta,
      error: caught,
      timestamp,
      correlationId,
      action,
      actionCode,
      errorCode,
      errorName,
      stack,
      stackLabel,
      filteredMessage,
      metaString: filteredMetaString,
      config: configSnapshot,
      app: typeof app === "string" && app.length ? app : undefined,
      separator,
    };
  }

  /**
   * @description Builds a redacted copy of an error for native structured serialization.
   * @summary Copies the error into a new {@link Error} whose `name`, `message` and `stack` are all rewritten by the active message filter chain, and meta-filters the error's own enumerable extra properties (excluding `message`, `name` and `stack`) through {@link MiniLogger.applyMetaFilters}. Getter failures become `"[Unreadable]"`, and `__proto__`/`toJSON` are skipped when copying extras. Used by the Pino and Winston adapters so native serialized `err`/`stack` fields (including `Error.name` and `errorName`) do not leak secrets; the original live {@link Error} instance, with its original `name`, remains on `LogRecord.error` for record-aware transports.
   * @param {Error} error - The live error to serialize safely.
   * @param {LoggingConfig} config - The configuration snapshot providing the effective filter chain.
   * @param {string[]} context - The resolved context segments for the entry.
   * @returns {Error} A new Error carrying filtered name/message/stack and meta-filtered extra own properties.
   */
  protected serializeError(
    error: Error,
    config: LoggingConfig,
    context: string[]
  ): Error {
    const safeMessage = this.applyFilters(
      String(error.message ?? ""),
      context,
      config
    );
    const serialized = new Error(safeMessage);
    if (error.name)
      serialized.name = this.applyFilters(String(error.name), context, config);
    if (typeof error.stack === "string") {
      serialized.stack = this.applyFilters(error.stack, context, config);
    }
    const extras: Record<string, unknown> = {};
    try {
      Object.keys(error).forEach((key) => {
        if (key === "message" || key === "name" || key === "stack") return;
        try {
          extras[key] = (error as unknown as Record<string, unknown>)[key];
        } catch {
          extras[key] = "[Unreadable]";
        }
      });
    } catch {
      return serialized;
    }
    if (Object.keys(extras).length) {
      const safeExtras = this.applyMetaFilters(extras, context, config);
      Object.keys(safeExtras).forEach((key) => {
        if (key === "__proto__" || key === "toJSON") return;
        try {
          (serialized as unknown as Record<string, unknown>)[key] =
            safeExtras[key];
        } catch {
          return;
        }
      });
    }
    return serialized;
  }

  /**
   * @description Renders a normalized {@link LogRecord} into its final output string.
   * @summary The second half of the normalize→render→emit contract: it maps the record onto the log-parameter pattern, applies theme styling when enabled, and serializes according to the configured {@link LoggingMode} - `json` emits a JSON object from every known parameter, `raw` emits the compiled pattern (appending `metaString` when the pattern does not already include meta). Status/level gating happens in {@link MiniLogger.log}, not here, so this method always renders the record it is given.
   * @param {LogRecord} record - The normalized record to render.
   * @return {string} The fully rendered output line or JSON string for the configured format.
   * @throws {Error} When the configured format is not supported.
   */
  protected renderRecord(record: LogRecord): string {
    const level = record.level;
    const styleEnabled = Boolean(record.config.style);
    const applyTheme = (value: string, type: string) =>
      styleEnabled ? Logging.theme(value, type as any, level) : value;

    const payload: LogParameterPayload = {
      config: record.config,
      level,
      context: record.context,
      timestamp: record.timestamp,
      app: record.app,
      separator: record.separator,
      correlationId: record.correlationId,
      rawMessage: record.message,
      filteredMessage: record.filteredMessage,
      meta: record.meta,
      metaString: record.metaString,
      stack: record.stack,
      stackLabel: record.stackLabel,
      action: record.action,
      actionCode: record.actionCode,
      errorCode: record.errorCode,
      errorName: record.errorName,
      applyTheme,
    };

    const pattern = record.config.pattern || "";
    const definition = compileLogPattern(pattern);
    const rendered = logParameterRegistry.render(payload, definition.keys);

    switch (record.config.format) {
      case "json": {
        const jsonValues = logParameterRegistry.render(
          payload,
          logParameterRegistry.keys()
        );
        const logEntry: Record<string, string | LogMeta> = {};
        Object.entries(jsonValues).forEach(([key, value]) => {
          if (key === "meta") return;
          logEntry[key] = value;
        });
        if (payload.meta) {
          logEntry.meta = payload.meta;
        }
        return JSON.stringify(logEntry);
      }
      case "raw": {
        let generated = this.normalizePatternSpacing(
          renderPattern(definition, rendered)
        );
        if (!definition.includesMeta && record.metaString) {
          generated = generated
            ? `${generated} ${record.metaString}`
            : record.metaString;
        }
        return generated;
      }
      default:
        throw new Error(
          `Unsupported logging format: ${record.config.format}`
        );
    }
  }

  private formatMeta(meta: LogMeta): string {
    try {
      return JSON.stringify(meta);
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (err: unknown) {
      return String(meta);
    }
  }

  protected normalizePatternSpacing(value: string): string {
    return value.replace(/[ \t]{2,}/g, " ").replace(/^[ \t]+|[ \t]+$/g, "");
  }

  /**
   * @description Resolves the console method used to emit a given log level.
   * @summary Maps each {@link LogLevel} to the console method that should carry it (error levels to `console.error`, warn to `console.warn`, etc).
   * @param {LogLevel} level - The log level to resolve a console method for.
   * @return The console method for that level.
   */
  protected methodFor(level: LogLevel): (...args: any[]) => void {
    switch (level) {
      case LogLevel.benchmark:
        return console.log;
      case LogLevel.fatal:
      case LogLevel.critical:
      case LogLevel.error:
        return console.error;
      case LogLevel.info:
      case LogLevel.verbose:
        return console.log;
      case LogLevel.debug:
        return console.debug;
      case LogLevel.trace:
        return console.trace;
      case LogLevel.warn:
        return console.warn;
      case LogLevel.silly:
        return console.debug;
      default:
        throw new Error("Invalid log level");
    }
  }

  /**
   * @description Emits an already-formatted log line.
   * @summary The single place every logging method funnels through to actually write output, so console access stays in one spot.
   * @param method - The console method to invoke (e.g. `console.log`, `console.error`).
   * @param {string} formatted - The fully formatted log line, as produced by {@link createLog}.
   * @return {void}
   */
  protected write(method: (...args: any[]) => void, formatted: string): void {
    method(formatted);
  }

  /**
   * @description Resolves the configured transports for a log record or configuration.
   * @summary Delegates to {@link resolveTransportList} so the configured `transports` array is normalized, invalid entries are dropped, and duplicates are removed by object identity and non-empty string `id` while preserving first-seen order.
   * @param {LoggingConfig} config - The configuration snapshot whose `transports` array should be resolved.
   * @returns {unknown[]} The deduplicated transport list.
   */
  protected resolveTransports(config: LoggingConfig): unknown[] {
    return resolveTransportList(config.transports);
  }

  /**
   * @description Dispatches one normalized record to every configured transport.
   * @summary Iterates the deduplicated transports from {@link MiniLogger.resolveTransports} and calls the matching contract: record-aware transports (via {@link isLogRecordTransport}) receive `log(record)` (including the live `Error` instance when present), while string-only transports (via {@link isLogStringTransport}) receive `write(rendered)`. When `recordAwareOnly` is `true`, string-only transports are skipped so Pino and Winston can leave them to their native driver. Transport detection and `id` probes are guarded against throwing getters. Re-entrancy is guarded per transport object and id so a transport that logs internally cannot recursively dispatch to itself. A transport that throws is isolated and skipped without preventing remaining transports or the caller's backend from running; entries that implement neither contract are ignored.
   * @param {LogRecord} record - The normalized record (with already-filtered message and metadata) to deliver.
   * @param {string} rendered - The rendered line passed to string-only transports; ignored by record-aware transports.
   * @param {boolean} [recordAwareOnly=false] - When `true`, dispatch only to record-aware transports and leave string-only transports to the native adapter.
   * @returns {void}
   * @mermaid
   * %%{init: {'theme':'base','themeVariables':{'primaryColor':'#E8F0FE','primaryTextColor':'#1A1A1A','primaryBorderColor':'#7A9CC6','lineColor':'#5B7C99','actorBkg':'#E8F0FE','actorBorder':'#7A9CC6','actorTextColor':'#1A1A1A','signalColor':'#4A6B8A','signalTextColor':'#1A1A1A','activationBkgColor':'#D6E4F5','activationBorderColor':'#7A9CC6'}}}%%
   * sequenceDiagram
   *   autonumber
   *   participant E as emit
   *   participant D as dispatchTransports
   *   participant T as Transport
   *   E->>D: dispatchTransports(record, rendered, recordAwareOnly)
   *   activate D
   *   loop each deduplicated transport
   *     alt record-aware transport
   *       D->>T: log(record)
   *       activate T
   *       T-->>D: return or thrown error isolated
   *       deactivate T
   *     else string-only transport
   *       D->>T: write(rendered)
   *       activate T
   *       T-->>D: return or thrown error isolated
   *       deactivate T
   *     end
   *   end
   *   deactivate D
   */
  protected dispatchTransports(
    record: LogRecord,
    rendered: string,
    recordAwareOnly = false
  ): void {
    const transports = this.resolveTransports(record.config);
    transports.forEach((transport) => {
      const recordAware = isLogRecordTransport(transport);
      if (recordAwareOnly && !recordAware) return;
      if (!recordAware && !isLogStringTransport(transport)) return;
      const target = transport as object;
      const id = getTransportId(transport);
      if (
        activeTransportObjects.has(target) ||
        (id !== undefined && activeTransportIds.has(id))
      )
        return;
      activeTransportObjects.add(target);
      if (id !== undefined) activeTransportIds.add(id);
      try {
        if (recordAware) {
          (transport as LogRecordTransport).log(record);
        } else {
          (transport as LogStringTransport).write(rendered);
        }
      } catch {
        return;
      } finally {
        activeTransportObjects.delete(target);
        if (id !== undefined) activeTransportIds.delete(id);
      }
    });
  }

  private runTransportLifecycle(
    method: "flush" | "close",
    recordAwareOnly = false
  ): Promise<void> {
    const transports = this.resolveTransports(this.getConfigSnapshot());
    const tasks: Promise<void>[] = [];
    transports.forEach((transport) => {
      if (recordAwareOnly && !isLogRecordTransport(transport)) return;
      try {
        const fn = (transport as Record<string, unknown>)[method];
        if (typeof fn !== "function") return;
        const result = (fn as () => unknown).call(transport);
        if (
          result !== null &&
          result !== undefined &&
          typeof (result as PromiseLike<unknown>).then === "function"
        ) {
          tasks.push(
            Promise.resolve(result).then(
              () => undefined,
              () => undefined
            )
          );
        }
      } catch {
        return;
      }
    });
    return Promise.all(tasks).then(() => undefined);
  }

  /**
   * @description Invokes the `flush` lifecycle hook on configured transports.
   * @summary Resolves transports from the current configuration snapshot, calls each transport's `flush()` method when present, and awaits any Promise-like results. The `flush` property probe is guarded against throwing getters. When `recordAwareOnly` is `true`, string-only transports are skipped (used by the Pino and Winston adapters, which handle their native drivers separately). Missing hooks are ignored, and thrown errors or rejected promises from individual transports are isolated so the returned Promise always resolves.
   * @param {boolean} [recordAwareOnly=false] - When `true`, flush only record-aware transports.
   * @returns {Promise<void>} A Promise that resolves once all invoked flush hooks have settled.
   */
  protected flushTransports(recordAwareOnly = false): Promise<void> {
    return this.runTransportLifecycle("flush", recordAwareOnly);
  }

  /**
   * @description Invokes the `close` lifecycle hook on configured transports.
   * @summary Resolves transports from the current configuration snapshot, calls each transport's `close()` method when present, and attaches settlement handling to any Promise-like results. The `close` property probe is guarded against throwing getters. When `recordAwareOnly` is `true`, string-only transports are skipped (used by the Pino and Winston adapters, which close their native drivers separately). Missing hooks are ignored and transport failures are isolated. Callers that must wait for asynchronous cleanup should await the returned Promise; the public {@link MiniLogger.close} method starts this work without waiting.
   * @param {boolean} [recordAwareOnly=false] - When `true`, close only record-aware transports.
   * @returns {Promise<void>} A Promise that resolves once all invoked close hooks have settled.
   */
  protected closeTransports(recordAwareOnly = false): Promise<void> {
    return this.runTransportLifecycle("close", recordAwareOnly);
  }

  /**
   * @description Flushes pending output on all configured transports.
   * @summary Starts {@link MiniLogger.flushTransports} for the full transport list (both record-aware and string-only transports) and supports dual callback-vs-Promise semantics. Each transport's `flush` property is probed defensively (a throwing getter is ignored). When `cb` is supplied the method returns `void` and invokes the callback once flushing settles; because transport flush failures are isolated, the callback is invoked without an error. When `cb` is omitted the returned Promise resolves after all `flush()` hooks settle.
   * @param {function(Error): void} [cb] - Optional callback invoked once transport flushing settles; passing it switches to callback mode.
   * @returns {void | Promise<void>} `void` in callback mode, otherwise a Promise that resolves when transport flushing completes.
   */
  flush(cb?: (err?: Error) => void): void | Promise<void> {
    const flushed = this.flushTransports();
    if (cb) {
      flushed.then(() => cb());
      return;
    }
    return flushed;
  }

  /**
   * @description Closes configured transports without blocking the caller.
   * @summary Starts {@link MiniLogger.closeTransports} for the full transport list, invoking each transport's optional `close()` hook. Each transport's `close` property is probed defensively (a throwing getter is ignored). The returned Promise from the lifecycle runner is intentionally not awaited, though its settlement and any rejections are handled; transport failures are isolated, so this is safe to call during shutdown after {@link MiniLogger.flush}.
   * @returns {void}
   */
  close(): void {
    void this.closeTransports();
  }

  /**
   * @description Renders and writes a normalized {@link LogRecord} to the console.
   * @summary The final step of the normalize→render→emit contract. It first renders the record and dispatches it to configured transports via {@link MiniLogger.dispatchTransports} (record-aware transports receive the filtered record and live `Error` instance, string-only transports receive the rendered line), then writes the line to the console. Action entries (those carrying an `action`) are always written through `console.log` and bypass level routing, while severity entries are dispatched to the console method resolved by {@link MiniLogger.methodFor}. Backends such as pino and winston override this method to forward the record to their native driver alongside record-aware transports, so this is the single extension point for output.
   * @param {LogRecord} record - The normalized record to render and emit.
   * @return {void}
   */
  protected emit(record: LogRecord): void {
    const formatted = this.renderRecord(record);
    this.dispatchTransports(record, formatted);
    if (record.action !== undefined) {
      this.write(console.log, formatted);
      return;
    }
    this.write(this.methodFor(record.level as LogLevel), formatted);
  }

  /**
   * @description Logs a message with the specified log level.
   * @summary Checks if the message should be logged based on the current log level, then uses the appropriate console method to output the formatted log.
   * @param {LogLevel} level - The log level of the message.
   * @param {StringLike | Error} msg - The message to be logged or an Error object.
   * @param {Error} [error] - Optional stack trace to include in the log.
   * @return {void}
   */
  protected log(
    level: LogLevel,
    msg: StringLike | Error,
    error?: Error,
    meta?: LogMeta
  ): void {
    const confLvl = this.config("level") as LogLevel;
    if (NumericLogLevels[confLvl] < NumericLogLevels[level]) return;
    this.emit(this.buildRecord(level, msg, error, meta));
  }

  /**
   * @description Logs a message at the benchmark level.
   * @summary Logs a message at the benchmark level if the current verbosity setting allows it.
   * @param {StringLike} msg - The message to be logged.
   * @param {object} [meta] - Optional metadata to include with the entry.
   * @return {void}
   */
  benchmark(msg: StringLike, meta?: LogMeta): void {
    this.log(LogLevel.benchmark, msg, undefined, meta);
  }

  /**
   * @description Logs an action: a discrete, named event carrying its own metadata rather than a severity level or a message.
   * @summary Action entries are a separate, more controlled channel from the rest of the {@link Logger} API - they carry no message, are not tied to any {@link LogLevel}, and always print regardless of the configured minimum level. The action name (plus its optional numeric code) is rendered where the level would otherwise appear, and the structured meta is always rendered too, regardless of the `meta` display setting. An entry's payload is exactly: the action string, an optional code, and meta - nothing else.
   * @param {string} action - The action name/identifier.
   * @param {number} [code] - An optional numeric classification code for the action.
   * @param {LogMeta} [meta] - Optional structured metadata, always rendered regardless of the `meta` display setting.
   * @return {void}
   */
  action(action: string, meta?: LogMeta): void;
  action(action: string, code: number, meta?: LogMeta): void;
  action(action: string, codeOrMeta?: number | LogMeta, meta?: LogMeta): void {
    const code = typeof codeOrMeta === "number" ? codeOrMeta : undefined;
    const resolvedMeta =
      typeof codeOrMeta === "number" ? meta : (codeOrMeta as LogMeta);
    this.emit(
      this.buildRecord(undefined, "", undefined, resolvedMeta, action, code)
    );
  }

  /**
   * @description Logs a message at the fatal level.
   * @summary Logs a message at the fatal level for unrecoverable failures.
   * @param {StringLike | Error} msg - The message to be logged or an Error object.
   * @param {Error|object} [e] - Optional error or metadata to include in the log.
   * @param {object} [meta] - Optional metadata to include with the entry when an error is supplied.
   * @return {void}
   */
  fatal(msg: StringLike | Error, e?: Error | LogMeta, meta?: LogMeta): void {
    let errorCandidate: Error | undefined;
    let payloadMeta: LogMeta | undefined;
    if (e instanceof Error) {
      errorCandidate = e;
      payloadMeta = meta;
    } else {
      payloadMeta = e;
    }
    this.log(LogLevel.fatal, msg, errorCandidate, payloadMeta);
  }

  /**
   * @description Logs a message at the critical level.
   * @summary Logs a message at the critical level for severe failures that need immediate attention.
   * @param {StringLike | Error} msg - The message to be logged or an Error object.
   * @param {Error|object} [e] - Optional error or metadata to include in the log.
   * @param {object} [meta] - Optional metadata to include with the entry when an error is supplied.
   * @return {void}
   */
  critical(msg: StringLike | Error, e?: Error | LogMeta, meta?: LogMeta): void {
    let errorCandidate: Error | undefined;
    let payloadMeta: LogMeta | undefined;
    if (e instanceof Error) {
      errorCandidate = e;
      payloadMeta = meta;
    } else {
      payloadMeta = e;
    }
    this.log(LogLevel.critical, msg, errorCandidate, payloadMeta);
  }

  /**
   * @description Logs a message at the silly level.
   * @summary Logs a message at the silly level if the current verbosity setting allows it.
   * @param {StringLike} msg - The message to be logged.
   * @param {number} [verbosity=0] - The verbosity level of the message.
   * @param {object} [meta] - Optional metadata to include with the entry.
   * @return {void}
   */
  silly(
    msg: StringLike,
    verbosityOrMeta: number | LogMeta = 0,
    meta?: LogMeta
  ): void {
    const verbosity = typeof verbosityOrMeta === "number" ? verbosityOrMeta : 0;
    const payloadMeta =
      typeof verbosityOrMeta === "number" ? meta : verbosityOrMeta;
    if ((this.config("verbose") as number) >= verbosity)
      this.log(LogLevel.silly, msg, undefined, payloadMeta);
  }

  /**
   * @description Logs a message at the verbose level.
   * @summary Logs a message at the verbose level if the current verbosity setting allows it.
   * @param {StringLike} msg - The message to be logged.
   * @param {number} [verbosity=0] - The verbosity level of the message.
   * @param {object} [meta] - Optional metadata to include with the entry.
   * @return {void}
   */
  verbose(
    msg: StringLike,
    verbosityOrMeta: number | LogMeta = 0,
    meta?: LogMeta
  ): void {
    const verbosity = typeof verbosityOrMeta === "number" ? verbosityOrMeta : 0;
    const payloadMeta =
      typeof verbosityOrMeta === "number" ? meta : verbosityOrMeta;
    if ((this.config("verbose") as number) >= verbosity)
      this.log(LogLevel.verbose, msg, undefined, payloadMeta);
  }

  /**
   * @description Logs a message at the info level.
   * @summary Logs a message at the info level for general application information.
   * @param {StringLike} msg - The message to be logged.
   * @param {object} [meta] - Optional metadata to include with the entry.
   * @return {void}
   */
  info(msg: StringLike, meta?: LogMeta): void {
    this.log(LogLevel.info, msg, undefined, meta);
  }

  /**
   * @description Logs a message at the debug level.
   * @summary Logs a message at the debug level for detailed troubleshooting information.
   * @param {StringLike} msg - The message to be logged.
   * @param {object} [meta] - Optional metadata to include with the entry.
   * @return {void}
   */
  debug(msg: StringLike, meta?: LogMeta): void {
    this.log(LogLevel.debug, msg, undefined, meta);
  }

  /**
   * @description Logs a message at the error level.
   * @summary Logs a message at the error level for errors and exceptions.
   * @param {StringLike | Error} msg - The message to be logged or an Error object.
   * @param {Error|object} [e] - Optional error or metadata to include in the log.
   * @param {object} [meta] - Optional metadata to include with the entry when an error is supplied.
   * @return {void}
   */
  error(msg: StringLike | Error, e?: Error | LogMeta, meta?: LogMeta): void {
    let errorCandidate: Error | undefined;
    let payloadMeta: LogMeta | undefined;
    if (e instanceof Error) {
      errorCandidate = e;
      payloadMeta = meta;
    } else {
      payloadMeta = e;
    }
    this.log(LogLevel.error, msg, errorCandidate, payloadMeta);
  }

  /**
   * @description Logs a message at the warning level.
   * @summary Logs a message at the warning level for potential issues.
   * @param {StringLike} msg - The message to be logged.
   * @param {object} [meta] - Optional metadata to include with the entry.
   * @return {void}
   */
  warn(msg: StringLike, meta?: LogMeta): void {
    this.log(LogLevel.warn, msg, undefined, meta);
  }

  /**
   * @description Logs a message at the trace level.
   * @summary Logs a message at the trace level for tracing code execution.
   * @param {StringLike} msg - The message to be logged.
   * @param {object} [meta] - Optional metadata to include with the entry.
   * @return {void}
   */
  trace(msg: StringLike, meta?: LogMeta): void {
    this.log(LogLevel.trace, msg, undefined, meta);
  }

  /**
   * @description Updates this logger's configuration locally.
   * @summary Replaces this logger's `conf` field with a new object merging any existing local overrides with the provided configuration, then invalidates this logger's cached configuration snapshot. Parent and sibling loggers are never mutated.
   * @param {Partial<LoggingConfig>} config - The configuration options to apply.
   * @return {void}
   */
  setConfig(config: Partial<LoggingConfig>): void {
    this.conf = { ...(this.conf || {}), ...config };
    configSnapshotCache.delete(this);
  }

  /**
   * @description Returns the logger's root context segments.
   * @summary Returns a fresh copy of the base context so callers cannot mutate
   * the logger's internal root context.
   * @returns {string[]} A copy of the root context segments.
   */
  get root(): string[] {
    return [...this.baseContext];
  }

  /**
   * @description Clears any contextual overrides applied by `for` without mutating the receiver.
   * @summary Returns a reset child view whose context is restored to the logger's base/root context (the `baseContext`/`root` segments) while preserving this logger's configuration overrides. The receiver's context is unchanged, so callers must use the returned logger for the reset context.
   * @return {this} A reset child logger of the same concrete type with preserved config overrides; the receiver is unchanged.
   */
  clear(): this {
    return this.createChild([...this.baseContext], this.conf);
  }
}

/**
 * @description A static class for managing logging operations.
 * @summary The Logging class provides a centralized logging mechanism with support for different log levels, verbosity, and styling. It uses a singleton pattern to maintain a global logger instance and allows creating specific loggers for different classes and methods.
 * @class Logging
 * @example
 * // Set global configuration
 * Logging.setConfig({ level: LogLevel.debug, style: true });
 *
 * // Get a logger for a specific class
 * const logger = Logging.for('MyClass');
 *
 * // Log messages at different levels
 * logger.info('Application started');
 * logger.debug('Processing data...');
 *
 * // Log with context
 * const methodLogger = Logging.for('MyClass.myMethod');
 * methodLogger.verbose('Detailed operation information', 1);
 *
 * // Log errors
 * try {
 *   // some operation
 * } catch (error) {
 *   logger.error(error);
 * }
 * @mermaid
 * classDiagram
 *   class Logger {
 *     <<interface>>
 *     +for(method, config, ...args)
 *     +silly(msg, verbosity)
 *     +verbose(msg, verbosity)
 *     +info(msg)
 *     +debug(msg)
 *     +error(msg)
 *     +setConfig(config)
 *   }
 *
 *   class Logging {
 *     -global: Logger
 *     -_factory: LoggerFactory
 *     -_config: LoggingConfig
 *     +setFactory(factory)
 *     +setConfig(config)
 *     +getConfig()
 *     +get()
 *     +verbose(msg, verbosity)
 *     +info(msg)
 *     +debug(msg)
 *     +silly(msg)
 *     +error(msg)
 *     +for(object, config, ...args)
 *     +because(reason, id)
 *     +theme(text, type, loggerLevel, template)
 *   }
 *
 *   class MiniLogger {
 *     +constructor(context, conf?)
 *   }
 *
 *   Logging ..> Logger : creates
 *   Logging ..> MiniLogger : creates by default
 */
export class Logging {
  /**
   * @description The global logger instance.
   * @summary A singleton instance of Logger used for global logging.
   */
  private static global?: Logger;

  /**
   * @description Factory function for creating logger instances.
   * @summary A function that creates new Logger instances. By default, it creates a MiniLogger.
   */
  private static _factory: LoggerFactory = (
    object?: string,
    config?: Partial<LoggingConfig>
  ) => {
    const base =
      typeof LoggedEnvironment.app === "string"
        ? [LoggedEnvironment.app as string]
        : [];
    return new MiniLogger(object, config, base) as unknown as Logger;
  };

  private static _config: typeof LoggedEnvironment = LoggedEnvironment;
  private static _configRevision = 0;
  private static _configSnapshot?: LoggingConfigSnapshot;
  private static _configSnapshotVersion = -1;

  private constructor() {}

  /**
   * @description Sets the factory function for creating logger instances.
   * @summary Allows customizing how logger instances are created.
   * @param {LoggerFactory} factory - The factory function to use for creating loggers.
   * @return {void}
   */
  static setFactory(factory: LoggerFactory) {
    Logging._factory = factory;
    this.global = undefined;
  }

  /**
   * @description Updates the global logging configuration.
   * @summary Applies each supplied entry to the live global configuration and advances the internal configuration revision, which invalidates cached {@link LoggingConfigSnapshot} values and per-logger configuration snapshots on their next lookup. Only keys present in the logging allowlist ({@link LOGGING_CONFIG_KEYS}: the {@link DefaultLoggingConfig} keys plus `app`, `correlationId`, `transports`, and `pinoOptions`) are reflected in subsequent snapshots; other keys set on the live environment do not appear in the frozen snapshot.
   * @param {Partial<LoggingConfig>} config - The configuration options to apply.
   * @return {void}
   */
  static setConfig(config: Partial<LoggingConfig>): void {
    Object.entries(config).forEach(([k, v]) => {
      (this._config as any)[k] = v as any;
    });
    this._configRevision++;
  }

  /**
   * @description Returns the monotonic revision token for the effective global logging configuration.
   * @summary The token is the sum of the internal global configuration revision (incremented by {@link Logging.setConfig}) and the current environment revision from {@link getEnvironmentRevision}. Any change to logging configuration or the underlying environment changes the token, which invalidates cached {@link LoggingConfigSnapshot} values and per-logger configuration snapshots.
   * @return {number} The current configuration revision token.
   */
  static getConfigVersion(): number {
    return this._configRevision + getEnvironmentRevision();
  }

  /**
   * @description Returns the live internal global logging environment reference.
   * @summary Exposes the underlying {@link LoggedEnvironment} instance used by the logging engine for internal hot paths such as root-context resolution. This is the live object, not a snapshot: callers must treat it as read-only and must not mutate it, because direct mutations bypass {@link Logging.setConfig} revision tracking and may leave cached snapshots inconsistent. Use {@link Logging.getConfig} for the frozen public snapshot.
   * @return {AccumulatedEnvironment<any>} The live internal configuration reference.
   */
  static getConfigRef(): typeof LoggedEnvironment {
    return this._config;
  }

  /**
   * @description Builds or reuses the frozen global configuration snapshot for the current revision token.
   * @summary Iterates only the fixed {@link LOGGING_CONFIG_KEYS} allowlist (the {@link DefaultLoggingConfig} keys plus `app`, `correlationId`, `transports`, and `pinoOptions`) and resolves each key through {@link Environment.resolve} into a plain value without traversing environment proxies; unrelated accumulated environment entries are excluded. The nested `theme` and `redaction` values are passed through {@link clonePlainConfigValue} so the snapshot holds detached plain objects, then the resulting object is frozen. The snapshot is cached and reused while {@link Logging.getConfigVersion} is unchanged, and rebuilt when logging configuration or environment mutations advance the revision.
   * @return {LoggingConfigSnapshot} The frozen configuration snapshot for the current revision.
   */
  private static resolveConfigSnapshot(): LoggingConfigSnapshot {
    const version = this.getConfigVersion();
    if (
      this._configSnapshot &&
      this._configSnapshotVersion === version
    ) {
      return this._configSnapshot;
    }
    const config = this.getConfigRef();
    const snapshot: Record<string, unknown> = {};
    LOGGING_CONFIG_KEYS.forEach((key) => {
      const resolved = Environment.resolve(key, config);
      snapshot[key] =
        key === "theme" || key === "redaction"
          ? clonePlainConfigValue(resolved)
          : resolved;
    });
    this._configSnapshot = Object.freeze(
      snapshot
    ) as unknown as LoggingConfigSnapshot;
    this._configSnapshotVersion = version;
    return this._configSnapshot;
  }

  /**
   * @description Gets a frozen snapshot of the current global logging configuration.
   * @summary Returns a cached, frozen `LoggingConfigSnapshot` (a read-only `LoggingConfig` plus the optional `app` identifier) rather than the live {@link LoggedEnvironment} reference. Only the logging allowlist ({@link LOGGING_CONFIG_KEYS}) is included, with values resolved to plain data and nested `theme`/`redaction` objects cloned away from environment proxies. The snapshot is reused while {@link Logging.getConfigVersion} is unchanged and rebuilt after {@link Logging.setConfig} or environment mutations advance the config/environment revision. Callers must not mutate the returned object; use {@link Logging.getConfigRef} only for internal read-only hot paths.
   * @return {LoggingConfigSnapshot} A frozen snapshot of the current global configuration.
   */
  static getConfig(): LoggingConfigSnapshot {
    return this.resolveConfigSnapshot();
  }

  /**
   * @description Retrieves or creates the global logger instance.
   * @summary Returns the existing global logger or creates a new one if it doesn't exist.
   * @return {Logger} The global Logger instance.
   */
  static get(): Logger {
    return this.ensureRoot();
  }

  /**
   * @description Logs a verbose message.
   * @summary Delegates the verbose logging to the global logger instance.
   * @param {StringLike} msg - The message to be logged.
   * @param {number|object} [verbosity] - The verbosity level or metadata object.
   * @param {object} [meta] - Optional metadata applied when a verbosity level is provided.
   * @return {void}
   */
  static verbose(
    msg: StringLike,
    verbosityOrMeta: number | LogMeta = 0,
    meta?: LogMeta
  ): void {
    return this.get().verbose(msg, verbosityOrMeta, meta);
  }

  /**
   * @description Logs an info message.
   * @summary Delegates the info logging to the global logger instance.
   * @param {StringLike} msg - The message to be logged.
   * @param {object} [meta] - Optional metadata to include with the entry.
   * @return {void}
   */
  static info(msg: StringLike, meta?: LogMeta): void {
    return this.get().info(msg, meta);
  }

  /**
   * @description Logs a trace message.
   * @summary Delegates the trace logging to the global logger instance.
   * @param {StringLike} msg - The message to be logged.
   * @param {object} [meta] - Optional metadata to include with the entry.
   * @return {void}
   */
  static trace(msg: StringLike, meta?: LogMeta): void {
    return this.get().trace(msg, meta);
  }

  /**
   * @description Logs a debug message.
   * @summary Delegates the debug logging to the global logger instance.
   * @param {StringLike} msg - The message to be logged.
   * @param {object} [meta] - Optional metadata to include with the entry.
   * @return {void}
   */
  static debug(msg: StringLike, meta?: LogMeta): void {
    return this.get().debug(msg, meta);
  }

  /**
   * @description Logs a benchmark message.
   * @summary Delegates the benchmark logging to the global logger instance.
   * @param {StringLike} msg - The message to be logged.
   * @param {object} [meta] - Optional metadata to include with the entry.
   * @return {void}
   */
  static benchmark(msg: StringLike, meta?: LogMeta): void {
    return this.get().benchmark(msg, meta);
  }

  /**
   * @description Logs an action.
   * @summary Delegates the action logging to the global logger instance.
   * @param {string} action - The action name/identifier.
   * @param {number} [code] - An optional numeric classification code for the action.
   * @param {LogMeta} [meta] - Optional structured metadata, always rendered regardless of the `meta` display setting.
   * @return {void}
   */
  static action(action: string, meta?: LogMeta): void;
  static action(action: string, code: number, meta?: LogMeta): void;
  static action(
    action: string,
    codeOrMeta?: number | LogMeta,
    meta?: LogMeta
  ): void {
    return (this.get().action as any)(action, codeOrMeta, meta);
  }

  /**
   * @description Logs a fatal message.
   * @summary Delegates the fatal logging to the global logger instance.
   * @param {StringLike | Error} msg - The message to be logged.
   * @param {Error|object} [e] - Optional error or metadata to include in the log.
   * @param {object} [meta] - Optional metadata to include with the entry when an error is supplied.
   * @return {void}
   */
  static fatal(
    msg: StringLike | Error,
    e?: Error | LogMeta,
    meta?: LogMeta
  ): void {
    return this.get().fatal(msg, e, meta);
  }

  /**
   * @description Logs a critical message.
   * @summary Delegates the critical logging to the global logger instance.
   * @param {StringLike | Error} msg - The message to be logged.
   * @param {Error|object} [e] - Optional error or metadata to include in the log.
   * @param {object} [meta] - Optional metadata to include with the entry when an error is supplied.
   * @return {void}
   */
  static critical(
    msg: StringLike | Error,
    e?: Error | LogMeta,
    meta?: LogMeta
  ): void {
    return this.get().critical(msg, e, meta);
  }

  /**
   * @description Logs a silly message.
   * @summary Delegates the silly logging to the global logger instance.
   * @param {StringLike} msg - The message to be logged.
   * @param {number|object} [verbosity] - The verbosity level or metadata object.
   * @param {object} [meta] - Optional metadata applied when a verbosity level is provided.
   * @return {void}
   */
  static silly(
    msg: StringLike,
    verbosityOrMeta: number | LogMeta = 0,
    meta?: LogMeta
  ): void {
    return this.get().silly(msg, verbosityOrMeta, meta);
  }

  /**
   * @description Logs a warning message.
   * @summary Delegates the warning logging to the global logger instance.
   * @param {StringLike} msg - The message to be logged.
   * @param {object} [meta] - Optional metadata to include with the entry.
   * @return {void}
   */
  static warn(msg: StringLike, meta?: LogMeta): void {
    return this.get().warn(msg, meta);
  }

  /**
   * @description Logs an error message.
   * @summary Delegates the error logging to the global logger instance.
   * @param {StringLike | Error} msg - The message to be logged.
   * @param {Error|object} [e] - Optional error or metadata to include in the log.
   * @param {object} [meta] - Optional metadata to include with the entry when an error is supplied.
   * @return {void}
   */
  static error(
    msg: StringLike | Error,
    e?: Error | LogMeta,
    meta?: LogMeta
  ): void {
    return this.get().error(msg, e, meta);
  }

  /**
   * @description Creates a logger for a specific object or context.
   * @summary Creates a new logger instance for the given object or context using the factory function.
   * @param {LoggingContext} object - The object, class, or context to create a logger for.
   * @param {Partial<LoggingConfig>} [config] - Optional configuration to override global settings.
   * @param {...any} args - Additional arguments to pass to the logger factory.
   * @return {Logger} A new logger instance for the specified object or context.
   */
  static for(
    object: LoggingContext,
    config?: Partial<LoggingConfig>,
    ...args: any[]
  ): Logger {
    const root = this.global ? this.global : this.ensureRoot(args);
    const callArgs = config !== undefined ? [object, config] : [object];
    return (root.for as any)(...callArgs);
  }

  /**
   * @description Creates a logger for a specific reason or correlation context.
   * @summary Utility to quickly create a logger labeled with a free-form reason and optional identifier so that ad-hoc operations can be traced without tying the logger to a class or method name. The logger is derived from the global root logger via `for(reason)` and, when supplied, a chained `for(id)` call; it inherits the root logger's configuration and reads the current configuration snapshot at record-build time rather than overlaying the live global configuration, and never mutates the root logger.
   * @param {string} reason - A textual reason or context label for this logger instance.
   * @param {string} [id] - Optional identifier to help correlate related log entries.
   * @return {Logger} A new child logger labeled with the provided reason and id; the global root logger is unchanged.
   */
  static because(reason: string, id?: string): Logger {
    const root = this.ensureRoot();
    let logger = root.for(reason);
    if (id) logger = logger.for(id);
    return logger;
  }

  private static baseContext(): string[] {
    const app = this.getConfigRef().app;
    return typeof app === "string" && app.length ? [app] : [];
  }

  private static attachRootContext(logger: Logger): Logger {
    const base =
      (logger as any).root && Array.isArray((logger as any).root)
        ? [...(logger as any).root]
        : this.baseContext();
    if (
      !(logger as any).context ||
      (Array.isArray((logger as any).context) &&
        (logger as any).context.length === 0)
    ) {
      (logger as any).context = [...base];
    }
    (logger as any)[ROOT_CONTEXT_SYMBOL] = [...base];
    return logger;
  }

  private static ensureRoot(extras: any[] = []): Logger {
    if (!this.global) {
      const instance = this._factory(undefined, undefined, ...extras);
      this.global = this.attachRootContext(instance);
    }
    return this.global;
  }

  /**
   * @description Applies theme styling to text.
   * @summary Applies styling (colors, formatting) to text based on the theme configuration. Styling is gated by the `style` flag read from the frozen global configuration snapshot returned by {@link Logging.getConfig}, so it follows the current cached snapshot rather than a live configuration reference.
   * @param {string} text - The text to style.
   * @param type - The type of element to style (e.g., "class", "message", "logLevel").
   * @param {LogLevel} loggerLevel - The log level to use for styling.
   * @param {Theme} [template=DefaultTheme] - The theme to use for styling.
   * @return {string} The styled text.
   * @mermaid
   * sequenceDiagram
   *   participant Caller
   *   participant Theme as Logging.theme
   *   participant Apply as apply function
   *   participant Style as styled-string-builder
   *
   *   Caller->>Theme: theme(text, type, loggerLevel)
   *   Theme->>Theme: Check if styling is enabled
   *   alt styling disabled
   *     Theme-->>Caller: return original text
   *   else styling enabled
   *     Theme->>Theme: Get theme for type
   *     alt theme not found
   *       Theme-->>Caller: return original text
   *     else theme found
   *       Theme->>Theme: Determine actual theme based on log level
   *       Theme->>Apply: Apply each style property
   *       Apply->>Style: Apply colors and formatting
   *       Style-->>Apply: Return styled text
   *       Apply-->>Theme: Return styled text
   *       Theme-->>Caller: Return final styled text
   *     end
   *   end
   */
  static theme(
    text: string,
    type: keyof Theme | keyof LogLevel,
    loggerLevel: LogLevel | undefined,
    template: Theme = DefaultTheme
  ) {
    if (!this.getConfig().style) return text;
    function apply(
      txt: string,
      option: keyof ThemeOption,
      value: number | [number] | [number, number, number] | number[] | string[]
    ): string {
      try {
        const t: string | StyledString = txt;
        let c = style(t);

        function applyColor(
          val: number | [number] | [number, number, number],
          isBg = false
        ): StyledString {
          let f:
            | typeof c.background
            | typeof c.foreground
            | typeof c.rgb
            | typeof c.color256 = isBg ? c.background : c.foreground;
          if (!Array.isArray(val)) {
            return (f as typeof c.background | typeof c.foreground).call(
              c,
              val
            );
          }
          switch (val.length) {
            case 1:
              f = isBg ? c.bgColor256 : c.color256;
              return (f as typeof c.bgColor256 | typeof c.color256).call(
                c,
                val[0]
              );
            case 3:
              f = isBg ? c.bgRgb : c.rgb;
              return (f as typeof c.bgRgb | typeof c.rgb).call(
                c,
                val[0],
                val[1],
                val[2]
              );
            default:
              console.error(`Not a valid color option: ${option}`);
              return style(t as string);
          }
        }

        function applyStyle(v: number | string): void {
          if (typeof v === "number") {
            c = c.style(v);
          } else {
            c = c[v as keyof ColorizeOptions] as StyledString;
          }
        }

        switch (option) {
          case "bg":
          case "fg":
            return applyColor(value as number).text;
          case "style":
            if (Array.isArray(value)) {
              value.forEach(applyStyle);
            } else {
              applyStyle(value as number | string);
            }
            return c.text;
          default:
            console.error(`Not a valid theme option: ${option}`);
            return t;
        }
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
      } catch (e: unknown) {
        console.error(`Error applying style: ${option} with value ${value}`);
        return txt;
      }
    }

    const individualTheme = template[type as keyof Theme];
    if (!individualTheme || !Object.keys(individualTheme).length) {
      return text;
    }

    let actualTheme: ThemeOption = individualTheme as ThemeOption;

    const logLevels = Object.assign({}, LogLevel);
    if (Object.keys(individualTheme)[0] in logLevels)
      actualTheme = loggerLevel
        ? (individualTheme as ThemeOptionByLogLevel)[loggerLevel] || {}
        : {};

    return Object.keys(actualTheme).reduce((acc: string, key: string) => {
      const val = (actualTheme as ThemeOption)[key as keyof ThemeOption];
      if (val)
        return apply(
          acc,
          key as keyof ThemeOption,
          val as
            | number
            | [number]
            | [number, number, number]
            | number[]
            | string[]
        );
      return acc;
    }, text);
  }

  /**
   * @description Registers a custom log parameter descriptor.
   * @summary Delegates to the shared log parameter registry used by
   * placeholder interpolation and pattern rendering.
   * @param {LogParameterDescriptor} descriptor - Descriptor to register.
   * @returns {unknown} The result of the registry's `register` call.
   */
  static register(descriptor: LogParameterDescriptor) {
    return logParameterRegistry.register(descriptor);
  }
  /**
   * @description Removes a previously registered log parameter descriptor.
   * @summary Delegates to the shared log parameter registry.
   * @param {string} key - Descriptor key to remove.
   * @returns {unknown} The result of the registry's `unregister` call.
   */
  static unregister(key: string) {
    return logParameterRegistry.unregister(key);
  }
}
