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
  - LoggingConfig: runtime configuration for filtering, formatting, and styling, including the `pinoOptions` passthrough for native Pino driver options.
  - LogRecord: the normalized, internal structured form of a single log entry that every renderer and adapter emits from.
  - LoggerFactory: factory signature returning a Logger for a given context and optional config.
  - Theme/ThemeOption/ThemeOptionByLogLevel: shape of color and style configuration, optionally varying by LogLevel.
  - Additional helpers: StringLike, AnyFunction, Class, LoggingContext.

- src/constants.ts: Defaults and enums
  - LogLevel: benchmark | fatal | critical | error | warn | info | verbose | debug | trace | silly (string values), plus NumericLogLevels for filtering (ordered from most to least severe).
  - LoggingMode: RAW | JSON. RAW keeps human-readable rendered lines; JSON produces native structured records through the built-in Pino and Winston adapters.
  - DefaultTheme: sensible default colors/styles per component and per log level.
  - DefaultLoggingConfig: default global configuration (info level, no styling, timestamp on, etc.).

- src/logging.ts: Implementations and static facade
  - MiniLogger: A small, dependency-light logger that:
    - Builds a single normalized `LogRecord` (level, context, message, meta, error, timestamp, action, config) and renders it once, so the console, Pino and Winston backends share the same fields instead of re-deriving them from a formatted string.
    - Generates formatted log strings (timestamp, log level, context, correlation id, message, stack) according to config.
    - Supports child loggers via .for(method|config) with a Proxy to overlay per-child config and extend the context (class.method).
    - Emits to the console method matching the level (`console.log` for benchmark/info/verbose, `console.warn` for warn, `console.error` for error/critical/fatal, `console.debug` for debug/silly, `console.trace` for trace), and exposes a level-less `action(action, code?, meta?)` channel that always prints. Verbosity controls `.silly` and `.verbose` output (gated by `config.verbose`).
    - Supports custom rendered fields via `Logging.register(descriptor)` / `Logging.unregister(key)`; descriptors provide `key`, `render`, optional `shouldInclude` and `style`.
  - Logging: The static entry point that:
    - Holds global configuration (Logging.getConfig(), Logging.setConfig()).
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
  - PinoLogger: extends MiniLogger and delegates emission to Pino, with native error serialization, native child bindings, options passthrough and flush support.
  - PinoFactory: a LoggerFactory you can install with Logging.setFactory(PinoFactory) to globally route logs through Pino; a pre-built Pino instance can be supplied as the factory's third argument.
  - `PinoLogger.log(message, context)` also accepts the NestJS `LoggerService` call shape, so Nest applications never lose the message (see also `@decaf-ts/integrations/nest/pino` for `NestLoggerAdapter`/`toNestLoggerService`).

- src/winston/winston.ts: Optional Winston adapter
  - WinstonLogger: extends MiniLogger but delegates emission to a configured Winston instance, with native error/stack handling and flush/close support.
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
- Security scope (current behavior, pinned by the `security-characterization` suite; not a fix): Pino `pinoOptions.redact` redacts structured fields only, so the rendered `msg` may still contain plaintext (SEC-LOG-1); `filters` sanitize the rendered `msg` only, not structured `meta` (SEC-LOG-2).
- Winston has no built-in redaction hook: unlike Pino, the Winston adapter exposes no `redact`/`serializers` passthrough, so both SEC-LOG-1 (rendered `msg` may contain plaintext) and SEC-LOG-2 (`filters` cover `msg`, not structured `meta`) apply to its JSON output; callers must redact before passing `meta` or the message, or configure redaction on the Winston `format`/transport side.
- Caller metadata is sanitized in structured mode (SEC-LOG-4 / SEC-LOG-5 fixes): reserved envelope keys (`level`, `time`, `timestamp`, `pid`, `hostname`, `name`, `msg`, `message`, `err`, `stack`, `errorCode`, `errorName`, `action`, `actionCode`, `context`, `correlationId`) are dropped from caller `meta` and never re-homed, so decaf-generated values stay authoritative; non-reserved meta is preserved. Circular or very deeply nested `meta` no longer throws in JSON mode (Winston bounds depth with `format.json({ maximumDepth: 1000 })`).
- Backend parity: in JSON mode Pino and Winston both emit a single top-level `context` key; Pino owns `time` (exactly one `time` when `timestamp: true`, none when false) while Winston honors `timestamp: false`, and raw Pino mode keeps the native child `context` binding.
- Nest interoperability: a decaf Logger can back a Nest application through `NestLoggerAdapter`/`toNestLoggerService` (from `@decaf-ts/integrations/nest/pino`), and an existing Nest LoggerService can be passed through unchanged.

Public API surface
- Classes: MiniLogger, Logging, LoggedClass; PinoLogger and WinstonLogger (optional adapters); NestLoggerAdapter (from `@decaf-ts/integrations/nest/pino`).
- Factories: PinoFactory, WinstonFactory.
- Decorators: log, debug, info, verbose, silly.
- Enums/Consts: LogLevel, LoggingMode, NumericLogLevels, DefaultTheme, DefaultLoggingConfig.
- Types: Logger, LogRecord, LoggingConfig, LoggerFactory, Theme, ThemeOption, ThemeOptionByLogLevel, LoggingContext.

Intended usage
- Use Logging.setConfig() at application startup to set level/style/timestamps.
- Create class- or method-scoped loggers via Logging.for(MyClass) or logger.for('method').
- Adopt LoggedClass to remove boilerplate in classes.
- Add decorators to methods for automatic call/benchmark logs.
- For advanced deployments, swap to PinoFactory or WinstonFactory, installing only the backend peer dependency you use.
