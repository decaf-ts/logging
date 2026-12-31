import {
  DefaultLoggingConfig,
  LogLevel,
  Logging,
  LoggingConfig,
  LoggingMode,
} from "../../src";
import type { DestinationStream, Logger as PinoBaseLogger } from "pino";
import { PinoLogger } from "../../src/pino/pino";

type MockPino = Record<string, any>;

const createPinoInstance = (): MockPino => {
  const instance: MockPino = {
    level: "info",
    benchmark: jest.fn(),
    fatal: jest.fn(),
    critical: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
    verbose: jest.fn(),
    debug: jest.fn(),
    trace: jest.fn(),
    silly: jest.fn(),
    log: jest.fn(),
  };
  instance.child = jest.fn(() => createPinoInstance());
  return instance;
};

jest.mock("pino", () => {
  const instances: MockPino[] = [];
  const factory = jest.fn((options?: unknown, destination?: unknown) => {
    const instance = createPinoInstance();
    instance.__options = options || {};
    instance.__destination = destination;
    instances.push(instance);
    return instance;
  });
  (factory as any).__instances = instances;
  const multistream = jest.fn((targets: Array<{ stream: any }>) => ({
    write: jest.fn((msg: string) =>
      targets.forEach((target) => target.stream.write(msg))
    ),
  }));
  return { __esModule: true, default: factory, multistream };
});

const getFactory = () => jest.requireMock("pino").default as jest.Mock;
const getInstances = () => (getFactory() as any).__instances as MockPino[];
const getLastDestination = () =>
  getFactory().mock.calls.at(-1)?.[1] as DestinationStream & Record<string, any>;

const configure = (overrides: Partial<LoggingConfig> = {}) =>
  Logging.setConfig({
    ...DefaultLoggingConfig,
    env: "test",
    level: LogLevel.trace,
    style: false,
    timestamp: false,
    meta: true,
    format: LoggingMode.RAW,
    filters: undefined,
    ...overrides,
  } as LoggingConfig);

const buildDriver = (overrides: Record<string, any> = {}): PinoBaseLogger => {
  const driver: MockPino = {
    level: "info",
    benchmark: jest.fn(),
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    verbose: jest.fn(),
    debug: jest.fn(),
    trace: jest.fn(),
    fatal: jest.fn(),
    critical: jest.fn(),
    silly: jest.fn(),
    log: jest.fn(),
    child: jest.fn(() => createPinoInstance()),
  };
  return Object.assign(driver, overrides) as unknown as PinoBaseLogger;
};

describe("PinoLogger edge cases (integration)", () => {
  beforeEach(() => {
    configure();
    const factory = getFactory();
    factory.mockClear();
    getInstances().length = 0;
  });

  afterEach(() => {
    configure();
    jest.restoreAllMocks();
  });

  it("drops non-object and unreadable transports while keeping valid destinations", () => {
    const fn = function notATransport() {};
    const throwingWrite = {};
    Object.defineProperty(throwingWrite, "write", {
      configurable: true,
      get() {
        throw new Error("write getter boom");
      },
    });
    const valid: DestinationStream = {
      write: jest.fn(),
    } as unknown as DestinationStream;

    new PinoLogger("Ctx", {
      transports: [fn as any, throwingWrite as any, valid],
    });
    const destination = getLastDestination();
    expect(destination).toBeDefined();
    destination.write("line");
    expect(valid.write).toHaveBeenCalledWith("line");
  });

  it("keeps non-configurable non-writable write streams unwrapped", () => {
    const write = jest.fn();
    const stream: Record<string, unknown> = {};
    Object.defineProperty(stream, "write", {
      value: write,
      writable: false,
      configurable: false,
    });
    new PinoLogger("Ctx", { transports: [stream as any] });
    const destination = getLastDestination();
    expect(destination).toBe(stream);
    destination.write("direct");
    expect(write).toHaveBeenCalledWith("direct");
  });

  it("gracefully skips streams whose write descriptor degrades during guarding", () => {
    let reads = 0;
    const degrading = {};
    Object.defineProperty(degrading, "write", {
      configurable: true,
      get() {
        reads += 1;
        return reads === 1 ? jest.fn() : undefined;
      },
    });
    new PinoLogger("Ctx", { transports: [degrading as any] });
    expect(getLastDestination()).toBe(degrading);

    let throwingReads = 0;
    const throwing = {};
    Object.defineProperty(throwing, "write", {
      configurable: true,
      get() {
        throwingReads += 1;
        if (throwingReads === 1) return jest.fn();
        throw new Error("second read boom");
      },
    });
    new PinoLogger("Ctx", { transports: [throwing as any] });
    expect(getLastDestination()).toBe(throwing);
  });

  it("suppresses reentrant writes and exposes constructor on guarded destinations", () => {
    const holder: { destination?: any } = {};
    let writes = 0;
    const sink: any = {
      write() {
        writes += 1;
        if (writes === 1) holder.destination.write("nested");
      },
    };
    new PinoLogger("Ctx", { transports: [sink] });
    holder.destination = getLastDestination();
    holder.destination.write("outer");
    expect(writes).toBe(1);
    expect(holder.destination.constructor).toBe(Object);
  });

  it("notifies safe listener configurations and swallows unsafe error emitters", () => {
    const throwingEmit: any = {
      write() {
        throw new Error("write boom");
      },
      listenerCount: () => 1,
      emit() {
        throw new Error("emit boom");
      },
    };
    new PinoLogger("Ctx", { transports: [throwingEmit] });
    expect(() => getLastDestination().write("x")).not.toThrow();

    const noListenerCount: any = {
      write() {
        throw new Error("write boom");
      },
      emit: jest.fn(),
    };
    new PinoLogger("Ctx", { transports: [noListenerCount] });
    expect(() => getLastDestination().write("x")).not.toThrow();
    expect(noListenerCount.emit).not.toHaveBeenCalled();
  });

  it("flushes multistream destinations across callback, promise, sync and error forms", async () => {
    const throwingGetter: any = {
      write: jest.fn(),
    };
    Object.defineProperty(throwingGetter, "flush", {
      configurable: true,
      get() {
        throw "getter-string-error";
      },
    });
    const callbackThenReject: any = {
      write: jest.fn(),
      flush(cb: (err?: unknown) => void) {
        cb();
        cb();
        return Promise.reject("callback-promise-error");
      },
    };
    const promiseReject: any = {
      write: jest.fn(),
      flush() {
        return Promise.reject("string rejection");
      },
    };
    const synchronous: any = {
      write: jest.fn(),
      flush() {
        return undefined;
      },
    };
    const promiseResolve: any = {
      write: jest.fn(),
      flush() {
        return Promise.resolve();
      },
    };
    const nonFunctionFlush: any = {
      write: jest.fn(),
      flush: 42,
    };
    const nullReturn: any = {
      write: jest.fn(),
      flush() {
        return null;
      },
    };
    const nonThenableObject: any = {
      write: jest.fn(),
      flush() {
        return {};
      },
    };
    const throwsSync: any = {
      write: jest.fn(),
      flush() {
        throw new Error("sync flush error");
      },
    };
    const callbackPromiseResolve: any = {
      write: jest.fn(),
      flush(cb: (err?: unknown) => void) {
        void cb;
        return Promise.resolve();
      },
    };
    const callbackPromiseReject: any = {
      write: jest.fn(),
      flush(cb: (err?: unknown) => void) {
        void cb;
        return Promise.reject(new Error("callback promise reject"));
      },
    };
    const callbackNull: any = {
      write: jest.fn(),
      flush(cb: (err?: unknown) => void) {
        cb();
        return null;
      },
    };
    const callbackNonThenable: any = {
      write: jest.fn(),
      flush(cb: (err?: unknown) => void) {
        cb();
        return {};
      },
    };

    new PinoLogger("Ctx", {
      transports: [
        throwingGetter,
        callbackThenReject,
        promiseReject,
        synchronous,
        promiseResolve,
        nonFunctionFlush,
        nullReturn,
        nonThenableObject,
        throwsSync,
        callbackPromiseResolve,
        callbackPromiseReject,
        callbackNull,
        callbackNonThenable,
      ],
    });
    const destination = getLastDestination();
    expect(typeof destination.flush).toBe("function");

    await new Promise<void>((resolve, reject) => {
      destination.flush((err?: Error) => {
        try {
          expect(err).toBeInstanceOf(Error);
          expect(err?.message).toBe("getter-string-error");
          resolve();
        } catch (error) {
          reject(error);
        }
      });
    });

    new PinoLogger("Ctx", {
      transports: [synchronous, promiseResolve],
    });
    const noCallbackDestination = getLastDestination();
    noCallbackDestination.flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it("handles JSON payload metadata, correlation ids and context separator fallback", () => {
    configure({
      format: LoggingMode.JSON,
      correlationId: "corr-1",
      contextSeparator: "",
    });
    const logger = new PinoLogger("Ctx");
    const child = logger.for("Child");
    const childPino = (child as any).pino as MockPino;
    child.info("json payload");
    expect(childPino.info).toHaveBeenCalledWith(
      expect.objectContaining({
        correlationId: "corr-1",
        context: "Ctx.Child",
      }),
      "json payload"
    );
  });

  it("emits actions without codes in JSON and RAW modes", () => {
    configure({ format: LoggingMode.JSON });
    const jsonLogger = new PinoLogger("Ctx");
    const jsonPino = (jsonLogger as any).pino as MockPino;
    jsonLogger.action("user_login", { userId: "u1" });
    expect(jsonPino.benchmark).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "user_login",
        userId: "u1",
        context: "Ctx",
      }),
      "user_login"
    );
    jsonLogger.action("coded", 42);
    expect(jsonPino.benchmark).toHaveBeenCalledWith(
      expect.objectContaining({ action: "coded", actionCode: 42 }),
      "coded"
    );

    configure({ format: LoggingMode.RAW });
    const rawLogger = new PinoLogger("Ctx");
    const rawPino = (rawLogger as any).pino as MockPino;
    rawLogger.action("user_login");
    expect(rawPino.benchmark).toHaveBeenCalledWith(
      expect.objectContaining({ action: "user_login" }),
      expect.any(String)
    );
  });

  it("handles callPino fallbacks and isolates throwing pino methods", () => {
    const noFallback = buildDriver({ info: undefined, log: undefined });
    const noFallbackLogger = new PinoLogger(
      "Ctx",
      undefined,
      noFallback
    );
    expect(() => noFallbackLogger.info("ignored")).not.toThrow();

    configure({ format: LoggingMode.JSON });
    const logSpy = jest.fn();
    const fallback = buildDriver({ info: undefined, log: logSpy });
    const fallbackLogger = new PinoLogger("Ctx", undefined, fallback);
    fallbackLogger.info("fallback message");
    expect(logSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "info",
        msg: "fallback message",
        context: "Ctx",
      })
    );

    const throwing = buildDriver({
      info: jest.fn(() => {
        throw new Error("pino method boom");
      }),
    });
    const throwingLogger = new PinoLogger("Ctx", undefined, throwing);
    expect(() => throwingLogger.info("does not throw")).not.toThrow();
  });

  it("resolves for() inputs for classes, instances, functions and config-only calls", () => {
    class Named {}
    function namedFn() {}
    const logger = new PinoLogger("Ctx");

    expect((logger.for(Named) as any).context).toEqual(["Ctx", "Named"]);
    expect((logger.for(new Named()) as any).context).toEqual(["Ctx", "Named"]);
    expect((logger.for(namedFn) as any).context).toEqual(["Ctx", "namedFn"]);

    const configOnly = logger.for({ verbose: 7 } as any);
    expect((configOnly as any).context).toEqual(["Ctx"]);
    expect((configOnly as any).config("verbose")).toBe(7);

    const sameContext = logger.for(undefined as any);
    expect((sameContext as any).context).toEqual(["Ctx"]);

    const sameContextWithConfig = logger.for(undefined as any, {
      verbose: 3,
    });
    expect((sameContextWithConfig as any).context).toEqual(["Ctx"]);
    expect((sameContextWithConfig as any).config("verbose")).toBe(3);

    const configuredChild = logger.for("Child", { verbose: 4 });
    expect((configuredChild as any).context).toEqual(["Ctx", "Child"]);
    expect((configuredChild as any).config("verbose")).toBe(4);
  });

  it("uses parent pino when for() has no child factory on the driver", () => {
    const driver = buildDriver({ child: undefined });
    const logger = new PinoLogger("Ctx", undefined, driver);
    const child = logger.for("Child");
    expect(child).toBeInstanceOf(PinoLogger);
    expect((child as any).context).toEqual(["Ctx", "Child"]);
    expect((child as any).pino).toBe(driver);
  });

  it("handles child() defaults, name fallback and failing metadata filters", () => {
    const logger = new PinoLogger("Ctx");
    const defaultChild = logger.child();
    expect((defaultChild as any).context).toEqual(["Ctx"]);

    const namedChild = logger.child({ name: "Named" });
    expect((namedChild as any).context).toEqual(["Ctx", "Named"]);

    configure({ contextSeparator: "" });
    const emptySeparatorChild = logger.child({});
    expect((emptySeparatorChild as any).context).toEqual(["Ctx"]);

    const filteredLogger = new PinoLogger("Parent");
    (filteredLogger as any).applyMetaFilters = () => {
      throw new Error("filter failure");
    };
    const fallbackChild = filteredLogger.child({ context: "secret" });
    expect((fallbackChild as any).context).toEqual(["Parent"]);
  });

  it("flushes driver callbacks and promises while guarding throwers", async () => {
    const settle = async (logger: PinoLogger) => {
      await Promise.resolve(logger.flush());
    };

    const rejectingPromise = buildDriver({
      flush: () => Promise.reject(new Error("promise flush rejected")),
    });
    await expect(settle(new PinoLogger("Ctx", undefined, rejectingPromise))).rejects.toThrow(
      "promise flush rejected"
    );

    const resolvingPromise = buildDriver({
      flush: () => Promise.resolve(),
    });
    await expect(
      settle(new PinoLogger("Ctx", undefined, resolvingPromise))
    ).resolves.toBeUndefined();

    const doubleCallback = buildDriver({
      flush(cb: (err?: Error) => void) {
        cb();
        cb();
      },
    });
    await expect(
      settle(new PinoLogger("Ctx", undefined, doubleCallback))
    ).resolves.toBeUndefined();

    const syncThrow = buildDriver({
      flush() {
        throw new Error("sync flush rejected");
      },
    });
    await expect(settle(new PinoLogger("Ctx", undefined, syncThrow))).rejects.toThrow(
      "sync flush rejected"
    );

    const zeroArity = buildDriver({ flush: jest.fn() });
    await expect(
      settle(new PinoLogger("Ctx", undefined, zeroArity))
    ).resolves.toBeUndefined();

    const getterThrow = buildDriver();
    Object.defineProperty(getterThrow, "flush", {
      configurable: true,
      get() {
        throw new Error("flush getter boom");
      },
    });
    await expect(settle(new PinoLogger("Ctx", undefined, getterThrow))).rejects.toThrow(
      "flush getter boom"
    );

    const callbackSuccess = buildDriver({
      flush(cb: (err?: Error) => void) {
        cb();
      },
    });
    await new Promise<void>((resolve, reject) => {
      const result = new PinoLogger("Ctx", undefined, callbackSuccess).flush(
        (err?: Error) => {
          try {
            expect(err).toBeUndefined();
            resolve();
          } catch (error) {
            reject(error);
          }
        }
      );
      expect(result).toBeUndefined();
    });

    const callbackFailure = buildDriver({
      flush(cb: (err?: Error) => void) {
        cb(new Error("callback flush error"));
      },
    });
    await new Promise<void>((resolve, reject) => {
      new PinoLogger("Ctx", undefined, callbackFailure).flush((err?: Error) => {
        try {
          expect(err?.message).toBe("callback flush error");
          resolve();
        } catch (error) {
          reject(error);
        }
      });
    });
  });

  it("closes pino drivers defensively", () => {
    const close = jest.fn();
    const withClose = buildDriver({ close });
    new PinoLogger("Ctx", undefined, withClose).close();
    expect(close).toHaveBeenCalledTimes(1);

    expect(() =>
      new PinoLogger("Ctx", undefined, buildDriver()).close()
    ).not.toThrow();

    const throwingClose = buildDriver({
      close() {
        throw new Error("close boom");
      },
    });
    expect(() =>
      new PinoLogger("Ctx", undefined, throwingClose).close()
    ).not.toThrow();

    const getterThrowing = buildDriver();
    Object.defineProperty(getterThrowing, "close", {
      configurable: true,
      get() {
        throw new Error("close getter boom");
      },
    });
    expect(() =>
      new PinoLogger("Ctx", undefined, getterThrowing).close()
    ).not.toThrow();
  });
});
