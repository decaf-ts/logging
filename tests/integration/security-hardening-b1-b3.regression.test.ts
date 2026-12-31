import { Writable } from "node:stream";
import pino from "pino";
import Transport from "winston-transport";
import {
  DefaultLoggingConfig,
  DefaultRedactionReplacement,
  LogLevel,
  Logging,
  LoggingConfig,
  LoggingMode,
  MiniLogger,
} from "../../src";
import { PinoLogger } from "../../src/pino/pino";
import { WinstonLogger } from "../../src/winston/winston";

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
  flushSyncCalls = 0;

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

  flushSync(): void {
    this.flushSyncCalls += 1;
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
  pattern:
    "{level} [{timestamp}] {app} {context} {separator} {message} {errorName} {stack}",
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
  const flush = jest.fn(async () => undefined);
  const close = jest.fn();
  const transport = {
    log(record: any) {
      records.push(record);
    },
    flush,
    close,
  };
  return { records, flush, close, transport };
};

describe("SAA-6166 logging security regressions (integration)", () => {
  beforeEach(() => configure());
  afterEach(() => {
    configure();
    jest.restoreAllMocks();
  });

  describe("B1 native child context/name binding redaction", () => {
    const bindingCases = [
      {
        label: "context",
        bindings: { context: "Bearer child-context-secret" },
        secret: "child-context-secret",
        value: "Bearer child-context-secret",
      },
      {
        label: "name",
        bindings: { name: "token=child-name-secret" },
        secret: "child-name-secret",
        value: "token=child-name-secret",
      },
    ];

    const pinoSerialized = (format: LoggingMode, filters?: []) => {
      const results = bindingCases.map((scenario) => {
        configure({ format, filters, meta: true });
        const sink = new PinoSink();
        const logger = new PinoLogger("Ctx", { transports: [sink] });
        const child = logger.child(scenario.bindings);
        child.info("hello");
        return { scenario, child, line: sink.lines()[0] };
      });
      const benignSink = new PinoSink();
      const benignLogger = new PinoLogger("Ctx", {
        transports: [benignSink],
      });
      const benignChild = benignLogger.child({ context: "Child" });
      benignChild.info("hello");
      return {
        results,
        benign: { child: benignChild, line: benignSink.lines()[0] },
      };
    };

    const winstonSerialized = (format: LoggingMode, filters?: []) => {
      const results = bindingCases.map((scenario) => {
        configure({ format, filters, meta: true });
        const sink = new WinstonSink();
        const logger = new WinstonLogger("Ctx", { transports: [sink] });
        const child = logger.child(scenario.bindings);
        child.info("hello");
        const entry = sink.messages[0];
        return {
          scenario,
          child,
          entry,
          serialized: `${String(
            entry[Symbol.for("message")] ?? ""
          )}${JSON.stringify(entry)}`,
        };
      });
      const benignSink = new WinstonSink();
      const benignLogger = new WinstonLogger("Ctx", {
        transports: [benignSink],
      });
      const benignChild = benignLogger.child({ context: "Child" });
      benignChild.info("hello");
      const benignEntry = benignSink.messages[0];
      return {
        results,
        benign: {
          child: benignChild,
          entry: benignEntry,
          serialized: `${String(
            benignEntry[Symbol.for("message")] ?? ""
          )}${JSON.stringify(benignEntry)}`,
        },
      };
    };

    for (const format of [LoggingMode.JSON, LoggingMode.RAW]) {
      it(`redacts Pino child context/name bindings by default (${format})`, () => {
        const { results, benign } = pinoSerialized(format, undefined);
        results.forEach(({ scenario, child, line }) => {
          expect(line).not.toContain(scenario.secret);
          expect(line).toContain(DefaultRedactionReplacement);
          expect((child as any).context).toEqual([
            "Ctx",
            DefaultRedactionReplacement,
          ]);
          const parsed = JSON.parse(line);
          if (format === LoggingMode.JSON) {
            expect(parsed.context).toBe(`Ctx.${DefaultRedactionReplacement}`);
          } else {
            expect(parsed.msg).toContain(`Ctx.${DefaultRedactionReplacement}`);
          }
        });
        expect(benign.line).toContain("Ctx.Child");
        expect((benign.child as any).context).toEqual(["Ctx", "Child"]);
        if (format === LoggingMode.JSON) {
          expect(JSON.parse(benign.line).context).toBe("Ctx.Child");
        }
      });

      it(`redacts Winston child context/name bindings by default (${format})`, () => {
        const { results, benign } = winstonSerialized(format, undefined);
        results.forEach(({ scenario, child, entry, serialized }) => {
          expect(serialized).not.toContain(scenario.secret);
          expect(serialized).toContain(DefaultRedactionReplacement);
          expect((child as any).context).toEqual([
            "Ctx",
            DefaultRedactionReplacement,
          ]);
          if (format === LoggingMode.JSON) {
            expect(entry.context).toBe(`Ctx.${DefaultRedactionReplacement}`);
          } else {
            expect(entry.message).toContain(
              `Ctx.${DefaultRedactionReplacement}`
            );
          }
        });
        expect(benign.serialized).toContain("Ctx.Child");
        expect((benign.child as any).context).toEqual(["Ctx", "Child"]);
        if (format === LoggingMode.JSON) {
          expect(benign.entry.context).toBe("Ctx.Child");
        }
      });

      it(`preserves unfiltered Pino child bindings when filters is [] (${format})`, () => {
        const { results } = pinoSerialized(format, []);
        results.forEach(({ scenario, child, line }) => {
          expect(line).toContain(scenario.secret);
          expect((child as any).context).toEqual(["Ctx", scenario.value]);
          const parsed = JSON.parse(line);
          if (format === LoggingMode.JSON) {
            expect(parsed.context).toBe(`Ctx.${scenario.value}`);
          } else {
            expect(parsed.msg).toContain(`Ctx.${scenario.value}`);
          }
        });
      });

      it(`preserves unfiltered Winston child bindings when filters is [] (${format})`, () => {
        const { results } = winstonSerialized(format, []);
        results.forEach(({ scenario, child, entry, serialized }) => {
          expect(serialized).toContain(scenario.secret);
          expect((child as any).context).toEqual(["Ctx", scenario.value]);
          if (format === LoggingMode.JSON) {
            expect(entry.context).toBe(`Ctx.${scenario.value}`);
          } else {
            expect(entry.message).toContain(`Ctx.${scenario.value}`);
          }
        });
      });
    }
  });

  describe("B2 malformed Winston native transport isolation", () => {
    const malformedTransports = (): Array<[string, unknown]> => [
      [
        "log getter",
        {
          get log(): never {
            throw new Error("log getter boom");
          },
        },
      ],
      [
        "write getter",
        {
          get write(): never {
            throw new Error("write getter boom");
          },
        },
      ],
      [
        "throwing proxy",
        new Proxy(
          {},
          {
            get() {
              throw new Error("proxy property boom");
            },
            getPrototypeOf() {
              throw new Error("proxy prototype boom");
            },
          }
        ),
      ],
    ];

    it("skips malformed transports and delivers to the healthy Winston sink", () => {
      malformedTransports().forEach(([label, malformed]) => {
        configure({ format: LoggingMode.JSON, meta: false, filters: undefined });
        const sink = new WinstonSink();
        let logger!: WinstonLogger;
        expect(() => {
          logger = new WinstonLogger("Ctx", {
            transports: [malformed as any, sink],
          });
        }).not.toThrow();
        expect(() => logger.info(`hello ${label}`)).not.toThrow();
        expect(sink.messages).toHaveLength(1);
        expect(sink.messages[0].message).toBe(`hello ${label}`);
        expect((logger as any).winston.transports).toHaveLength(1);
        expect((logger as any).winston.transports[0]).toBe(sink);
      });
    });

    it("isolates all malformed transports together alongside a healthy sink", () => {
      configure({ format: LoggingMode.JSON, meta: false, filters: undefined });
      const sink = new WinstonSink();
      const malformed = malformedTransports().map(([, transport]) => transport);
      let logger!: WinstonLogger;
      expect(() => {
        logger = new WinstonLogger("Ctx", {
          transports: [...(malformed as any[]), sink],
        });
      }).not.toThrow();
      expect(() => logger.info("combined")).not.toThrow();
      expect(sink.messages).toHaveLength(1);
      expect(sink.messages[0].message).toBe("combined");
      expect((logger as any).winston.transports).toHaveLength(1);
      expect((logger as any).winston.transports[0]).toBe(sink);
    });
  });

  describe("B3 Pino multi-destination flush", () => {
    it("waits for both delayed destinations and leaves writes and flushSync intact", async () => {
      configure({ format: LoggingMode.JSON, filters: [] });
      const completed = [false, false];
      const first = new FlushableDestination((callback) => {
        setTimeout(() => {
          completed[0] = true;
          callback();
        }, 50);
      });
      const second = new FlushableDestination((callback) => {
        setTimeout(() => {
          completed[1] = true;
          callback();
        }, 80);
      });
      const logger = new PinoLogger("Ctx", { transports: [first, second] });

      logger.info("before flush");
      expect(first.chunks.join("")).toContain("before flush");
      expect(second.chunks.join("")).toContain("before flush");

      const started = Date.now();
      await expect(logger.flush()).resolves.toBeUndefined();
      const elapsed = Date.now() - started;

      expect(completed).toEqual([true, true]);
      expect(elapsed).toBeGreaterThanOrEqual(70);
      expect(first.flushCalls).toBe(1);
      expect(second.flushCalls).toBe(1);

      const stream = (logger as any).pino[pino.symbols.streamSym];
      expect(() => stream.flushSync()).not.toThrow();
      expect(first.flushSyncCalls).toBe(1);
      expect(second.flushSyncCalls).toBe(1);

      logger.info("after flushSync");
      expect(first.chunks.join("")).toContain("after flushSync");
      expect(second.chunks.join("")).toContain("after flushSync");
    });

    it("rejects and waits for all destinations when one reports an error", async () => {
      configure({ format: LoggingMode.JSON, filters: [] });
      const flushError = new Error("destination flush failed");
      const completed = [false, false];
      const failing = new FlushableDestination((callback) => {
        setTimeout(() => {
          completed[0] = true;
          callback(flushError);
        }, 40);
      });
      const slow = new FlushableDestination((callback) => {
        setTimeout(() => {
          completed[1] = true;
          callback();
        }, 80);
      });
      const logger = new PinoLogger("Ctx", { transports: [failing, slow] });

      const started = Date.now();
      await expect(logger.flush()).rejects.toBe(flushError);
      const elapsed = Date.now() - started;

      expect(completed).toEqual([true, true]);
      expect(elapsed).toBeGreaterThanOrEqual(70);
      expect(failing.flushCalls).toBe(1);
      expect(slow.flushCalls).toBe(1);
    });

    it("calls callback with destination error after all destinations settle", async () => {
      configure({ format: LoggingMode.JSON, filters: [] });
      const flushError = new Error("callback destination flush failed");
      const completed = [false, false];
      const failing = new FlushableDestination((callback) => {
        setTimeout(() => {
          completed[0] = true;
          callback(flushError);
        }, 40);
      });
      const slow = new FlushableDestination((callback) => {
        setTimeout(() => {
          completed[1] = true;
          callback();
        }, 80);
      });
      const logger = new PinoLogger("Ctx", { transports: [failing, slow] });
      let callbackCalls = 0;

      const started = Date.now();
      const received = await new Promise<Error | undefined>((resolve) => {
        const returnValue = logger.flush((err) => {
          callbackCalls += 1;
          resolve(err);
        });
        expect(returnValue).toBeUndefined();
      });
      const elapsed = Date.now() - started;
      await new Promise<void>((resolve) => setTimeout(resolve, 20));

      expect(received).toBe(flushError);
      expect(completed).toEqual([true, true]);
      expect(elapsed).toBeGreaterThanOrEqual(70);
      expect(callbackCalls).toBe(1);
      expect(failing.flushCalls).toBe(1);
      expect(slow.flushCalls).toBe(1);
    });

    it("keeps single-destination flush behavior intact", async () => {
      configure({ format: LoggingMode.JSON, filters: [] });
      let completed = false;
      const success = new FlushableDestination((callback) => {
        setTimeout(() => {
          completed = true;
          callback();
        }, 40);
      });
      const successLogger = new PinoLogger("Ctx", {
        transports: [success],
      });
      await expect(successLogger.flush()).resolves.toBeUndefined();
      expect(completed).toBe(true);
      expect(success.flushCalls).toBe(1);

      const flushError = new Error("single destination failure");
      const failing = new FlushableDestination((callback) => {
        setTimeout(() => callback(flushError), 40);
      });
      const failingLogger = new PinoLogger("Ctx", {
        transports: [failing],
      });
      await expect(failingLogger.flush()).rejects.toBe(flushError);
      expect(failing.flushCalls).toBe(1);
    });
  });

  describe("residual fixes", () => {
    it("does not throw when the Pino driver close getter throws", () => {
      configure({ format: LoggingMode.JSON, filters: [] });
      const recordTransport = createRecordTransport();
      const driver = {
        level: "info",
        get close(): never {
          throw new Error("pino close getter boom");
        },
      } as any;
      const logger = new PinoLogger(
        "Ctx",
        { transports: [recordTransport.transport] },
        driver
      );

      expect(() => logger.close()).not.toThrow();
      expect(recordTransport.close).toHaveBeenCalledTimes(1);
    });

    it("redacts Error.name across console, Pino and Winston in JSON and RAW while passing the live Error", () => {
      for (const format of [LoggingMode.JSON, LoggingMode.RAW]) {
        configure({ meta: false, filters: undefined, format });
        const secretName = `Bearer errnamesecret-${format}`;
        const secret = `errnamesecret-${format}`;
        const makeError = () => {
          const error = new Error("failure");
          error.name = secretName;
          return error;
        };

        const consoleTransport = createRecordTransport();
        const consoleError = makeError();
        const consoleLogger = new MiniLogger("Ctx", {
          transports: [consoleTransport.transport],
        });
        const calls = capture(() => consoleLogger.error("msg", consoleError));
        expect(calls).toHaveLength(1);
        expect(calls[0]).not.toContain(secret);
        expect(calls[0]).not.toContain("Bearer");
        expect(calls[0]).toContain(DefaultRedactionReplacement);
        if (format === LoggingMode.JSON) {
          expect(JSON.parse(calls[0]).errorName).toBe(
            DefaultRedactionReplacement
          );
        }
        expect(consoleTransport.records).toHaveLength(1);
        expect(consoleTransport.records[0].error).toBe(consoleError);
        expect(consoleTransport.records[0].error.name).toBe(secretName);
        expect(consoleTransport.records[0].errorName).toBe(
          DefaultRedactionReplacement
        );

        const pinoSink = new PinoSink();
        const pinoTransport = createRecordTransport();
        const pinoError = makeError();
        const pinoLogger = new PinoLogger("Ctx", {
          transports: [pinoTransport.transport, pinoSink],
        });
        pinoLogger.error("msg", pinoError);
        const pinoLine = pinoSink.lines()[0];
        expect(pinoLine).not.toContain(secret);
        expect(pinoLine).not.toContain("Bearer");
        const pinoParsed = JSON.parse(pinoLine);
        expect(pinoParsed.err.name).toBe(DefaultRedactionReplacement);
        if (format === LoggingMode.JSON) {
          expect(pinoParsed.errorName).toBe(DefaultRedactionReplacement);
        } else {
          expect(pinoParsed.msg).toContain(DefaultRedactionReplacement);
        }
        expect(pinoTransport.records).toHaveLength(1);
        expect(pinoTransport.records[0].error).toBe(pinoError);
        expect(pinoTransport.records[0].error.name).toBe(secretName);
        expect(pinoTransport.records[0].errorName).toBe(
          DefaultRedactionReplacement
        );

        const winstonSink = new WinstonSink();
        const winstonTransport = createRecordTransport();
        const winstonError = makeError();
        const winstonLogger = new WinstonLogger("Ctx", {
          transports: [winstonTransport.transport, winstonSink],
        });
        winstonLogger.error("msg", winstonError);
        const winstonEntry = winstonSink.messages[0];
        const winstonSerialized = `${String(
          winstonEntry[Symbol.for("message")] ?? ""
        )}${JSON.stringify(winstonEntry)}`;
        expect(winstonSerialized).not.toContain(secret);
        expect(winstonSerialized).not.toContain("Bearer");
        expect(winstonSerialized).toContain(DefaultRedactionReplacement);
        if (format === LoggingMode.JSON) {
          expect(winstonEntry.errorName).toBe(DefaultRedactionReplacement);
        } else {
          expect(winstonEntry.err.name).toBe(DefaultRedactionReplacement);
        }
        expect(winstonTransport.records).toHaveLength(1);
        expect(winstonTransport.records[0].error).toBe(winstonError);
        expect(winstonTransport.records[0].error.name).toBe(secretName);
        expect(winstonTransport.records[0].errorName).toBe(
          DefaultRedactionReplacement
        );
      }
    });
  });
});
