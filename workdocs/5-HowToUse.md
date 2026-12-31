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
