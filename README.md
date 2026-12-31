<!-- AUTO-GENERATED: logging/workdocs/1-Header.md -->
![Banner](./workdocs/assets/decaf-logo.svg)

# Logging Library (decaf-ts/logging)

Decaf’s logging toolkit keeps one fast MiniLogger at the core while exposing adapters, filters, and utilities that fit both browser and Node.js runtimes:
- Configure once through `Logging.setConfig` or the `Environment` accumulator and let impersonated child loggers inherit overrides without allocations.
- Apply filter chains, transports, and adapter-specific features (Pino, Winston, custom factories) through the shared `LoggingConfig` contract.
- Instrument classes using decorators, `LoggedClass`, and `Logging.because` while StopWatch, text/time utilities, and environment helpers round out the diagnostics surface.

### Core Concepts

*   **`Logging`**: A static class for managing global logging configuration and creating logger instances.
*   **`MiniLogger`**: A lightweight, default logger implementation.
*   **`LoggedClass`**: An abstract base class that provides a pre-configured logger instance to its subclasses.
*   **`LoggedEnvironment`**: A class for managing environment-specific logging configurations.
*   **Decorators**: A set of decorators (`@log`, `@benchmark`, etc.) for easily adding logging and benchmarking to your methods.
*   **Filters and Transports**: A system for filtering sensitive information and transporting logs to different destinations.
*   **Pino and Winston Integration**: Built-in support for two popular logging libraries, Pino and Winston.

![Licence](https://img.shields.io/github/license/decaf-ts/logging.svg?style=plastic)
![GitHub language count](https://img.shields.io/github/languages/count/decaf-ts/logging?style=plastic)
![GitHub top language](https://img.shields.io/github/languages/top/decaf-ts/logging?style=plastic)

[![Build & Test](https://github.com/decaf-ts/logging/actions/workflows/jest-coverage.yaml/badge.svg?event=pull_request)](https://github.com/decaf-ts/logging/actions/workflows/jest-coverage.yaml)
[![CodeQL](https://github.com/decaf-ts/logging/actions/workflows/codeql-analysis.yml/badge.svg)](https://github.com/decaf-ts/logging/actions/workflows/codeql-analysis.yml)[![Snyk Analysis](https://github.com/decaf-ts/logging/actions/workflows/snyk-analysis.yaml/badge.svg)](https://github.com/decaf-ts/logging/actions/workflows/snyk-analysis.yaml)
[![Release](https://github.com/decaf-ts/logging/actions/workflows/release-on-merge-pr.yml/badge.svg?event=pull_request)](https://github.com/decaf-ts/logging/actions/workflows/release-on-merge-pr.yml)

![Open Issues](https://img.shields.io/github/issues/decaf-ts/logging.svg)
![Closed Issues](https://img.shields.io/github/issues-closed/decaf-ts/logging.svg)
![Pull Requests](https://img.shields.io/github/issues-pr-closed/decaf-ts/logging.svg)
![Maintained](https://img.shields.io/badge/Maintained%3F-yes-green.svg)

![Line Coverage](workdocs/reports/coverage/badge-lines.svg)
![Function Coverage](workdocs/reports/coverage/badge-functions.svg)
![Statement Coverage](workdocs/reports/coverage/badge-statements.svg)
![Branch Coverage](workdocs/reports/coverage/badge-branches.svg)


![Forks](https://img.shields.io/github/forks/decaf-ts/logging.svg)
![Stars](https://img.shields.io/github/stars/decaf-ts/logging.svg)
![Watchers](https://img.shields.io/github/watchers/decaf-ts/logging.svg)

![Node Version](https://img.shields.io/badge/dynamic/json.svg?url=https%3A%2F%2Fraw.githubusercontent.com%2Fdecaf-ts%2Flogging%2Fmaster%2Fpackage.json&label=Node&query=$.engines.node&colorB=blue)
![NPM Version](https://img.shields.io/badge/dynamic/json.svg?url=https%3A%2F%2Fraw.githubusercontent.com%2Fdecaf-ts%2Flogging%2Fmaster%2Fpackage.json&label=NPM&query=$.engines.npm&colorB=purple)

Documentation available [here](https://decaf-ts.github.io/logging/)

Minimal size: 113.1 KB kb gzipped


# Logging Library — Detailed Description

The logging package is a lightweight, extensible logging solution for TypeScript projects. It centers on two main constructs:
- MiniLogger — a minimal, context-aware logger used by default.
- Logging — a static facade that manages global configuration, creates loggers for classes/functions/strings, and applies optional theming.

It also offers:
- A concise set of decorators (`@log`, `@debug`, `@info`, `@verbose`, `@silly`, `@trace`, `@benchmark`, `@final`) to instrument methods with consistent logging and optional benchmarking.
- Pluggable factories so that alternate implementations (e.g., PinoLogger, WinstonLogger) can be used without changing call sites.
- Optional Pino and Winston adapters, shipped as optional peer dependencies: install only the backend you actually use, and the core package keeps working when neither is present.
- Strong typing for configuration and theming primitives.

Core files and their roles
- src/types.ts: Type definitions and contracts
  - Logger: the runtime contract with methods silly, verbose, info, debug, error, for, setConfig.
  - LoggingConfig: runtime configuration for filtering, redaction (`redaction`), formatting, and styling, including the `pinoOptions` passthrough for native Pino driver options and `transports` for record-aware/string transports.
  - LogRecord: the normalized, internal structured form of a single log entry that every renderer and adapter emits from.
  - LogRecordTransport / LogStringTransport / LogTransport: transport contracts — record-aware `log(record)` transports and string-only `write(chunk)` transports, with optional `id`, `flush()` and `close()` hooks.
  - LoggingFilter: filter contract with `filter(config, message, context)` and optional `filterMeta(config, meta, context)` for structured metadata.
  - LogRedactionConfig: built-in redaction settings (`enabled`, `replacement`, `keys`, `patterns`).
  - LoggerFactory: factory signature returning a Logger for a given context and optional config.
  - Theme/ThemeOption/ThemeOptionByLogLevel: shape of color and style configuration, optionally varying by LogLevel.
  - Additional helpers: StringLike, LogMeta, AnyFunction, Class, LoggingContext.

- src/constants.ts: Defaults and enums
  - LogLevel: benchmark | fatal | critical | error | warn | info | verbose | debug | trace | silly (string values), plus NumericLogLevels for filtering (ordered from most to least severe).
  - LoggingMode: RAW | JSON. RAW keeps human-readable rendered lines; JSON produces native structured records through the built-in Pino and Winston adapters.
  - DefaultTheme: sensible default colors/styles per component and per log level.
  - DefaultLoggingConfig: default global configuration (info level, no styling, timestamp on, `filters: undefined`, redaction enabled, etc.).
  - DefaultRedactionReplacement / DefaultRedactionKeys / DefaultRedactionPatterns / DefaultRedactionConfig: defaults for the built-in `RedactingFilter` (`[REDACTED]`, normalized equality + prefix/suffix sensitive field names including `pass`/`pwd`/`jwt`/`session`/`sessionId`/`idToken`, JWT-shape and quoted/prefixed secret-assignment patterns with Sentry-default parity, and `{ enabled: true, replacement: "[REDACTED]" }`).

- src/filters/RedactingFilter.ts: Built-in redaction filter
  - RedactingFilter: implements both `filter` and `filterMeta` to redact configured/default patterns in messages and nested string metadata values and to replace sensitive metadata keys wholesale. Key matching normalizes names (lowercase, non-alphanumeric stripped) and matches by equality plus prefix/suffix variants for configured keys with a normalized length of at least four (for example `clientSecret`, `PASSWORD_HASH`, `userPassword`, `x-api-key`) while preserving fields such as `X_Custom` and `userId`. Honors `redaction.enabled`, `replacement`, `keys` and `patterns`; skips invalid patterns; handles unreadable/proxy fields fail-closed; never throws into the pipeline.
  - sanitizeMeta: defensive, iterative deep clone used before metadata filtering — strips unsafe `__proto__`/`toJSON` keys, defines properties safely as own properties, preserves shared references as shared clones, converts `BigInt` to strings, drops functions/symbols, normalizes opaque values (`Date`/`RegExp` to strings, `Error` to a safe plain object with `name`/`message`/optional `stack`/`code`, `ArrayBuffer`/buffer views/`Map`/`Set` to `[ArrayBuffer …]`/`[ArrayBufferView …]`/`[Map size=N]`/`[Set size=N]` placeholders), replaces cycles with `[Circular]`, depth beyond 1000 with `[MaxDepth]`, and fails closed for unreadable getters (per-field `[Unreadable]`) and proxy roots (`{ unreadable: "[Unreadable]" }`), without mutating the input.

- src/environment.ts: Environment accumulator and runtime resolution
  - Environment: accumulates configuration objects and resolves runtime environment variables (double-underscore path delimiter, e.g. `DATABASE__HOST`) over seed values. `Environment.accumulate(...)` extends the singleton, `Environment.resolve(key, environment?)` returns a plain, proxy-free value for a top-level key with runtime overrides applied recursively (unrelated keys resolve to `undefined`), and `LoggedEnvironment` is the singleton seeded with `DefaultLoggingConfig`.

- src/logging.ts: Implementations and static facade
  - MiniLogger: A small, dependency-light logger that:
    - Builds a single normalized `LogRecord` (level, context, message, meta, error, timestamp, action, config) and renders it once, so the console, Pino and Winston backends share the same fields instead of re-deriving them from a formatted string.
    - Applies the effective filter chain to both the message (including error message/stack text) and structured metadata; metadata is defensively cloned/normalized first (strip `__proto__`/`toJSON`, normalize non-JSON/opaque values, fail-closed on unreadable fields). When `filters` is omitted, installs the default `RedactingFilter` unless `redaction.enabled` is `false` (explicit `filters` arrays, including `[]`, replace the default chain).
    - Generates formatted log strings (timestamp, log level, context, correlation id, message, stack) according to config.
    - Supports child loggers via .for(method|config) with a Proxy to overlay per-child config and extend the context (class.method).
    - Emits to the console method matching the level (`console.log` for benchmark/info/verbose, `console.warn` for warn, `console.error` for error/critical/fatal, `console.debug` for debug/silly, `console.trace` for trace), and exposes a level-less `action(action, code?, meta?)` channel that always prints. Verbosity controls `.silly` and `.verbose` output (gated by `config.verbose`).
    - Supports custom rendered fields via `Logging.register(descriptor)` / `Logging.unregister(key)`; descriptors provide `key`, `render`, optional `shouldInclude` and `style`.
    - Dispatches each record to configured transports: `resolveTransportList` deduplicates by object identity and non-empty string `id`, record-aware transports receive `log(record)` (including the live `Error` instance) while string-only transports receive the rendered line, transport property probes (`log`/`write`/`flush`/`close`/`id`) are guarded against throwing getters, broken transports are isolated, and optional `flush()`/`close()` lifecycle hooks are supported.
  - Logging: The static entry point that:
    - Holds global configuration (`Logging.setConfig()`, frozen allowlisted `Logging.getConfig()` snapshot with plain resolved values, and the live read-only `Logging.getConfigRef()` reference).
    - Creates loggers for arbitrary contexts (Logging.for(object|class|function|string, config?)).
    - Provides convenience static logging methods (benchmark, fatal, critical, error, warn, info, verbose, debug, trace, silly, action) delegating to a global logger instance.
    - Supports theming (Logging.theme) by applying Theme options through styled-string-builder when style=true.
    - Allows replacing the logger factory (Logging.setFactory) to integrate with other backends (e.g., Pino, Winston).

- src/decorators.ts: Method decorators
  - `log(level=info, verbosity=0, entryMessage?, exitMessage?)`: wraps a method to emit entry/exit logs with optional formatters; supports Promise-returning methods.
  - `benchmark()`: wraps a method to emit `completed in <ms>` / `failed in <ms>` at the benchmark level.
  - `debug`, `info`, `verbose`, `silly`, `trace`: convenience wrappers around `log()`.
  - debug/info/silly/verbose: concise wrappers around log() for common patterns.

- src/LoggedClass.ts: Base convenience class
  - LoggedClass exposes a protected this.log getter returning a context-aware Logger built via Logging.for(this), simplifying logging inside class methods.

- src/pino/pino.ts: Optional Pino adapter
  - PinoLogger: extends MiniLogger and delegates emission to Pino, with redacted native error serialization, filtered native child bindings (bindings pass through the effective metadata filter chain before reaching Pino; `nextContext` is derived from the already-filtered `context`/`name` bindings so secret-bearing values are redacted in both the decaf context and raw native output; the `context` binding is stripped in JSON mode after `nextContext` derivation), options passthrough and flush/close support. Native serialized `err`/stack use a redacted copy (including `Error.name` and `errorName`) while record-aware transports still receive the live `Error` (with its original name) on `LogRecord.error`. Record-aware transports are dispatched alongside native Pino output and excluded from Pino destination streams; string-only transports are deduplicated and wired as destination streams (or combined through `multistream`, whose installed aggregating `flush(cb)` flushes every underlying destination, waits for all, and propagates the first error). `flush` supports callback- and Promise-style driver flush and propagates driver errors; `flush`/`close` run record-aware transport hooks alongside the Pino driver lifecycle, and both the driver `close` getter lookup and invocation are guarded so throwing getters or close calls are isolated. Native destination streams are wrapped by a guarded proxy: synchronous throws from a native destination `write` are caught and never escape into application code, a reentrancy guard suppresses recursive or duplicate writes, existing stream `'error'` listeners are notified safely, and the throwing destination stays subscribed so later writes are not blocked.
  - PinoFactory: a LoggerFactory you can install with Logging.setFactory(PinoFactory) to globally route logs through Pino; a pre-built Pino instance can be supplied as the factory's third argument.
  - `PinoLogger.log(message, context)` also accepts the NestJS `LoggerService` call shape, so Nest applications never lose the message (see also `@decaf-ts/integrations/nest/pino` for `NestLoggerAdapter`/`toNestLoggerService`).

- src/winston/winston.ts: Optional Winston adapter
  - WinstonLogger: extends MiniLogger but delegates emission to a configured Winston instance, with redacted native error/stack handling, filtered child bindings (passed through the effective metadata filter chain as `safeBindings` before `winston.child`; `nextContext` is derived from the filtered `context`/`name` bindings so secret-bearing values are redacted in both the decaf context and the forwarded native bindings), and flush/close support. Native serialized `err`/stack use a redacted copy (including `Error.name` and `errorName`) while record-aware transports still receive the live `Error` (with its original name) on `LogRecord.error`. Record-aware transports are excluded from the Winston transport list and dispatched alongside native emission; remaining non-record-aware transports are deduplicated and pre-validated, dropping malformed/proxy entries (throwing `log`/`write` getters, a defined non-callable `log`, and entries with no callable `log` or `write`) while retaining healthy `{ log() }` and `{ write }` stream-style transports (defaulting to a Console transport). Retained native transports are wrapped by a guard: synchronous throws from native `log`/`write` are caught and never escape into application code, callback completion settles at most once, reentrant writes are suppressed to prevent recursion or duplicate emission, existing `'error'` listeners are notified safely without recursive error emission, and the throwing transport stays subscribed so later writes are not blocked. `flush` supports callback- and Promise-style driver flush and propagates driver errors; `flush`/`close` run record-aware transport hooks alongside the Winston driver lifecycle, and driver `close` getter lookups and calls are guarded and isolated.
  - WinstonFactory: a LoggerFactory you can install with Logging.setFactory(WinstonFactory) to globally route logs through Winston; a pre-built Winston instance can be supplied as the factory's third argument.

- `@decaf-ts/integrations/nest/pino` (NestJS bridge): `NestLoggerAdapter` / `toNestLoggerService` wrap a decaf Logger as a Nest `LoggerService`, mapping `log/error/warn/debug/verbose/fatal` and resolving the trailing string as context.
  - `NestBootstraper.enableLogger()` in `@decaf-ts/for-nest` accepts a Nest `LoggerService`/`Logger` (a decaf logger must be wrapped first with `toNestLoggerService`).

Design principles
- Minimal by default: Console output with small surface area and no heavy dependencies (except styled-string-builder when style is enabled).
- Optional backends: Pino and Winston are optional, versioned peer dependencies; consumers install only what they use, and the core package does not require either.
- Config-driven: Behavior (level thresholds, verbosity, timestamps, separators, theming) is controlled via LoggingConfig.
- Context-first: Log context is explicit ("MyClass" or "MyClass.method"), aiding filtering and debugging.
- Extensible: Swap logger implementations via a factory; MiniLogger serves as a reference implementation.
- Safe theming: Logging.theme guards against invalid theme keys and values and logs errors instead of throwing.

Key behaviors
- Level filtering: NumericLogLevels are used to compare configured level with the message level and decide emission.
- Verbosity: .silly obeys LoggingConfig.verbose; only messages with <= configured verbosity are emitted.
- Theming and styling: When style=true, Logging.theme applies Theme rules per component (class, message, logLevel, id, stack, timestamp). Theme can vary per LogLevel via ThemeOptionByLogLevel.
- Correlation IDs: If correlationId is configured in a logger or child logger, it is included in output for easier traceability.
- Structured (JSON) mode: `format: LoggingMode.JSON` makes the built-in Pino and Winston adapters emit native structured records (message, level, context, meta, correlationId, err/stack, action/actionCode). The message is encoded exactly once as a string, not embedded JSON.
- Pino default output is valid JSON: the Pino adapter now lets Pino own the `time` field (a `"time":"<ISO-8601>"` fragment) and suppresses the decaf timestamp in the rendered line, so default Pino output parses as one JSON object with exactly one `time` key. Raw mode keeps the legacy rendered `msg`, with the decaf timestamp suppressed so Pino supplies `time`.
- Pino options passthrough: `pinoOptions` forwards native Pino options (`redact`, `serializers`, `formatters`, `hooks`, `base`, `mixin`, `transport`, ...). Adapter-owned keys (`level`, `name`, `customLevels`, `useOnlyCustomLevels`, `timestamp`) remain under library control.
- Redaction (updated SEC-LOG-2 behavior): `MiniLogger` installs a default `RedactingFilter` when `filters` is omitted and `redaction.enabled` is not `false`. Messages and structured `meta` are both filtered — sensitive metadata keys and matching string values/message text are replaced with `[REDACTED]` by default — and console raw/JSON, Pino, and Winston all consume the filtered record. The default key set covers password/passphrase variants (`password`, `passwd`, `pass`, `passphrase`, `pwd`), password hashes, secret keys/client secrets, tokens including `jwt`, `session`, `sessionId`, `idToken`, `accessToken`, `refreshToken`, `authToken`, `sessionToken`, API keys, private keys, authorization/proxy-authorization and cookie/set-cookie headers, and credential(s), maintaining parity with the Sentry default sensitive keys (SAA-6219); names are normalized and matched by equality plus prefix/suffix variants for keys of normalized length at least four, while non-sensitive fields such as `X_Custom` and `userId` are preserved. Default patterns mask `Bearer`/`Basic`/`Token` credentials, JWT-shaped (`eyJ...` three-segment) tokens, authorization/cookie headers, and secret assignments including quoted JSON keys/values (`"password":"secret"`) and prefixed env/header names (`DB_PASSWORD=...`, `my_access_token=...`) in messages and nested string meta values, maintaining parity with the Sentry default patterns (SAA-6219). Tune via `LoggingConfig.redaction` (`enabled`, `replacement`, `keys`, `patterns`); opt out via `redaction.enabled: false` or an explicit `filters` array (`[]` or custom filters replace the default chain). `pinoOptions.redact` remains a Pino-native layer for fields Pino itself serializes and does not rewrite the rendered `msg` string, but the decaf default filter redacts messages and metadata before emission.
- Winston redaction: the Winston adapter has no `pinoOptions`-style `redact`/`serializers` passthrough, but it consumes the same filtered record; the default `RedactingFilter` and any custom filters implementing `filterMeta` redact messages and structured `meta` before Winston emission. Child bindings are filtered through the same metadata chain (including the `context`/`name` values used to derive the decaf child context), and native error `err`/`stack` serialization (including `Error.name`/`errorName`) uses a redacted copy while record-aware transports receive the live `Error` with its original name. Backend-specific needs can still be configured on the Winston `format`/transport side.
- Caller metadata is sanitized in structured mode (SEC-LOG-4 / SEC-LOG-5 fixes): reserved envelope keys (`level`, `time`, `timestamp`, `pid`, `hostname`, `name`, `msg`, `message`, `err`, `stack`, `errorCode`, `errorName`, `action`, `actionCode`, `context`, `correlationId`) are dropped from caller `meta` and never re-homed, so decaf-generated values stay authoritative; `__proto__` and `toJSON` are also stripped and properties are defined safely as own properties. Metadata is defensively cloned and normalized before filtering: cycles become `[Circular]`, depth beyond 1000 `[MaxDepth]`, `BigInt` becomes a string, functions/symbols are dropped, opaque objects (`Date`, `RegExp`, `Error`, `Map`, `Set`, `ArrayBuffer`, buffer views) become safe redacted/placeholder representations, and unreadable getters/proxy roots fail closed (`[Unreadable]`/`{ unreadable }`). Circular or very deeply nested `meta` no longer throws in JSON mode (Winston bounds depth with `format.json({ maximumDepth: 1000 })`).
- Backend parity: in JSON mode Pino and Winston both emit a single top-level `context` key; Pino owns `time` (exactly one `time` when `timestamp: true`, none when false) while Winston honors `timestamp: false`, and raw Pino mode keeps the native child `context` binding. Pino and Winston child bindings are passed through the effective metadata filter chain before `nextContext` is derived, so secret-bearing `context`/`name` bindings are redacted in both the decaf context stack and raw/native output; both adapters serialize native errors from a redacted copy (filtering name, message, stack and extra own properties while the derived `errorName` is filtered) while preserving the live `Error` (with its original name) on `LogRecord.error` for record-aware transports.
- Transports: `LogRecordTransport` receives the filtered `LogRecord` through `log(record)` (including the live `Error` instance) and `LogStringTransport` keeps `{ write(chunk) }` compatibility; `resolveTransportList` deduplicates by object identity and non-empty string `id`; transport property probes (`log`/`write`/`flush`/`close`/`id`) are guarded against throwing getters; broken transports are isolated; `flush()`/`close()` invoke optional hooks with isolated transport failures (Pino/Winston flush supports callback-style driver flush and propagates driver errors; Pino's `multistream` uses an aggregating flush that flushes all destinations, waits for all, and propagates the first error; both adapters guard driver `close` getter lookups and calls); Pino and Winston dispatch record-aware transports alongside their native drivers and exclude them from their native transport lists. Native sinks are isolated too: a throwing native Pino destination `write` and a throwing Winston native transport `log`/`write` are caught so they never throw into the application, reentrancy guards prevent recursion/duplicate emission, existing `'error'` listeners are notified safely, and the throwing sink stays subscribed so later writes are not blocked; Winston validates remaining native entries by dropping malformed/proxy entries whose property probes throw or lack a callable handler.
- Nest interoperability: a decaf Logger can back a Nest application through `NestLoggerAdapter`/`toNestLoggerService` (from `@decaf-ts/integrations/nest/pino`), and an existing Nest LoggerService can be passed through unchanged.

Public API surface
- Classes: Environment, MiniLogger, Logging, LoggedClass, RedactingFilter; PinoLogger and WinstonLogger (optional adapters); NestLoggerAdapter (from `@decaf-ts/integrations/nest/pino`).
- Helper functions: sanitizeMeta, isLogRecordTransport, isLogStringTransport, resolveTransportList.
- Factories: PinoFactory, WinstonFactory.
- Decorators: log, debug, info, verbose, silly.
- Enums/Consts: LogLevel, LoggingMode, NumericLogLevels, DefaultTheme, DefaultLoggingConfig, DefaultRedactionReplacement, DefaultRedactionKeys, DefaultRedactionPatterns, DefaultRedactionConfig.
- Types: Logger, LogRecord, LoggingConfig, LoggingFilter, LogRecordTransport, LogStringTransport, LogTransport, LogRedactionConfig, LoggerFactory, Theme, ThemeOption, ThemeOptionByLogLevel, LoggingContext, LogMeta.

Intended usage
- Use Logging.setConfig() at application startup to set level/style/timestamps.
- Create class- or method-scoped loggers via Logging.for(MyClass) or logger.for('method').
- Adopt LoggedClass to remove boilerplate in classes.
- Add decorators to methods for automatic call/benchmark logs.
- For advanced deployments, swap to PinoFactory or WinstonFactory, installing only the backend peer dependency you use.


# How to Use

This guide provides examples of how to use the main features of the `@decaf-ts/logging` library.

## Initial Configuration

You can set the initial logging configuration using `Logging.setConfig()`.

```typescript
import { Logging, LogLevel } from '@decaf-ts/logging';

Logging.setConfig({
  level: LogLevel.debug,
  style: true,
  timestamp: true,
});
```

## Impersonation Mechanism

The logging framework uses a proxy-based impersonation mechanism to create child loggers. This provides a significant performance gain by avoiding the need to create new logger instances for each context.

```typescript
import { Logging } from '@decaf-ts/logging';

const rootLogger = Logging.get();
const childLogger = rootLogger.for('MyClass');

// childLogger is a proxy that inherits the configuration of rootLogger
childLogger.info('This is a message from the child logger');
```

## Filters

Filters allow you to process log messages and structured metadata before they are written. You can use them to filter out sensitive information.

```typescript
import { Logging, PatternFilter } from '@decaf-ts/logging';

// Filter out passwords (PatternFilter replaces the whole match)
const passwordFilter = new PatternFilter(/password:\s*\S+/gi, 'password: ********');
Logging.setConfig({
  filters: [passwordFilter],
});

const logger = Logging.get();
logger.info('User logged in with password: mysecretpassword');
// Output will be: User logged in with password: ********
```

### Default redaction (updated SEC-LOG-2 behavior)

`MiniLogger` installs a default `RedactingFilter` whenever `filters` is omitted (`undefined`) and `redaction.enabled` is not `false`. Message text **and** structured `meta` are filtered: sensitive metadata keys are replaced, nested string metadata values and messages are scrubbed against configured patterns, and the resulting filtered record is what console raw/JSON output, Pino and Winston emit. The default replacement is `[REDACTED]`.

Defaults are exported from the package:

- `DefaultRedactionReplacement` — `[REDACTED]`.
- `DefaultRedactionKeys` — `password`, `passwd`, `pass`, `passphrase`, `passwordHash`, `secret`, `secretKey`, `clientSecret`, `token`, `jwt`, `pwd`, `session`, `sessionId`, `accessToken`, `refreshToken`, `idToken`, `authToken`, `sessionToken`, `apiKey`, `x-api-key`, `privateKey`, `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `credential`, `credentials`. The list maintains exact parity with the Sentry integration's default sensitive keys (SAA-6219). Keys and field names are normalized (lowercased, non-alphanumeric removed) and matched on equality; configured keys with a normalized length of at least four also match field names that start with or end with them, so variants like `clientSecret`, `PASSWORD_HASH`, `userPassword` and `x-api-key` are redacted while `X_Custom` and `userId` are preserved.
- `DefaultRedactionPatterns` — regex source strings for `Bearer`/`Basic`/`Token` credentials, JWT-shaped tokens (`eyJ...` with three dot-separated base64url segments), `authorization`/`proxy-authorization`/`cookie`/`set-cookie` headers, and secret key/value assignments; they handle optionally quoted JSON keys/values (`"password":"secret"`) and prefixed env/header names (`DB_PASSWORD=...`, `my_access_token=...`), are applied to messages and nested string `meta` values, compiled with the `gi` flags, and invalid patterns are skipped. They maintain exact parity with the Sentry integration's default sensitive patterns (SAA-6219).
- `DefaultRedactionConfig` — `{ enabled: true, replacement: "[REDACTED]" }`.

Configure or opt out through `LoggingConfig.redaction` or `LoggingConfig.filters`:

```typescript
import { Logging, RedactingFilter } from '@decaf-ts/logging';

// Tune the built-in redaction
Logging.setConfig({
  redaction: {
    enabled: true,
    replacement: '***',
    keys: ['password', 'apiKey', 'sessionId'],
    patterns: ['Bearer\\s+[^\\s,;]+'],
  },
});

// Disable the default redaction filter
Logging.setConfig({ redaction: { enabled: false } });

// An explicit filters array replaces the default chain entirely. [] opts out;
// include RedactingFilter yourself if custom filters should still redact.
Logging.setConfig({ filters: [] });
Logging.setConfig({ filters: [new RedactingFilter()] });
```

Custom filters that implement only `filter()` continue to transform messages (and the rendered metadata text in raw output), while structured metadata is only rewritten by filters that implement `filterMeta()`. `RedactingFilter` implements both. Before metadata filters run, `sanitizeMeta` defensively clones and normalizes metadata without mutating caller input: unsafe `__proto__`/`toJSON` keys are stripped, properties are defined safely as own properties, cycles become `[Circular]`, nesting deeper than 1000 levels becomes `[MaxDepth]`, `BigInt` becomes a string, functions/symbols are dropped, and opaque objects become safe placeholder representations (`Date` → ISO/string, `RegExp` → its string form, `Error` → plain object with `name`/`message`/optional `stack`/`code`, `ArrayBuffer` → `[ArrayBuffer N]`, buffer views → `[ArrayBufferView N]`, `Map`/`Set` → `[Map size=N]`/`[Set size=N]`). Unreadable getters and proxy roots fail closed (`[Unreadable]`/`{ unreadable: "[Unreadable]" }` under `sanitizeMeta`, or the configured replacement under `RedactingFilter.filterMeta`) instead of throwing or leaking data.

## Transports

Transports deliver emitted logs to a destination. A transport can be record-aware or string-only:

```typescript
interface LogRecordTransport {
  readonly id?: string;
  log(record: LogRecord): void;
  flush?(): void | Promise<void>;
  close?(): void | Promise<void>;
}

interface LogStringTransport {
  readonly id?: string;
  write(chunk: string): void;
  flush?(): void | Promise<void>;
  close?(): void | Promise<void>;
}
```

- **Record-aware (`LogRecordTransport`)**: receives the normalized `LogRecord` (filtered message, filtered `meta`, error details including the live `Error` on `record.error`, context, configuration snapshot) through `log(record)`. It is detected by `isLogRecordTransport` when `log` is callable and declares at most one argument. Optional non-empty string `id`, `flush()` and `close()` hooks are supported.
- **String-only (`LogStringTransport`)**: legacy `{ write(chunk) }` sinks keep working. `isLogStringTransport` recognizes a non-record-aware object with a callable `write`. The core `MiniLogger` passes it the fully rendered line; the Pino adapter uses it as a destination stream.
- **Deduplication**: `resolveTransportList` drops nullish/invalid entries and keeps only the first occurrence of a repeated object reference or of a non-empty string `id`, preserving first-seen order.
- **Isolation**: a transport that throws from `log()`/`write()` or fails during `flush()`/`close()` is isolated so other transports and the native backend continue unaffected. Transport property probes (`log`/`write`/`flush`/`close`/`id`) are guarded against throwing getters, and re-entrant dispatch to the same transport object or id is guarded.
- **Native sink isolation (SAA-6219)**: a throwing native Pino destination `write` and a throwing Winston native transport `log`/`write` are caught and isolated — they never throw into the application, reentrancy guards prevent recursion or duplicate emission, existing `'error'` listeners are notified safely, and the throwing destination or transport stays subscribed so later writes are not blocked. Pino wraps each destination stream in a guarded proxy; Winston wraps each retained native transport with an equivalent guard.
- **Lifecycle**: `logger.flush()` invokes each transport's optional `flush()` hook and awaits Promise-like results; `logger.close()` starts each optional `close()` hook without blocking while handling settlement/rejections. Pino and Winston `flush`/`close` run record-aware transport hooks alongside their native driver's flush/close; their driver `flush` supports callback-style and Promise-style driver flushes and propagates driver errors, and both adapters guard driver `close` getter lookups and invocations so throwing getters or close calls are isolated. When Pino combines multiple string destinations with `multistream`, it installs an aggregating `flush(cb)` that flushes every underlying destination (callback or Promise style), waits for all of them, and propagates the first error.
- **Pino/Winston dispatch-alongside-native**: both adapters dispatch record-aware transports for every record via `dispatchTransports(record, record.filteredMessage, true)` and exclude those transports from their native list. Pino wires string-only transports as destination streams (combining multiple streams with `multistream`, with the aggregating flush above); Winston deduplicates and pre-validates non-record-aware transports before passing them to `winston.createLogger`, retaining healthy `{ log() }` and `{ write }` stream-style entries and dropping malformed/proxy entries whose property probes throw or lack a callable handler (throwing `log`/`write` getters, a defined non-callable `log`, and entries with no callable `log` or `write`), defaulting to a Console transport when none are configured. Retained native transports are wrapped by the native-sink guard above, so a throwing `log`/`write` stays subscribed and later writes are not blocked.

```typescript
import { Logging, LogRecord } from '@decaf-ts/logging';

const auditSink: LogRecord[] = [];
const auditTransport = {
  id: 'audit-sink',
  log(record: LogRecord) {
    // record.message is raw; record.filteredMessage and record.meta are filtered
    auditSink.push(record);
  },
  async flush() {
    // await buffered destination work here
  },
  close() {
    auditSink.length = 0;
  },
};

Logging.setConfig({
  transports: [auditTransport],
});
```

## Optional peer dependencies

`@decaf-ts/logging` keeps Pino and Winston out of its required dependency graph:

- `pino` is an **optional** peer dependency (`^10.1.0`).
- `winston` is an **optional** peer dependency (`^3.17.0`).

Install only the backend(s) you actually use, for example `npm install pino` or `npm install winston`. The core `MiniLogger` and `Logging` facade work without either package installed; importing `@decaf-ts/logging/pino` or `@decaf-ts/logging/winston` is what requires the corresponding peer. Because they are optional, npm does not force both into every consumer.

## Pino and Winston Integration

The library includes built-in support for Pino and Winston through `LoggerFactory` functions. The factories are named `PinoFactory` (exported from `@decaf-ts/logging/pino`) and `WinstonFactory` (exported from `@decaf-ts/logging/winston`).

### Pino

Install the optional peer and route the global logger through Pino:

```typescript
import { Logging } from '@decaf-ts/logging';
import { PinoFactory } from '@decaf-ts/logging/pino';

Logging.setFactory(PinoFactory);

const logger = Logging.get();
logger.info('This message will be logged by Pino');
```

To reuse an existing Pino instance, pass it as the factory's third argument (the factory signature is `(context?, config?, driver?)`):

```typescript
import { pino } from 'pino';
import { Logging } from '@decaf-ts/logging';
import { PinoFactory } from '@decaf-ts/logging/pino';

const pinoInstance = pino();
Logging.setFactory((context, config) => PinoFactory(context, config, pinoInstance));
```

### Winston

```typescript
import { Logging } from '@decaf-ts/logging';
import * as winston from 'winston';
import { WinstonFactory } from '@decaf-ts/logging/winston';

const winstonInstance = winston.createLogger({
  transports: [new winston.transports.Console()],
});
Logging.setFactory((context, config) => WinstonFactory(context, config, winstonInstance));

const logger = Logging.get();
logger.info('This message will be logged by Winston');
```

### Structured (JSON) logging

Set `format: LoggingMode.JSON` to make the built-in Pino and Winston adapters emit native structured records instead of a pre-rendered line:

```typescript
import { Logging, LoggingMode } from '@decaf-ts/logging';

Logging.setConfig({
  format: LoggingMode.JSON,
  meta: true,
});

const logger = Logging.get();
logger.info('User signed in', { userId: 'u1' });
```

Structured records carry the message, level, context, metadata, `correlationId`, error fields (`err`/`stack`, `errorCode`, `errorName`) and action fields (`action`, `actionCode`) as native fields. The message is encoded once as a string, so consumers receive `msg: "hello"`, never an embedded JSON string. Native error fields are serialized from a redacted copy (filtered `Error.name`, message, stack and extra own properties) and the derived `errorName` is passed through the filter chain too, while record-aware transports still receive the live `Error` with its original name on `record.error`. Child loggers write one top-level `context` key holding the fully joined context (for example `Ctx.method`); `child()` bindings on Pino and Winston are passed through the effective metadata filter chain before reaching the driver so auth headers/credentials in bindings are redacted, and the child `nextContext` is derived from those already-filtered `context`/`name` bindings so secret-bearing values are redacted in both the decaf context and raw/native output. When a Pino child logger is used in JSON mode its native `context` binding is stripped (after `nextContext` derivation) so the field is not duplicated.

Both adapters honor the decaf timestamp contract in JSON mode: the native timestamp is installed only when `timestamp: true` (exactly one ISO timestamp) and omitted when `timestamp: false`. This applies to Winston as well as Pino.

`pinoOptions` lets you pass native Pino options through the adapter. Decaf continues to own `level`, `name`, `customLevels`, `useOnlyCustomLevels` and `timestamp` so level mapping and the timestamp contract stay consistent:

```typescript
import { Logging, LoggingMode } from '@decaf-ts/logging';

Logging.setConfig({
  format: LoggingMode.JSON,
  meta: true,
  pinoOptions: {
    redact: ['password'],
    serializers: { userId: (value: string) => `user:${value}` },
    formatters: { level: (label: string) => ({ level: `lvl-${label}` }) },
  },
});
```

> **Redaction precedence (updated SEC-LOG-1 behavior):** `pinoOptions.redact` only redacts structured fields Pino itself serializes (for example `err.message`, `err.stack`, or top-level metadata keys) and does not rewrite the rendered `msg` string. The decaf filter pipeline runs before Pino emission, and by default the built-in `RedactingFilter` filters both the message and structured `meta` before the record reaches Pino (see the Filters section for defaults and `redaction` configuration). `child()` bindings are filtered through the same metadata chain before `nextContext` is derived, so secret-bearing `context`/`name` bindings are redacted in both the decaf context and raw native output, and native serialized error fields (including `Error.name`/`errorName`) use a redacted copy. Use `pinoOptions.redact` as an additional Pino-native layer for Pino-specific serialized paths, and tune `redaction` keys/patterns for application-wide coverage.

> **Security scope — Winston (updated):** the Winston adapter still has no `pinoOptions`-style `redact`/`serializers` passthrough, but it consumes the same filtered `LogRecord` as every other backend: by default `RedactingFilter` redacts both the message and structured `meta` before Winston emission, and custom filters implementing `filterMeta` participate as well. `child()` bindings are filtered through the same metadata chain before `nextContext` is derived, so secret-bearing `context`/`name` bindings are redacted in both the decaf context and forwarded native bindings, and native serialized `err`/`stack` plus `Error.name`/`errorName` use a redacted copy. Tune what is redacted through `LoggingConfig.redaction` (or a custom filter chain), configure Winston `format`/transport-side redaction for backend-specific needs, and remember that explicit `filters: []`/custom filter arrays replace the default redaction chain.

> **Caller metadata is sanitized in structured mode (SEC-LOG-4 / SEC-LOG-5 fixes):** in JSON mode caller-supplied `meta` can no longer spoof or overwrite the log envelope. The reserved keys `level`, `time`, `timestamp`, `pid`, `hostname`, `name`, `msg`, `message`, `err`, `stack`, `errorCode`, `errorName`, `action`, `actionCode`, `context` and `correlationId` are **dropped from caller `meta`** — the decaf-generated envelope values stay authoritative and the reserved keys are not re-homed elsewhere in the record. `__proto__` and `toJSON` are also stripped and properties are defined safely as own properties. Every non-reserved key is preserved (subject to the active filter chain, which by default redacts sensitive keys and values). Metadata is defensively cloned and normalized before filtering: cycles become `[Circular]`, depth beyond 1000 `[MaxDepth]`, `BigInt` becomes a string, functions/symbols are dropped, opaque objects (`Date`, `RegExp`, `Error`, `Map`, `Set`, `ArrayBuffer`, buffer views) become safe redacted/placeholder representations, and unreadable getters/proxy roots fail closed (`[Unreadable]`/`{ unreadable }`). Circular or very deeply nested `meta` also no longer throws in JSON mode: the adapters hand the object to the backend instead of `JSON.stringify`-ing it themselves, and Winston bounds serialization depth with `format.json({ maximumDepth: 1000 })`.

#### Pino timestamp behavior

Pino owns its timestamp. The adapter configures Pino with a `"time":"<ISO-8601>"` fragment and suppresses the decaf timestamp in the rendered message, so default Pino output is valid JSON with exactly one `time` key. In raw mode the legacy rendered `msg` is preserved (with the decaf timestamp suppressed), keeping existing log pipelines readable while the envelope stays parseable.

### Backend parity and transports

All three back ends implement the same `Logger` contract and emit from the same normalized `LogRecord`, so you can switch implementations without changing call sites:

- **Default (`MiniLogger`)** writes human-readable lines to the console (`console.log`/`debug`/`error`) and dispatches to configured record-aware and string-only transports; it adds no external runtime dependency beyond `styled-string-builder` when styling is enabled.
- **Pino (`PinoFactory`)** produces native structured output and native child bindings (binding values are filtered through the effective metadata filter chain before the child context is derived); wire destinations through Pino's `transport` option or the adapter's `transports` destination streams, and any record-aware `LogRecordTransport` in `transports` is additionally dispatched alongside Pino's native output (string-only transports are wired as destination streams and excluded from record dispatch; multiple streams are combined with `multistream` and an aggregating flush that flushes all destinations, waits for all, and propagates the first error). Destination streams are wrapped by a guarded proxy: a throwing native destination `write` is caught and never escapes into the application, reentrant writes are suppressed to prevent recursion/duplicate emission, existing stream `'error'` listeners are notified safely, and the destination stays subscribed for later writes.
- **Winston (`WinstonFactory`)** produces native structured output through Winston transports with filtered child bindings; record-aware `LogRecordTransport` entries are excluded from the Winston transport list and dispatched alongside native emission, while non-record-aware transports are deduplicated and pre-validated (malformed/proxy entries with throwing `log`/`write` getters, a defined non-callable `log`, or no callable `log`/`write` are dropped, while healthy `{ log() }` and `{ write }` stream-style transports are retained) before being passed to Winston (defaulting to a Console transport when none are configured). Retained native transports are wrapped by a guard so a throwing `log`/`write` never throws into the application, callback completion settles at most once, reentrant writes are suppressed, existing `'error'` listeners are notified safely, and the throwing transport stays subscribed with later writes unblocked.

Parity notes:

- In JSON mode all three emit one JSON object per entry with a single top-level `context` key and the message encoded once, never as embedded JSON.
- Pino owns `time`: with `timestamp: true` it supplies exactly one `time` field and the decaf timestamp is suppressed in the message; `timestamp: false` removes it. In raw mode Pino still keeps the native child `context` binding.
- Winston JSON honors the decaf timestamp contract: `timestamp: false` yields no timestamp and `timestamp: true` yields exactly one ISO timestamp. In raw mode Winston renders the decaf timestamp into the message when configured.
- Child bindings and errors: both adapters pass `child()` bindings through the effective metadata filter chain (auth headers/credentials redacted) and derive the child `nextContext` from those filtered `context`/`name` bindings, so secret-bearing context/name values are redacted in both the decaf context and raw/native output; both serialize native `err`/`stack` (including `Error.name`/`errorName`) through a redacted copy while preserving the live `Error` with its original name on `LogRecord.error` for record-aware transports. Pino/Winston `flush` supports callback-style driver flush and propagates driver errors (Pino's `multistream` flushes all destinations, waits for all, and propagates the first error); both adapters guard driver `close` getter lookups and calls so close errors are isolated. Native sinks are isolated too: a throwing native Pino destination `write` or Winston native transport `log`/`write` is caught, never throws into the application, suppresses recursion via a reentrancy guard, notifies existing `'error'` listeners safely, and stays subscribed so later writes are not blocked.
- Filters run before emission on every back end; by default `RedactingFilter` sanitizes both the message and structured `meta`, so console raw/JSON, Pino and Winston all consume the filtered record. Custom filters only affect structured metadata if they implement `filterMeta`. See the Filters and redaction notes above for defaults and opt-out behavior.

Use the native transport mechanism of the adapter you install (Pino `transport`/destination streams, or Winston transports) for backend-native destinations, and use record-aware `LogRecordTransport` instances when the same destination hook should receive the normalized filtered record on any backend (including Pino/Winston alongside their native driver).

### NestJS integration

`@decaf-ts/for-nest` accepts a Nest `LoggerService`/`Logger` through
`NestBootstraper.enableLogger()`; the decaf-to-Nest adapter lives in
`@decaf-ts/integrations/nest/pino`.

- `NestLoggerAdapter` / `toNestLoggerService` (from `@decaf-ts/integrations/nest/pino`) wrap a decaf `Logger` as a Nest `LoggerService`. They map `log`, `error`, `warn`, `debug`, `verbose` and `fatal`, resolve the trailing string as the logger context, and preserve an `Error` (or stack string) and object parameters.
- `PinoLogger.log(message, context)` accepts the Nest-style `(message, context)` call shape directly, so the message is not dropped when Pino is used behind a Nest `LoggerService`.
- `NestBootstraper.enableLogger()` accepts a Nest `LoggerService` or Nest `Logger`; adapt a decaf logger first with `toNestLoggerService(...)`.

```typescript
import { NestFactory } from '@nestjs/core';
import { Logging } from '@decaf-ts/logging';
import { NestBootstraper } from '@decaf-ts/for-nest';
import {
  NestLoggerAdapter,
  toNestLoggerService,
} from '@decaf-ts/integrations/nest/pino';
import { AppModule } from './app.module';

const app = await NestFactory.create(AppModule);

// Adapt a decaf logger to Nest's LoggerService, then install it.
NestBootstraper.initialize(app).enableLogger(toNestLoggerService(Logging.get()));

// Or pass an existing Nest LoggerService untouched.
NestBootstraper.enableLogger(myNestLoggerService);

// The adapter can also be constructed directly when a specific logger is needed.
const loggerService = new NestLoggerAdapter(Logging.for('MyService'));
```

## Action entries

`action(name, code?, meta?)` emits a level-less named event. Action entries
always print regardless of the configured level, and their metadata is rendered
regardless of the `meta` setting. In JSON mode they are emitted through the
backend's always-enabled channel with `action` / `actionCode` fields.

```typescript
import { Logging } from '@decaf-ts/logging';

const logger = Logging.for('Audit');
logger.action('user.login', 1001, { userId: 'u1' });
```

## Custom fields

Register a `LogParameterDescriptor` (`key`, `render`, optional `shouldInclude`
and `style`) with `Logging.register(...)`; remove it with
`Logging.unregister(key)`. Registered fields are available to the raw pattern
renderer (`{key}` in `pattern`) and to JSON output.

```typescript
import { Logging, LoggingMode } from '@decaf-ts/logging';

Logging.register({
  key: 'requestId',
  shouldInclude: (payload) => Boolean(payload.meta?.requestId),
  render: (payload) => String(payload.meta?.requestId),
  style: (rendered, payload) => payload.applyTheme(rendered, 'id'),
});

Logging.setConfig({
  format: LoggingMode.RAW,
  pattern: '{level} [{timestamp}] {context} {message} {requestId} {meta}',
  meta: true,
});
```

## `LoggedEnvironment`

The `LoggedEnvironment` class allows you to manage environment-specific logging configurations.

```typescript
import { LoggedEnvironment } from '@decaf-ts/logging';

// Set the application name
LoggedEnvironment.app = 'MyAwesomeApp';

// Accumulate additional environment configuration
LoggedEnvironment.accumulate({
  database: {
    host: 'localhost',
    port: 5432,
  },
});
```

### Configuration snapshots and `Environment.resolve()`

`Logging.getConfig()` returns a cached, frozen snapshot containing only the logging configuration keys — the `DefaultLoggingConfig` keys plus `app`, `correlationId`, `transports` and `pinoOptions`. Values are resolved to plain data (no `Environment` proxies), and nested `theme`/`redaction` objects are detached copies, so the snapshot is safe to serialize or hash. Unrelated entries accumulated into `LoggedEnvironment` (such as `database` or application secrets above) are intentionally excluded and never appear in the snapshot.

Use `Logging.getConfigRef()` when you need the live `LoggedEnvironment` reference instead; treat it as read-only because direct mutations bypass `Logging.setConfig()` revision tracking and may leave cached snapshots stale. To read an arbitrary accumulated key as a plain value with runtime environment overrides applied at every depth, use `Environment.resolve(key, environment?)`:

```typescript
import { Environment, Logging, LoggedEnvironment } from '@decaf-ts/logging';

LoggedEnvironment.accumulate({
  database: {
    host: 'localhost',
    port: 5432,
  },
});

const snapshot = Logging.getConfig();
// snapshot contains logging keys only; snapshot.database is undefined
const database = Environment.resolve('database');
// plain { host: 'localhost', port: 5432 }, with DATABASE__HOST / DATABASE__PORT overrides applied
const liveConfig = Logging.getConfigRef();
// live LoggedEnvironment reference; read-only
```

## `LoggedClass`

The `LoggedClass` is an abstract base class that provides a pre-configured logger instance to its subclasses.

```typescript
import { LoggedClass } from '@decaf-ts/logging';

class MyService extends LoggedClass {
  constructor() {
    super();
  }

  doSomething() {
    this.log.info('Doing something...');
  }
}

const service = new MyService();
service.doSomething();
```

## Decorators

The library provides a set of decorators for easily adding logging and benchmarking to your methods.

### `@log`

```typescript
import { log, LogLevel } from '@decaf-ts/logging';

class MyDecoratedService {
  @log(LogLevel.info)
  myMethod(arg1: string) {
    // ...
  }
}
```

### `@benchmark`

```typescript
import { benchmark } from '@decaf-ts/logging';

class MyBenchmarkedService {
  @benchmark()
  myLongRunningMethod() {
    // ...
  }
}
```

### Other decorators

`@debug()`, `@info()`, `@verbose(verbosity?)`, `@silly()`, and `@trace()` are
convenience wrappers around `@log(...)`. `@final()` marks a method descriptor
non-configurable.

## FAQ and known issues

- **Which log levels exist?** `benchmark`, `fatal`, `critical`, `error`, `warn`,
  `info`, `verbose`, `debug`, `trace`, `silly` (ordered most to least severe).
  `NumericLogLevels` assigns their filter values; the configured `level` is the
  minimum severity that is emitted.
- **Why is my `silly`/`verbose` message missing?** Both also honor
  `LoggingConfig.verbose`; pass a verbosity `<= config.verbose` (default `0`).
- **Do filters sanitize metadata?** Yes, when they implement `filterMeta`. The
  built-in `RedactingFilter` — installed by default whenever `filters` is
  omitted and `redaction.enabled` is not `false` — filters both message text and
  structured `meta`; it redacts configured/default keys (normalized equality plus
  prefix/suffix variants for keys of normalized length at least four) and pattern
  matches across nested values, including quoted JSON keys/values and prefixed
  env/header names. Custom filters that only implement `filter` transform
  messages (and rendered metadata text) but not the structured metadata object.
  Configure via `redaction`; opt out with `redaction.enabled: false` or an
  explicit `filters` array (`[]` opts out completely).
- **What happens to non-JSON or opaque `meta` values?** Metadata is defensively
  cloned and normalized before filtering: `BigInt` becomes a string, functions
  and symbols are dropped, `Date`/`RegExp` become strings, `Error` becomes a
  plain object (`name`, `message`, optional `stack`/`code`), and
  `ArrayBuffer`/buffer views/`Map`/`Set` become safe placeholders. `__proto__`
  and `toJSON` are stripped, unreadable getters and proxy roots fail closed
  (`[Unreadable]`/`{ unreadable }`), and the caller's input object is never
  mutated.
- **Are child bindings and error stacks redacted?** Yes. Pino and Winston
  `child()` bindings run through the effective metadata filter chain before
  reaching the driver, so authorization/cookie headers and credentials are
  redacted, and the child `nextContext` is derived from the filtered
  `context`/`name` bindings so secret-bearing values are redacted in the decaf
  context and raw/native output too. Native serialized error name/message/stack
  and extra own error properties are filtered through a redacted copy (the
  derived `errorName` is filtered as well), while record-aware
  `LogRecordTransport` consumers still receive the live `Error` instance with
  its original name on `record.error`.
- **How do Pino/Winston flush and close behave?** `flush()` starts record-aware
  transport flush hooks concurrently with the native driver flush, supports both
  callback-style and Promise-style driver flush, and propagates driver errors
  through the callback or returned Promise while isolating individual transport
  failures. Pino's `multistream` installs an aggregating flush that flushes every
  underlying destination, waits for all of them, and propagates the first error.
  `close()` starts transport close hooks; both Pino and Winston isolate driver
  close errors (including a throwing close getter, since the lookup itself is
  guarded as well as the call). Transport property probes
  (`log`/`write`/`flush`/`close`/`id`) are guarded against throwing getters, and
  Winston drops malformed/proxy native entries whose property probes throw or
  lack a callable `log`/`write` before handing the rest to
  `winston.createLogger`. Native sinks are isolated as well: a throwing native
  Pino destination `write` or Winston native transport `log`/`write` is caught
  and never throws into the application, a reentrancy guard prevents recursion
  or duplicate emission, existing `'error'` listeners are notified safely, and
  the throwing sink stays subscribed so later writes are not blocked.
- **Why did a key in my `meta` disappear in JSON mode?** Reserved envelope keys
  (as well as `__proto__` and `toJSON`) are stripped from caller metadata; use a
  non-reserved field name or a custom log parameter.
- **Do I need to install Pino or Winston?** No, only for the adapter you import
  (`@decaf-ts/logging/pino` or `@decaf-ts/logging/winston`); both are optional
  peer dependencies and the default `MiniLogger` works without them.
- **How do I install a pre-built Pino/Winston instance?** Use
  `Logging.setFactory((context, config) => PinoFactory(context, config, instance))`
  or the equivalent for `WinstonFactory`; the driver is the factory's third
  argument.
- **How do I add a field to raw and JSON output?** Call `Logging.register(...)`
  and include `{key}` in `pattern`; JSON output automatically renders all
  registered keys.
- **What is the default output?** `DefaultLoggingConfig` uses raw format,
  `LogLevel.info`, timestamp on (`HH:mm:ss.SSS`), style off, `meta: true`,
  redaction enabled (`[REDACTED]` via the default `RedactingFilter`), and pattern
  `"{level} [{timestamp}] {app} {context} {separator} {message} {stack}"`.
- **Does `LoggedClass` expose `logCtx`?** No. `LoggedClass` only provides the
  protected `log` getter (`Logging.for(this)`). Service/repository classes that
  extend the core service classes use their `logCtx(...)` helper instead.


### Related

[![decaf-ts](https://github-readme-stats.vercel.app/api/pin/?username=decaf-ts&repo=decaf-ts)](https://github.com/decaf-ts/decaf-ts)
[![core](https://github-readme-stats.vercel.app/api/pin/?username=decaf-ts&repo=core)](https://github.com/decaf-ts/core)
[![decorator-validation](https://github-readme-stats.vercel.app/api/pin/?username=decaf-ts&repo=decorator-validation)](https://github.com/decaf-ts/decorator-validation)
[![db-decorators](https://github-readme-stats.vercel.app/api/pin/?username=decaf-ts&repo=db-decorators)](https://github.com/decaf-ts/db-decorators)


### Social

[![LinkedIn](https://img.shields.io/badge/LinkedIn-0077B5?style=for-the-badge&logo=linkedin&logoColor=white)](https://www.linkedin.com/in/decaf-ts/)




#### Languages

![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?style=for-the-badge&logo=typescript&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=for-the-badge&logo=javascript&logoColor=black)
![NodeJS](https://img.shields.io/badge/Node.js-43853D?style=for-the-badge&logo=node.js&logoColor=white)
![ShellScript](https://img.shields.io/badge/Shell_Script-121011?style=for-the-badge&logo=gnu-bash&logoColor=white)

## Getting help

If you have bug reports, questions or suggestions please [create a new issue](https://github.com/decaf-ts/ts-workspace/issues/new/choose).

## Contributing

I am grateful for any contributions made to this project. Please read [this](./workdocs/tutorials/Contributing.md) to get started.

## Supporting

The first and easiest way you can support it is by [Contributing](./workdocs/tutorials/Contributing.md). Even just finding a typo in the documentation is important.

Financial support is always welcome and helps keep both me and the project alive and healthy.

So if you can, if this project in any way. either by learning something or simply by helping you save precious time, please consider donating.

## License

This project is licensed under the [Mozilla Public License 2.0 (MPL-2.0)](./LICENSE.md).

By developers, for developers...
