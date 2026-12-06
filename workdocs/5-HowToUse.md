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

// Filter out passwords
const passwordFilter = new PatternFilter(/password/i, '********');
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

`@decaf-ts/for-nest` bridges decaf loggers to NestJS through `NestLoggerAdapter` and `NestBootstraper.enableLogger()`.

- `NestLoggerAdapter` wraps any decaf `Logger` as a Nest `LoggerService`. It maps `log`, `error`, `warn`, `debug`, `verbose` and `fatal`, resolves the trailing string as the logger context, and preserves an `Error` (or stack string) and object parameters.
- `PinoLogger.log(message, context)` accepts the Nest-style `(message, context)` call shape directly, so the message is not dropped when Pino is used behind a Nest `LoggerService`.
- `NestBootstraper.enableLogger()` accepts either a decaf `Logger` (wrapped automatically) or an existing Nest `LoggerService` (used unchanged).

```typescript
import { NestFactory } from '@nestjs/core';
import { Logging } from '@decaf-ts/logging';
import { NestBootstraper, NestLoggerAdapter } from '@decaf-ts/for-nest';
import { AppModule } from './app.module';

const app = await NestFactory.create(AppModule);

// Pass a decaf logger; enableLogger wraps it in NestLoggerAdapter.
NestBootstraper.initialize(app).enableLogger(Logging.get());

// Or pass an existing Nest LoggerService untouched.
NestBootstraper.enableLogger(myNestLoggerService);

// The adapter can also be constructed directly when a specific logger is needed.
const loggerService = new NestLoggerAdapter(Logging.for('MyService'));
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
