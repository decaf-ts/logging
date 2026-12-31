import {
  BaseError,
  benchmark,
  compileLogPattern,
  debug,
  DefaultLoggingConfig,
  DefaultTheme,
  final,
  getObjectName,
  isLogRecordTransport,
  isLogStringTransport,
  log as logDecorator,
  logParameterRegistry,
  Logging,
  LoggingConfig,
  LogLevel,
  MiniLogger,
  renderPattern,
  resolveTransportList,
  StopWatch,
  trace,
} from "../../src";

describe("small coverage gaps (unit)", () => {
  beforeEach(() => {
    Logging.setConfig({
      ...DefaultLoggingConfig,
      env: "test",
      style: false,
      timestamp: false,
      level: LogLevel.trace,
      verbose: 9,
      filters: undefined,
    } as LoggingConfig);
  });

  afterEach(() => {
    Logging.setConfig({
      ...DefaultLoggingConfig,
      filters: undefined,
    } as LoggingConfig);
    jest.restoreAllMocks();
  });

  describe("BaseError", () => {
    class TestError extends BaseError {
      constructor(msg: string | Error, code = 500) {
        super("TestError", msg, code);
        this.name = "TestError";
      }
    }

    it("wraps messages and errors with code and stack propagation", () => {
      const plain = new TestError("boom");
      expect(plain).toBeInstanceOf(Error);
      expect(plain.code).toBe(500);
      expect(plain.message).toContain("boom");
      expect(plain.toString()).toBe(plain.message);

      const source = new Error("inner failure");
      const wrapped = new TestError(source);
      expect(wrapped.message).toContain("inner failure");
      expect(wrapped.stack).toBe(source.stack);

      const inner = new TestError("first");
      expect(new TestError(inner)).toBe(inner);
    });
  });

  describe("decorators", () => {
    it("logs resolved promise exit messages and falsy debug results", async () => {
      const methodLogger = {
        info: jest.fn(),
        debug: jest.fn(),
        trace: jest.fn(),
        error: jest.fn(),
      } as any;
      const rootLogger = { for: jest.fn().mockReturnValue(methodLogger) } as any;
      const forSpy = jest.spyOn(Logging, "for").mockReturnValue(rootLogger);

      class Svc {
        @logDecorator(
          LogLevel.info,
          0,
          () => "entry",
          (error?: Error, result?: unknown) =>
            error ? `failed:${error.message}` : `ok:${String(result)}`
        )
        async resolved() {
          return 42;
        }

        @debug()
        falsy() {
          return undefined;
        }

        @debug()
        throws() {
          throw new Error("debug boom");
        }

        @trace()
        traced() {
          return "traced";
        }
      }

      const svc = new Svc();
      await expect(svc.resolved()).resolves.toBe(42);
      expect(methodLogger.info).toHaveBeenCalledWith("ok:42");
      expect(svc.falsy()).toBeUndefined();
      expect(() => svc.throws()).toThrow("debug boom");
      expect(svc.traced()).toBe("traced");

      forSpy.mockRestore();
    });

    it("rejects non-method benchmark decoration and hardens final descriptors", () => {
      expect(() => benchmark()({}, "prop" as any)).toThrow(
        "benchmark decoration only applies to methods"
      );

      const configurable = { configurable: true };
      expect(final()({}, "m" as any, configurable as any)).toBe(configurable);
      expect(configurable.configurable).toBe(false);

      const nonConfigurable = { configurable: false };
      expect(final()({}, "m" as any, nonConfigurable as any)).toBe(
        nonConfigurable
      );
      expect(nonConfigurable.configurable).toBe(false);
    });
  });

  describe("StopWatch branches", () => {
    it("handles repeated start, pause and resume calls", () => {
      const watch = new StopWatch();
      watch.start();
      watch.start();
      watch.pause();
      watch.pause();
      watch.resume();
      watch.resume();
      expect(watch.running).toBe(true);
      const elapsed = watch.stop();
      expect(elapsed).toBeGreaterThanOrEqual(0);
    });
  });

  describe("utils", () => {
    it("names anonymous functions, classes and instances defensively", () => {
      const anonymous = function () {};
      Object.defineProperty(anonymous, "name", {
        value: "",
        configurable: true,
      });
      expect(getObjectName(anonymous)).toBe("anonymous");

      const anonymousClass = class {};
      Object.defineProperty(anonymousClass, "name", {
        value: "",
        configurable: true,
      });
      expect(getObjectName(anonymousClass)).toBe("AnonymousClass");
      expect(getObjectName(new anonymousClass())).toBe("AnonymousInstance");

      class EmptyToString {
        toString() {
          return "";
        }
      }
      expect(getObjectName(new EmptyToString())).toBe("EmptyToString");
    });
  });

  describe("log parameter registry and pattern compilation", () => {
    it("treats unclosed optional and parameter markers as literals", () => {
      expect(renderPattern(compileLogPattern("[unclosed"), {})).toBe(
        "[unclosed"
      );
      expect(renderPattern(compileLogPattern("{unclosed"), {})).toBe(
        "{unclosed"
      );
      expect(compileLogPattern(undefined as any).keys).toEqual([]);

      const duplicated = compileLogPattern("{level}{level}");
      expect(duplicated.keys).toEqual(["level"]);
      expect(renderPattern(duplicated, { level: "X" })).toBe("XX");
    });

    it("skips duplicate and missing keys and renders fallback descriptors", () => {
      expect(logParameterRegistry.get("level")).toBeDefined();
      expect(logParameterRegistry.get("missing-key")).toBeUndefined();

      const basePayload: any = {
        config: { logLevel: true, contextSeparator: "" },
        level: undefined,
        context: ["A", "B"],
        applyTheme: (value: string) => value,
      };

      const rendered = logParameterRegistry.render(basePayload, [
        "level",
        "level",
        "missing-key",
        "context",
      ]);
      expect(rendered).toEqual({ context: "A.B" });

      expect(
        logParameterRegistry.get("actionCode")!.render({
          ...basePayload,
          actionCode: undefined,
        })
      ).toBeUndefined();
      expect(
        logParameterRegistry.get("errorCode")!.render({
          ...basePayload,
          errorCode: undefined,
        })
      ).toBeUndefined();
    });
  });

  describe("logging helpers", () => {
    it("detects transports defensively and deduplicates ids without throwing", () => {
      const hostileLog = {};
      Object.defineProperty(hostileLog, "log", {
        configurable: true,
        get() {
          throw new Error("log getter");
        },
      });
      expect(isLogRecordTransport(hostileLog)).toBe(false);

      const hostileWrite = {};
      Object.defineProperty(hostileWrite, "write", {
        configurable: true,
        get() {
          throw new Error("write getter");
        },
      });
      expect(isLogStringTransport(hostileWrite)).toBe(false);
      expect(
        isLogStringTransport({
          log(record: unknown) {
            void record;
          },
          write() {
            return undefined;
          },
        })
      ).toBe(false);

      const badId = {
        get id() {
          throw new Error("id getter");
        },
        write() {
          return undefined;
        },
      };
      expect(resolveTransportList([badId])).toEqual([badId]);
    });

    it("handles unusual context shapes and failing filters", () => {
      const logger = new MiniLogger("Ctx") as any;
      logger.context = "StringCtx";
      expect(logger.getContextSegments()).toEqual(["StringCtx"]);
      logger.context = 123;
      expect(logger.getContextSegments()).toEqual([]);

      expect(logger.resolveFilters({ filters: "invalid" })).toEqual([]);

      const config = {
        filters: [
          {
            filter() {
              throw new Error("filter failure");
            },
          },
          {
            filter() {
              return 42;
            },
          },
        ],
        redaction: {},
      };
      expect(logger.applyFilters("original", [], config)).toBe("original");

      const metaConfig = {
        filters: [
          {
            filter(_config: LoggingConfig, message: string) {
              return message;
            },
            filterMeta() {
              throw new Error("meta filter failure");
            },
          },
        ],
        redaction: {},
      };
      expect(logger.applyMetaFilters({ keep: true }, [], metaConfig)).toEqual({
        keep: true,
      });
    });

    it("serializes errors defensively and falls back for circular metadata", () => {
      const logger = new MiniLogger("Ctx") as any;
      const config = {
        ...DefaultLoggingConfig,
        filters: [],
      } as LoggingConfig;

      const unreadable = new Error("outer");
      Object.defineProperty(unreadable, "extra", {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error("extra getter");
        },
      });
      const serialized = logger.serializeError(unreadable, config, []);
      expect(serialized.extra).toBe("[Unreadable]");

      const proxyError = new Proxy(new Error("proxy"), {
        ownKeys() {
          throw new Error("ownKeys failure");
        },
      });
      const fromProxy = logger.serializeError(proxyError, config, []);
      expect(fromProxy).toBeInstanceOf(Error);
      expect(fromProxy.message).toBe("proxy");

      const readdingFilter = {
        filter(_config: LoggingConfig, message: string) {
          return message;
        },
        filterMeta() {
          const result: Record<string, unknown> = { safe: "ok" };
          Object.defineProperty(result, "__proto__", {
            value: "blocked",
            enumerable: true,
          });
          result.toJSON = "blocked";
          return result;
        },
      };
      const withExtras = new Error("with extras");
      Object.defineProperty(withExtras, "detail", {
        value: "present",
        enumerable: true,
      });
      const readded = logger.serializeError(
        withExtras,
        { ...DefaultLoggingConfig, filters: [readdingFilter] },
        []
      );
      expect(readded.safe).toBe("ok");
      expect(Object.prototype.hasOwnProperty.call(readded, "__proto__")).toBe(
        false
      );
      expect(Object.prototype.hasOwnProperty.call(readded, "toJSON")).toBe(
        false
      );

      const circular: any = {};
      circular.self = circular;
      expect(logger.formatMeta(circular)).toBe("[object Object]");
    });

    it("skips non-function transport lifecycle hooks and delegates static registration", async () => {
      const transport = {
        log() {
          return undefined;
        },
        flush: "not-a-function",
      };
      const logger = new MiniLogger("Ctx", {
        ...DefaultLoggingConfig,
        transports: [transport as any],
      });
      await logger.flush();
      expect(() => logger.close()).not.toThrow();

      expect(() => new (Logging as any)()).not.toThrow();

      const descriptor = {
        key: "custom-unit-key",
        render() {
          return "custom";
        },
      };
      Logging.register(descriptor);
      expect(logParameterRegistry.keys()).toContain("custom-unit-key");
      Logging.unregister("custom-unit-key");
      expect(logParameterRegistry.keys()).not.toContain("custom-unit-key");
    });

    it("returns original text when theme application throws", () => {
      const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
      Logging.setConfig({
        ...DefaultLoggingConfig,
        style: true,
      } as LoggingConfig);

      const theme = {
        ...DefaultTheme,
        message: { style: [{} as any] },
      };
      expect(
        Logging.theme("hello", "message", LogLevel.info, theme as any)
      ).toBe("hello");
      expect(errorSpy).toHaveBeenCalled();
    });

    it("accepts metadata as the second argument for silly and verbose", () => {
      const logger = new MiniLogger("Ctx") as any;
      const logSpy = jest.spyOn(logger, "log").mockImplementation(() => {});
      logger.silly("silly message", { traceId: "s1" });
      logger.verbose("verbose message", { traceId: "v1" });
      expect(logSpy).toHaveBeenCalledWith(
        LogLevel.silly,
        "silly message",
        undefined,
        { traceId: "s1" }
      );
      expect(logSpy).toHaveBeenCalledWith(
        LogLevel.verbose,
        "verbose message",
        undefined,
        { traceId: "v1" }
      );
    });
  });
});
