import { LoggingConfig, Theme } from "./types";

/**
 * @description The global key that is used to store environment variables in browser contexts.
 * @summary This enables the logging environment helpers to locate serialized environment configuration on `globalThis`.
 * @const {string} BrowserEnvKey
 * @memberOf module:Logging
 */
export const BrowserEnvKey = "ENV";

/**
 * @description The delimiter that is used for composing nested environment variable names.
 * @summary This joins parent and child keys when mapping object paths to ENV strings.
 * @const {string} ENV_PATH_DELIMITER
 * @memberOf module:Logging
 */
export const ENV_PATH_DELIMITER = "__";

/**
 * @description The default prefix and suffix that are used for template placeholders.
 * @summary This provides wrapper strings that are applied when interpolating messages with {@link patchPlaceholders}.
 * @const {string[]} DefaultPlaceholderWrappers
 * @memberOf module:Logging
 */
export const DefaultPlaceholderWrappers = ["${", "}"];

/**
 * @description An enum for log levels.
 * @summary Defines the different levels of logging for the application.
 * @enum {string}
 * @readonly
 * @memberOf module:Logging
 */
export enum LogLevel {
  /** @description Benchmark events that capture performance metrics. */
  benchmark = "benchmark",
  /** @description Fatal events that indicate the process cannot continue. */
  fatal = "fatal",
  /** @description Critical events that require immediate attention. */
  critical = "critical",
  /** @description Error events that indicate failures requiring attention. */
  error = "error",
  /** @description Warning events that may indicate issues. */
  warn = "warn",
  /** @description Informational events describing normal operation. */
  info = "info",
  /** @description Verbose diagnostic information for detailed tracing. */
  verbose = "verbose",
  /** @description Debug or trace details aimed at developers. */
  debug = "debug",
  /** @description trace details aimed at developers */
  trace = "trace",
  /** @description Extremely chatty or playful log entries. */
  silly = "silly",
}

/**
 * @description The numeric values that are associated with log levels.
 * @summary This provides a numeric representation of log levels for comparison and filtering.
 * @typedef {object} NumericLogLevelsShape
 * @property {number} benchmark - The numeric value for the benchmark level (0).
 * @property {number} fatal - The numeric value for the fatal level (1).
 * @property {number} critical - The numeric value for the critical level (2).
 * @property {number} error - The numeric value for the error level (3).
 * @property {number} warn - The numeric value for the warn level (6).
 * @property {number} info - The numeric value for the info level (9).
 * @property {number} verbose - The numeric value for the verbose level (12).
 * @property {number} debug - The numeric value for the debug level (15).
 * @property {number} trace - The numeric value for the trace level (18).
 * @property {number} silly - The numeric value for the silly level (21).
 * @memberOf module:Logging
 */

/**
 * @description The numeric values that are associated with log levels.
 * @summary This provides a numeric representation of log levels for comparison and filtering.
 * @const {NumericLogLevelsShape} NumericLogLevels
 * @memberOf module:Logging
 */
export const NumericLogLevels = {
  benchmark: 0,
  fatal: 1,
  critical: 2,
  error: 3,
  warn: 6,
  info: 9,
  verbose: 12,
  debug: 15,
  trace: 18,
  silly: 21,
};

/**
 * @description An enum for logging output modes.
 * @summary Defines the different output formats for log messages.
 * @enum {string}
 * @readonly
 * @memberOf module:Logging
 */
export enum LoggingMode {
  /** Raw text format for human readability */
  RAW = "raw",
  /** JSON format for machine parsing */
  JSON = "json",
}

/**
 * @description The default theme for styling log output.
 * @summary Defines the default color and style settings for various components of log messages.
 * @const {Theme} DefaultTheme
 * @memberOf module:Logging
 */
export const DefaultTheme: Theme = {
  app: {},
  separator: {},
  class: {
    fg: 34,
  },
  id: {
    fg: 36,
  },
  stack: {},
  timestamp: {},
  message: {
    error: {
      fg: 31,
    },
  },
  method: {},
  action: {
    fg: [18],
    style: [1, 3],
  },
  logLevel: {
    benchmark: {
      fg: 32,
      style: ["bold"],
    },
    fatal: {
      fg: 31,
      style: ["bold"],
    },
    critical: {
      fg: 31,
      style: ["bold"],
    },
    error: {
      fg: 31,
      style: ["bold"],
    },
    info: {
      fg: 34,
      style: ["bold"],
    },
    verbose: {
      fg: 34,
      style: ["bold"],
    },
    debug: {
      fg: 33,
      style: ["bold"],
    },
    trace: {
      fg: 33,
      style: ["bold"],
    },
    silly: {
      fg: 33,
      style: ["bold"],
    },
  },
};

/**
 * @description The default text substituted for redacted values.
 * @summary Used as the `replacement` when {@link LogRedactionConfig.replacement} is not set and by {@link DefaultRedactionConfig}. Both sensitive metadata keys and pattern matches in message or string metadata values are replaced with this exact text.
 * @const {string} DefaultRedactionReplacement
 * @memberOf module:Logging
 */
export const DefaultRedactionReplacement = "[REDACTED]";

/**
 * @description The default structured metadata keys redacted by {@link RedactingFilter}.
 * @summary Field names whose values are replaced wholesale when present in metadata. Matching normalizes both configured keys and candidate field names by lowercasing and stripping non-alphanumeric characters, so `accessToken`, `access_token` and `ACCESS-TOKEN` all match the same normalized key. A field is redacted when its normalized name equals a configured key or, for configured keys with a normalized length of at least four characters, when its normalized name starts with or ends with that key — covering variants such as `clientSecret`, `PASSWORD_HASH`, `userPassword`, `credentials` and `x-api-key` while preserving unrelated fields such as `X_Custom` and `userId`. Defaults include password, passwd, pass, passphrase, passwordHash, secret, secretKey, clientSecret, token, jwt, pwd, session, sessionId, accessToken, refreshToken, idToken, authToken, sessionToken, apiKey, x-api-key, privateKey, authorization, proxy-authorization, cookie, set-cookie, credential and credentials, maintaining exact parity with the Sentry integration's default sensitive-key list. Override via {@link LogRedactionConfig.keys}.
 * @const {string[]} DefaultRedactionKeys
 * @memberOf module:Logging
 */
export const DefaultRedactionKeys = [
  "password",
  "passwd",
  "pass",
  "passphrase",
  "passwordHash",
  "secret",
  "secretKey",
  "clientSecret",
  "token",
  "jwt",
  "pwd",
  "session",
  "sessionId",
  "accessToken",
  "refreshToken",
  "idToken",
  "authToken",
  "sessionToken",
  "apiKey",
  "x-api-key",
  "privateKey",
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "credential",
  "credentials",
];

/**
 * @description The default string patterns redacted by {@link RedactingFilter}.
 * @summary Regular-expression source strings compiled with the `gi` flags and applied to log messages and nested string metadata values, maintaining exact parity with the Sentry integration's default sensitive patterns. They mask scheme-prefixed credentials (`Bearer`, `Basic`, `Token`), JWT-shaped tokens (`eyJ...` with three dot-separated base64url segments), header-style `authorization`/`proxy-authorization`/`cookie`/`set-cookie` assignments, and key/value assignments for common secret names (`password`, `passwd`, `pwd`, `pass`, `password_hash`, `passphrase`, `client_secret`, `secret`, `jwt`, `session`, `session_id`, `access_token`, `refreshToken`, `idToken`, `api_key`, `apikey`, etc.). Each assignment pattern accepts an optionally quoted key, quoted JSON-style string values, and a non-alphanumeric boundary before the key so quoted JSON keys/values (`"password":"secret"`) and prefixed env/header names (`DB_PASSWORD=...`, `my_access_token=...`) are matched. Override via {@link LogRedactionConfig.patterns}.
 * @const {string[]} DefaultRedactionPatterns
 * @memberOf module:Logging
 */
export const DefaultRedactionPatterns = [
  "\\b(?:Bearer|Basic|Token)\\s+[^\\s,;\"'}]+",
  "\\beyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\b",
  "(?<![A-Za-z0-9])[\"']?(?:proxy[_-]?authorization|authorization|cookie|set[_-]?cookie)[\"']?\\s*[:=]\\s*(?:\"(?:[^\"\\\\]|\\\\.)*\"|'(?:[^'\\\\]|\\\\.)*'|[^\\n}]+)",
  "(?<![A-Za-z0-9])[\"']?(?:password[_-]?hash|passphrase|password|passwd|pwd|pass|client[_-]?secret|secret[_-]?key|private[_-]?key|credential|credentials|secret|jwt|session[_-]?id|session|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|session[_-]?token|token|api[_-]?key|apikey)[\"']?\\s*[:=]\\s*(?:\"(?:[^\"\\\\]|\\\\.)*\"|'(?:[^'\\\\]|\\\\.)*'|[^\\s&,;}\\]]+)",
];

/**
 * @description The default built-in redaction configuration.
 * @summary Enables redaction and uses {@link DefaultRedactionReplacement} as the replacement text. Because it omits `keys` and `patterns`, {@link RedactingFilter} falls back to {@link DefaultRedactionKeys} and {@link DefaultRedactionPatterns}. Spread or override these fields through {@link LoggingConfig.redaction}; setting `enabled: false` disables the default redaction filter.
 * @const {LogRedactionConfig} DefaultRedactionConfig
 * @memberOf module:Logging
 */
export const DefaultRedactionConfig = {
  enabled: true,
  replacement: DefaultRedactionReplacement,
};

/**
 * @description The default configuration for logging.
 * @summary Defines the default settings for the logging system, including verbosity, log level, styling, timestamp format, and redaction. `filters` is left `undefined` so {@link MiniLogger} installs the default {@link RedactingFilter} unless `redaction.enabled` is `false` or an explicit filter list is configured, and `redaction` starts from a copy of {@link DefaultRedactionConfig}.
 * @const {LoggingConfig} DefaultLoggingConfig
 * @memberOf module:Logging
 */
export const DefaultLoggingConfig: LoggingConfig = {
  env: "development",
  verbose: 0,
  level: LogLevel.info,
  logLevel: true,
  style: false,
  filters: undefined,
  contextSeparator: ".",
  separator: "-",
  timestamp: true,
  timestampFormat: "HH:mm:ss.SSS",
  context: true,
  meta: true,
  format: LoggingMode.RAW,
  pattern:
    "{level} [{timestamp}] {app} {context} {separator} {message} {stack}",
  theme: DefaultTheme,
  redaction: { ...DefaultRedactionConfig },
};
