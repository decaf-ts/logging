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

Minimal size: 79.1 KB kb gzipped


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

Filters allow you to process log messages before they are written. You can use them to filter out sensitive information.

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

> **Security scope (SEC-LOG-2, current behavior):** filters sanitize the rendered message (`msg`) only. Structured metadata passed as `meta` is **not** filtered, so a secret placed in `meta` is emitted verbatim. This holds on every backend, including Pino and Winston JSON output. Keep secrets out of `meta`, or scrub them before logging. This limitation is pinned by the `security-characterization` integration suite and is documented current behavior, not a fix.

## Transports

Transports are responsible for writing log messages to a destination. The library includes a default console transport, and you can create your own.

*Note: The library currently focuses on filters and logger implementation, with transport-like functionality being a feature of the underlying adapters (Pino, Winston).*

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

Structured records carry the message, level, context, metadata, `correlationId`, error fields (`err`/`stack`, `errorCode`, `errorName`) and action fields (`action`, `actionCode`) as native fields. The message is encoded once as a string, so consumers receive `msg: "hello"`, never an embedded JSON string. Child loggers write one top-level `context` key holding the fully joined context (for example `Ctx.method`); when a Pino child logger is used in JSON mode its native `context` binding is stripped so the field is not duplicated.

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

> **Security scope (SEC-LOG-1, current behavior):** `pinoOptions.redact` redacts structured fields Pino serializes (for example `err.message`, `err.stack`, or top-level `meta` keys). It does **not** redact the rendered `msg` string, so a secret embedded in the message still appears in `msg`. Prefer keeping secrets in structured fields covered by `redact`, or redact before logging. This limitation is pinned by the `security-characterization` integration suite and is documented current behavior, not a fix.

> **Security scope — Winston (current behavior, no built-in redaction hook):** the Winston adapter has no `pinoOptions`-style `redact`/`serializers` passthrough, so it exposes no built-in hook for redacting structured fields. The documented limitations therefore apply to Winston JSON output exactly as they do to Pino: the rendered `msg` may still contain plaintext (SEC-LOG-1), and `filters` sanitize the rendered `msg` only, not structured `meta` (SEC-LOG-2). Configure field-level redaction on the Winston `format`/transport side, and redact sensitive values **before** they reach `meta` or the message. This is documented current behavior, not a fix.

> **Caller metadata is sanitized in structured mode (SEC-LOG-4 / SEC-LOG-5 fixes):** in JSON mode caller-supplied `meta` can no longer spoof or overwrite the log envelope. The reserved keys `level`, `time`, `timestamp`, `pid`, `hostname`, `name`, `msg`, `message`, `err`, `stack`, `errorCode`, `errorName`, `action`, `actionCode`, `context` and `correlationId` are **dropped from caller `meta`** — the decaf-generated envelope values stay authoritative and the reserved keys are not re-homed elsewhere in the record. Every non-reserved key is preserved unchanged. Circular or very deeply nested `meta` also no longer throws in JSON mode: the adapters hand the raw object to the backend instead of `JSON.stringify`-ing it themselves, and Winston bounds serialization depth with `format.json({ maximumDepth: 1000 })`.

#### Pino timestamp behavior

Pino owns its timestamp. The adapter configures Pino with a `"time":"<ISO-8601>"` fragment and suppresses the decaf timestamp in the rendered message, so default Pino output is valid JSON with exactly one `time` key. In raw mode the legacy rendered `msg` is preserved (with the decaf timestamp suppressed), keeping existing log pipelines readable while the envelope stays parseable.

### Backend parity and transports

All three back ends implement the same `Logger` contract and emit from the same normalized `LogRecord`, so you can switch implementations without changing call sites:

- **Default (`MiniLogger`)** writes human-readable lines to the console (`console.log`/`debug`/`error`) and adds no external runtime dependency beyond `styled-string-builder` when styling is enabled.
- **Pino (`PinoFactory`)** produces native structured output and native child bindings; wire destinations through Pino's `transport` option or the adapter's `transports` destination streams.
- **Winston (`WinstonFactory`)** produces native structured output through Winston transports; choose a backend-appropriate Winston transport (console, file, HTTP) for production.

Parity notes:

- In JSON mode all three emit one JSON object per entry with a single top-level `context` key and the message encoded once, never as embedded JSON.
- Pino owns `time`: with `timestamp: true` it supplies exactly one `time` field and the decaf timestamp is suppressed in the message; `timestamp: false` removes it. In raw mode Pino still keeps the native child `context` binding.
- Winston JSON honors the decaf timestamp contract: `timestamp: false` yields no timestamp and `timestamp: true` yields exactly one ISO timestamp. In raw mode Winston renders the decaf timestamp into the message when configured.
- Filters run on the rendered message on every back end; see the security-scope caveats above for what they do and do not cover.

Prefer the native transport mechanism of the adapter you install (Pino `transport`/destination streams, or Winston transports) rather than expecting the core `MiniLogger` to manage destinations.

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
- **Do filters sanitize metadata?** No. Filters transform only the rendered
  message; pass secrets in neither `meta` nor the message, or redact before
  logging. See the security-scope notes above.
- **Why did a key in my `meta` disappear in JSON mode?** Reserved envelope keys
  are stripped from caller metadata; use a non-reserved field name or a custom
  log parameter.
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
  and pattern `"{level} [{timestamp}] {app} {context} {separator} {message} {stack}"`.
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
