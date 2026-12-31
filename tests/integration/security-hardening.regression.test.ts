import { Writable } from "node:stream";
import winston from "winston";
import Transport from "winston-transport";
import {
  DefaultLoggingConfig,
  LogLevel,
  Logging,
  LoggingConfig,
  LoggingMode,
  MiniLogger,
} from "../../src";
import { PinoLogger } from "../../src/pino/pino";
import { WinstonLogger } from "../../src/winston/winston";

const WinstonLevels = {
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

class PinoSink extends Writable {
  chunks: string[] = [];

  override _write(
    chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void
  ): void {
    this.chunks.push(
      typeof chunk === "string" ? chunk : chunk.toString("utf8")
    );
    callback();
  }

  lines(): string[] {
    return this.chunks
      .join("")
      .split("\n")
      .filter((line) => line.trim().length > 0);
  }
}

class FlushableDestination extends Writable {
  chunks: string[] = [];
  flushCalls = 0;

  constructor(
    private readonly onFlush: (callback: (err?: Error) => void) => void
  ) {
    super();
  }

  override _write(
    chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void
  ): void {
    this.chunks.push(
      typeof chunk === "string" ? chunk : chunk.toString("utf8")
    );
    callback();
  }

  flush(callback: (err?: Error) => void): void {
    this.flushCalls += 1;
    this.onFlush(callback);
  }
}

class WinstonSink extends Transport {
  messages: Record<string, any>[] = [];

  constructor() {
    super();
    this.level = "silly";
  }

  override log(info: Record<string, any>, callback: () => void): void {
    this.messages.push(info);
    callback();
  }
}

const baseConfig = (): Partial<LoggingConfig> => ({
  ...DefaultLoggingConfig,
  env: "test",
  level: LogLevel.trace,
  style: false,
  timestamp: false,
  logLevel: true,
  context: true,
  meta: false,
  separator: "-",
  contextSeparator: ".",
  pattern: "{level} [{timestamp}] {app} {context} {separator} {message} {stack}",
  format: LoggingMode.RAW,
  correlationId: undefined,
  filters: undefined,
});

const configure = (overrides: Partial<LoggingConfig> = {}) =>
  Logging.setConfig({ ...baseConfig(), ...overrides } as LoggingConfig);

const capture = (run: () => void): string[] => {
  const calls: string[] = [];
  const methods = ["log", "debug", "error", "warn", "trace"] as const;
  const originals = methods.map((method) => console[method]);
  methods.forEach((method) => {
    (console as any)[method] = (first: unknown) => calls.push(String(first));
  });
  try {
    run();
  } finally {
    methods.forEach((method, index) => {
      (console as any)[method] = originals[index];
    });
  }
  return calls;
};

const createRecordTransport = () => {
  const records: any[] = [];
  const close = jest.fn();
  const flush = jest.fn(async () => undefined);
  return {
    records,
    close,
    flush,
    transport: {
      log(record: any) {
        records.push(record);
      },
      flush,
      close,
    },
  };
};

const bypassSecrets = [
  "TOJSON_SECRET",
  "TOJSON_PASSWORD",
  "NESTED_TOJSON_SECRET",
  "NESTED_PROTO_SECRET",
  "PROTO_SECRET",
];

const buildBypassMeta = (): Record<string, any> => {
  const meta: Record<string, any> = {
    userId: "u1",
    toJSON() {
      return { token: "TOJSON_SECRET", password: "TOJSON_PASSWORD" };
    },
    nested: {
      safe: "kept",
      toJSON() {
        return { token: "NESTED_TOJSON_SECRET" };
      },
    },
  };
  Object.defineProperty(meta.nested, "__proto__", {
    value: { toJSON: () => ({ token: "NESTED_PROTO_SECRET" }) },
    enumerable: true,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(meta, "__proto__", {
    value: { toJSON: () => ({ token: "PROTO_SECRET" }) },
    enumerable: true,
    configurable: true,
    writable: true,
  });
  return meta;
};

const assertSafeBypassRecord = (record: any) => {
  expect(record.meta).toEqual({
    userId: "u1",
    nested: { safe: "kept" },
  });
  expect(record.meta).not.toHaveProperty("toJSON");
  expect(Object.prototype.hasOwnProperty.call(record.meta, "__proto__")).toBe(
    false
  );
  expect(Object.getPrototypeOf(record.meta)).toBe(Object.prototype);
  expect(record.meta.toJSON).toBeUndefined();
  const serialized = JSON.stringify(record.meta);
  bypassSecrets.forEach((secret) => {
    expect(serialized).not.toContain(secret);
  });
  expect(serialized).not.toContain("toJSON");
  expect(serialized).not.toContain("__proto__");
};

const assertNoBypassSecrets = (output: string) => {
  bypassSecrets.forEach((secret) => {
    expect(output).not.toContain(secret);
  });
  expect(output).not.toContain("toJSON");
  expect(output).not.toContain("__proto__");
};

describe("Logging security hardening regressions (integration)", () => {
  beforeEach(() => configure());
  afterEach(() => {
    configure();
    jest.restoreAllMocks();
  });

  describe("toJSON and __proto__ bypass", () => {
    it("keeps console raw and JSON output and record meta safe", () => {
      configure({ meta: true, filters: undefined, format: LoggingMode.RAW });
      const rawCapture = createRecordTransport();
      const rawLogger = new MiniLogger("Ctx", {
        transports: [rawCapture.transport],
      });
      const rawCalls = capture(() =>
        rawLogger.info("bypass", buildBypassMeta())
      );
      expect(rawCalls).toHaveLength(1);
      assertNoBypassSecrets(rawCalls[0]);
      expect(rawCalls[0]).toContain('"userId":"u1"');
      assertSafeBypassRecord(rawCapture.records[0]);

      configure({ meta: true, filters: undefined, format: LoggingMode.JSON });
      const jsonCapture = createRecordTransport();
      const jsonLogger = new MiniLogger("Ctx", {
        transports: [jsonCapture.transport],
      });
      const jsonCalls = capture(() =>
        jsonLogger.info("bypass", buildBypassMeta())
      );
      expect(jsonCalls).toHaveLength(1);
      assertNoBypassSecrets(jsonCalls[0]);
      const parsed = JSON.parse(jsonCalls[0]);
      expect(parsed.meta).toEqual({
        userId: "u1",
        nested: { safe: "kept" },
      });
      assertSafeBypassRecord(jsonCapture.records[0]);
    });

    it("keeps Pino raw and JSON output and record meta safe", () => {
      configure({ meta: true, filters: undefined, format: LoggingMode.RAW });
      const rawSink = new PinoSink();
      const rawCapture = createRecordTransport();
      const rawLogger = new PinoLogger("Ctx", {
        transports: [rawCapture.transport, rawSink],
      });
      rawLogger.info("bypass", buildBypassMeta());
      const rawLine = rawSink.lines()[0];
      assertNoBypassSecrets(rawLine);
      const rawParsed = JSON.parse(rawLine);
      expect(rawParsed.msg).toContain('"userId":"u1"');
      assertSafeBypassRecord(rawCapture.records[0]);

      configure({ meta: true, filters: undefined, format: LoggingMode.JSON });
      const jsonSink = new PinoSink();
      const jsonCapture = createRecordTransport();
      const jsonLogger = new PinoLogger("Ctx", {
        transports: [jsonCapture.transport, jsonSink],
      });
      jsonLogger.info("bypass", buildBypassMeta());
      const jsonLine = jsonSink.lines()[0];
      assertNoBypassSecrets(jsonLine);
      const jsonParsed = JSON.parse(jsonLine);
      expect(jsonParsed.userId).toBe("u1");
      expect(jsonParsed).not.toHaveProperty("toJSON");
      expect(
        Object.prototype.hasOwnProperty.call(jsonParsed, "__proto__")
      ).toBe(false);
      assertSafeBypassRecord(jsonCapture.records[0]);
    });

    it("keeps Winston JSON and raw output and record meta safe", () => {
      configure({ meta: true, filters: undefined, format: LoggingMode.JSON });
      const jsonSink = new WinstonSink();
      const jsonCapture = createRecordTransport();
      const jsonLogger = new WinstonLogger("Ctx", {
        transports: [jsonCapture.transport, jsonSink],
      });
      jsonLogger.info("bypass", buildBypassMeta());
      const jsonEntry = jsonSink.messages[0];
      const jsonSerialized =
        String(jsonEntry[Symbol.for("message")] ?? "") +
        JSON.stringify(jsonEntry);
      assertNoBypassSecrets(jsonSerialized);
      expect(jsonEntry.userId).toBe("u1");
      expect(jsonEntry).not.toHaveProperty("toJSON");
      expect(
        Object.prototype.hasOwnProperty.call(jsonEntry, "__proto__")
      ).toBe(false);
      assertSafeBypassRecord(jsonCapture.records[0]);

      configure({ meta: true, filters: undefined, format: LoggingMode.RAW });
      const rawSink = new WinstonSink();
      const rawCapture = createRecordTransport();
      const rawLogger = new WinstonLogger("Ctx", {
        transports: [rawCapture.transport, rawSink],
      });
      rawLogger.info("bypass", buildBypassMeta());
      const rawEntry = rawSink.messages[0];
      const rawSerialized = String(rawEntry.message) + JSON.stringify(rawEntry);
      assertNoBypassSecrets(rawSerialized);
      expect(rawEntry.message).toContain('"userId":"u1"');
      assertSafeBypassRecord(rawCapture.records[0]);
    });
  });

  describe("JSON-safe metadata in structured output", () => {
    const buildSafeMeta = (depth = 5000): Record<string, any> => {
      const circularError = new Error("Bearer structured-error-secret");
      (circularError as any).self = circularError;
      (circularError as any).token = "error-token-secret";
      const meta: Record<string | symbol, unknown> = {
        big: 10n,
        fn: () => "function-secret",
        sym: Symbol("symbol-secret"),
        map: new Map([["k", "map-secret"]]),
        set: new Set(["set-secret"]),
        date: new Date("2024-01-01T00:00:00.000Z"),
        error: circularError,
        token: "top-secret",
      };
      let cursor: Record<string, any> = meta;
      for (let index = 0; index < depth; index += 1) {
        const next: Record<string, any> = {};
        cursor.next = next;
        cursor = next;
      }
      cursor.password = "leaf-secret";
      return meta as Record<string, any>;
    };

    const forbidden = [
      "structured-error-secret",
      "error-token-secret",
      "function-secret",
      "symbol-secret",
      "map-secret",
      "set-secret",
      "top-secret",
      "leaf-secret",
    ];

    it("emits Pino JSON without throwing on BigInt, opaque values or 5000-deep meta", () => {
      configure({ meta: true, filters: undefined, format: LoggingMode.JSON });
      const sink = new PinoSink();
      const logger = new PinoLogger("Ctx", { transports: [sink] });

      expect(() => logger.info("safe", buildSafeMeta())).not.toThrow();
      const line = sink.lines()[0];
      expect(() => JSON.parse(line)).not.toThrow();
      const parsed = JSON.parse(line);
      expect(parsed.big).toBe("10");
      expect(parsed.map).toBe("[Map size=1]");
      expect(parsed.set).toBe("[Set size=1]");
      expect(parsed.date).toBe("2024-01-01T00:00:00.000Z");
      expect(parsed.error).toMatchObject({ name: "Error" });
      expect(parsed.token).toBe("[REDACTED]");
      forbidden.forEach((secret) => expect(line).not.toContain(secret));
    });

    it("emits Winston JSON without throwing on BigInt, opaque values or 5000-deep meta", () => {
      configure({ meta: true, filters: undefined, format: LoggingMode.JSON });
      const sink = new WinstonSink();
      const logger = new WinstonLogger("Ctx", { transports: [sink] });

      expect(() => logger.info("safe", buildSafeMeta())).not.toThrow();
      const entry = sink.messages[0];
      expect(() => JSON.stringify(entry)).not.toThrow();
      const serialized =
        String(entry[Symbol.for("message")] ?? "") + JSON.stringify(entry);
      expect(entry.big).toBe("10");
      expect(entry.map).toBe("[Map size=1]");
      expect(entry.set).toBe("[Set size=1]");
      expect(entry.date).toBe("2024-01-01T00:00:00.000Z");
      expect(entry.error).toMatchObject({ name: "Error" });
      expect(entry.token).toBe("[REDACTED]");
      forbidden.forEach((secret) => expect(serialized).not.toContain(secret));
    });
  });

  it("isolates a throwing Winston driver close while running healthy transport close", () => {
    configure({ format: LoggingMode.JSON, filters: [] });
    const nativeSink = new WinstonSink();
    const instance = winston.createLogger({
      levels: WinstonLevels,
      level: "info",
      transports: [nativeSink],
    });
    const closeSpy = jest
      .spyOn(instance, "close")
      .mockImplementation(() => {
        throw new Error("winston close boom");
      });
    const recordTransport = createRecordTransport();
    const logger = new WinstonLogger(
      "Ctx",
      { transports: [recordTransport.transport, nativeSink] },
      instance
    );

    expect(() => logger.close()).not.toThrow();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(recordTransport.close).toHaveBeenCalledTimes(1);
  });

  describe("Pino callback-style flush", () => {
    it("waits for a delayed destination flush to complete", async () => {
      configure({ format: LoggingMode.JSON, filters: [] });
      let completed = false;
      const destination = new FlushableDestination((callback) => {
        setTimeout(() => {
          completed = true;
          callback();
        }, 25);
      });
      const logger = new PinoLogger("Ctx", { transports: [destination] });

      await expect(logger.flush()).resolves.toBeUndefined();
      expect(completed).toBe(true);
      expect(destination.flushCalls).toBe(1);
    });

    it("rejects when the destination reports a flush error", async () => {
      configure({ format: LoggingMode.JSON, filters: [] });
      const flushError = new Error("destination flush failed");
      let completed = false;
      const destination = new FlushableDestination((callback) => {
        setTimeout(() => {
          completed = true;
          callback(flushError);
        }, 25);
      });
      const logger = new PinoLogger("Ctx", { transports: [destination] });

      await expect(logger.flush()).rejects.toBe(flushError);
      expect(completed).toBe(true);
      expect(destination.flushCalls).toBe(1);
    });

    it("reports the destination flush error in callback mode after completion", async () => {
      configure({ format: LoggingMode.JSON, filters: [] });
      const flushError = new Error("callback destination flush failed");
      let completed = false;
      const destination = new FlushableDestination((callback) => {
        setTimeout(() => {
          completed = true;
          callback(flushError);
        }, 25);
      });
      const logger = new PinoLogger("Ctx", { transports: [destination] });

      let callbackObservedCompletion = false;
      let receivedError: Error | undefined;
      const returnValue = logger.flush((err) => {
        callbackObservedCompletion = completed;
        receivedError = err;
      });
      expect(returnValue).toBeUndefined();
      await new Promise<void>((resolve) => setTimeout(resolve, 80));
      expect(completed).toBe(true);
      expect(callbackObservedCompletion).toBe(true);
      expect(receivedError).toBe(flushError);
      expect(destination.flushCalls).toBe(1);
    });

    it("resolves existing promise-style and undefined flush mocks", async () => {
      configure({ format: LoggingMode.JSON, filters: [] });
      const promiseDriver = {
        level: "info",
        flush: () => Promise.resolve(),
      } as any;
      const undefinedDriver = { level: "info" } as any;
      const mockDriver = { level: "info", flush: jest.fn() } as any;

      const promiseLogger = new PinoLogger(
        "Ctx",
        { filters: [] },
        promiseDriver
      );
      const undefinedLogger = new PinoLogger(
        "Ctx",
        { filters: [] },
        undefinedDriver
      );
      const mockLogger = new PinoLogger("Ctx", { filters: [] }, mockDriver);

      await expect(promiseLogger.flush()).resolves.toBeUndefined();
      await expect(undefinedLogger.flush()).resolves.toBeUndefined();
      await expect(mockLogger.flush()).resolves.toBeUndefined();
    });
  });

  describe("native child bindings and error fields", () => {
    it("redacts Pino child bindings in native structured output", () => {
      configure({ meta: true, filters: undefined, format: LoggingMode.JSON });
      const sink = new PinoSink();
      const logger = new PinoLogger("Ctx", { transports: [sink] });
      const child = logger.child({
        authorization: "Bearer child-secret",
        password: "child-password",
        headers: { authorization: "Bearer nested-child-secret" },
        userId: "u1",
        context: "Child",
      });

      child.info("hello");

      const line = sink.lines()[0];
      expect(line).not.toContain("child-secret");
      expect(line).not.toContain("child-password");
      expect(line).not.toContain("nested-child-secret");
      expect(line).not.toContain("Bearer");
      const parsed = JSON.parse(line);
      expect(parsed.authorization).toBe("[REDACTED]");
      expect(parsed.password).toBe("[REDACTED]");
      expect(parsed.headers.authorization).toBe("[REDACTED]");
      expect(parsed.userId).toBe("u1");
      expect(parsed.context).toBe("Ctx.Child");
      expect(parsed.msg).toBe("hello");
    });

    it("redacts Winston child bindings in native structured output", () => {
      configure({ meta: true, filters: undefined, format: LoggingMode.JSON });
      const sink = new WinstonSink();
      const logger = new WinstonLogger("Ctx", { transports: [sink] });
      const child = logger.child({
        authorization: "Bearer child-secret",
        password: "child-password",
        headers: { authorization: "Bearer nested-child-secret" },
        userId: "u1",
        context: "Child",
      });

      child.info("hello");

      const entry = sink.messages[0];
      const serialized =
        String(entry[Symbol.for("message")] ?? "") + JSON.stringify(entry);
      expect(serialized).not.toContain("child-secret");
      expect(serialized).not.toContain("child-password");
      expect(serialized).not.toContain("nested-child-secret");
      expect(serialized).not.toContain("Bearer");
      expect(entry.authorization).toBe("[REDACTED]");
      expect(entry.password).toBe("[REDACTED]");
      expect(entry.headers.authorization).toBe("[REDACTED]");
      expect(entry.userId).toBe("u1");
      expect(entry.context).toBe("Ctx.Child");
      expect(entry.message).toBe("hello");
    });

    it("redacts error message and stack in Pino JSON and raw output while passing the live Error to record transports", () => {
      configure({ meta: false, filters: undefined, format: LoggingMode.JSON });
      const sink = new PinoSink();
      const captureTransport = createRecordTransport();
      const logger = new PinoLogger("Ctx", {
        transports: [captureTransport.transport, sink],
      });
      const error = new Error("Bearer stacksecret");

      logger.error("msg", error);

      const line = sink.lines()[0];
      expect(line).not.toContain("stacksecret");
      expect(line).not.toContain("Bearer");
      const parsed = JSON.parse(line);
      expect(parsed.msg).toBe("msg");
      expect(parsed.err.message).toBe("[REDACTED]");
      expect(parsed.err.stack).not.toContain("stacksecret");
      expect(parsed.err.stack).toContain("[REDACTED]");
      expect(captureTransport.records).toHaveLength(1);
      expect(captureTransport.records[0].error).toBe(error);

      configure({ meta: false, filters: undefined, format: LoggingMode.RAW });
      const rawSink = new PinoSink();
      const rawCapture = createRecordTransport();
      const rawLogger = new PinoLogger("Ctx", {
        transports: [rawCapture.transport, rawSink],
      });
      const rawError = new Error("Bearer rawstacksecret");

      rawLogger.error("msg", rawError);

      const rawLine = rawSink.lines()[0];
      expect(rawLine).not.toContain("rawstacksecret");
      expect(rawLine).not.toContain("Bearer");
      const rawParsed = JSON.parse(rawLine);
      expect(rawParsed.msg).not.toContain("rawstacksecret");
      expect(rawParsed.err.message).toBe("[REDACTED]");
      expect(rawParsed.err.stack).not.toContain("rawstacksecret");
      expect(rawCapture.records).toHaveLength(1);
      expect(rawCapture.records[0].error).toBe(rawError);
    });

    it("redacts error message and stack in Winston JSON and raw output while passing the live Error to record transports", () => {
      configure({ meta: false, filters: undefined, format: LoggingMode.JSON });
      const sink = new WinstonSink();
      const captureTransport = createRecordTransport();
      const logger = new WinstonLogger("Ctx", {
        transports: [captureTransport.transport, sink],
      });
      const error = new Error("Bearer stacksecret");

      logger.error("msg", error);

      const entry = sink.messages[0];
      const serialized =
        String(entry[Symbol.for("message")] ?? "") + JSON.stringify(entry);
      expect(serialized).not.toContain("stacksecret");
      expect(serialized).not.toContain("Bearer");
      expect(entry.message).toBe("msg");
      expect(entry.stack).not.toContain("stacksecret");
      expect(entry.stack).toContain("[REDACTED]");
      expect(captureTransport.records).toHaveLength(1);
      expect(captureTransport.records[0].error).toBe(error);

      configure({ meta: false, filters: undefined, format: LoggingMode.RAW });
      const rawSink = new WinstonSink();
      const rawCapture = createRecordTransport();
      const rawLogger = new WinstonLogger("Ctx", {
        transports: [rawCapture.transport, rawSink],
      });
      const rawError = new Error("Bearer rawstacksecret");

      rawLogger.error("msg", rawError);

      const rawEntry = rawSink.messages[0];
      const rawSerialized =
        String(rawEntry.message) + JSON.stringify(rawEntry);
      expect(rawSerialized).not.toContain("rawstacksecret");
      expect(rawSerialized).not.toContain("Bearer");
      expect(rawEntry.message).toContain("[REDACTED]");
      expect(rawCapture.records).toHaveLength(1);
      expect(rawCapture.records[0].error).toBe(rawError);
    });

    it("preserves unredacted behavior when filters is explicitly empty", () => {
      configure({ meta: true, filters: [], format: LoggingMode.JSON });
      const pinoSink = new PinoSink();
      const pinoLogger = new PinoLogger("Ctx", { transports: [pinoSink] });
      pinoLogger.info("login token=secret-token", {
        token: "secret-token",
        authorization: "Bearer secret",
        userId: "u1",
      });
      const pinoParsed = JSON.parse(pinoSink.lines()[0]);
      expect(pinoParsed.msg).toBe("login token=secret-token");
      expect(pinoParsed.token).toBe("secret-token");
      expect(pinoParsed.authorization).toBe("Bearer secret");
      expect(pinoParsed.userId).toBe("u1");

      const winstonSink = new WinstonSink();
      const winstonLogger = new WinstonLogger("Ctx", {
        transports: [winstonSink],
      });
      winstonLogger.info("login token=secret-token", {
        token: "secret-token",
        authorization: "Bearer secret",
        userId: "u1",
      });
      const winstonEntry = winstonSink.messages[0];
      expect(winstonEntry.message).toBe("login token=secret-token");
      expect(winstonEntry.token).toBe("secret-token");
      expect(winstonEntry.authorization).toBe("Bearer secret");
      expect(winstonEntry.userId).toBe("u1");

      configure({ meta: false, filters: [], format: LoggingMode.RAW });
      const rawSink = new PinoSink();
      const rawPino = new PinoLogger("Ctx", { transports: [rawSink] });
      rawPino.error("failed", new Error("boom-secret"));
      const rawParsed = JSON.parse(rawSink.lines()[0]);
      expect(rawParsed.msg).toContain("boom-secret");
      expect(rawParsed.err.message).toBe("boom-secret");
    });
  });
});
