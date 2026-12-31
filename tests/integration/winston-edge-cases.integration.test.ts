import {
  DefaultLoggingConfig,
  LogLevel,
  Logging,
  LoggingConfig,
  LoggingMode,
} from "../../src";
import { WinstonLogger } from "../../src/winston/winston";

type MockWinstonModule = {
  createLogger: jest.Mock;
  transports: { Console: jest.Mock };
  format: Record<string, any>;
  __logSpy: jest.Mock;
};

jest.mock("winston-transport", () => ({
  __esModule: true,
  default: class Transport {},
}));

jest.mock("winston", () => {
  const logSpy = jest.fn();
  const createLogger = jest.fn(() => ({ log: logSpy }));
  const Console = jest.fn(function Console(this: any) {
    this.type = "console";
  });
  const format: Record<string, any> = {};
  return {
    __esModule: true,
    default: {
      createLogger,
      transports: { Console },
      format,
    },
    createLogger,
    transports: { Console },
    format,
    __logSpy: logSpy,
  };
});

const getWinstonMock = () =>
  jest.requireMock("winston") as MockWinstonModule;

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

const makeDriver = (
  overrides: Record<string, any> = {},
  assignedLevel: string | undefined = "info"
) => {
  const driver: Record<string, any> = {
    level: assignedLevel,
    log: jest.fn(),
  };
  return Object.assign(driver, overrides) as any;
};

const FLUSH_THROW = Symbol("throw");
const makeLogGetterTransport = (readings: unknown[]) => {
  let index = 0;
  const transport: Record<string, any> = {};
  Object.defineProperty(transport, "log", {
    configurable: true,
    enumerable: true,
    get() {
      const next = readings[Math.min(index, readings.length - 1)];
      index += 1;
      if (next === FLUSH_THROW) throw new Error("log getter boom");
      return next;
    },
  });
  return transport;
};

describe("WinstonLogger edge cases (integration)", () => {
  beforeEach(() => {
    configure();
    const winstonMock = getWinstonMock();
    winstonMock.createLogger.mockClear();
    winstonMock.__logSpy.mockReset();
    winstonMock.transports.Console.mockClear();
    Object.keys(winstonMock.format).forEach(
      (key) => delete winstonMock.format[key]
    );
    winstonMock.format.printf = jest.fn((formatter: unknown) => formatter);
  });

  afterEach(() => {
    configure();
    jest.restoreAllMocks();
  });

  it("maps driver levels defensively", () => {
    const undefinedLevel = new WinstonLogger("Ctx", undefined, makeDriver({ level: undefined }));
    expect((undefinedLevel as any).config("level")).toBe(LogLevel.trace);

    const invalidLevel = new WinstonLogger("Ctx", undefined, makeDriver({}, "bogus"));
    expect((invalidLevel as any).config("level")).toBe(LogLevel.trace);

    const validLevel = new WinstonLogger("Ctx", undefined, makeDriver({}, "warn"));
    expect((validLevel as any).config("level")).toBe(LogLevel.warn);
  });

  it("filters malformed native transports and keeps healthy ones", () => {
    const winstonMock = getWinstonMock();
    const healthy = {
      log(_info: unknown, _cb?: () => void) {
        void _info;
        void _cb;
        return undefined;
      },
    };
    const nonCallableLog = { log: "not-a-function" };
    const throwingLog = {};
    Object.defineProperty(throwingLog, "log", {
      configurable: true,
      get() {
        throw new Error("log getter boom");
      },
    });
    const throwingWrite = {};
    Object.defineProperty(throwingWrite, "write", {
      configurable: true,
      get() {
        throw new Error("write getter boom");
      },
    });

    new WinstonLogger("Ctx", {
      transports: [
        null as any,
        "invalid" as any,
        nonCallableLog as any,
        throwingLog as any,
        throwingWrite as any,
        healthy as any,
      ],
    });
    const [{ transports }] = winstonMock.createLogger.mock.calls.at(-1) ?? [];
    expect(transports).toEqual([healthy]);
    expect(typeof healthy.log).toBe("function");
  });

  it("guards transports whose log descriptor degrades between validation and wrapping", () => {
    const winstonMock = getWinstonMock();
    const fn = function nativeLog(_info: unknown, _cb?: () => void) {
        void _info;
        void _cb;
      return undefined;
    };

    const throwingOnGuard = makeLogGetterTransport([fn, fn, FLUSH_THROW]);
    new WinstonLogger("Ctx", { transports: [throwingOnGuard as any] });
    let [{ transports }] = winstonMock.createLogger.mock.calls.at(-1) ?? [];
    expect(transports[0]).toBe(throwingOnGuard);

    const missingMethod = makeLogGetterTransport([fn, fn, undefined]);
    new WinstonLogger("Ctx", { transports: [missingMethod as any] });
    [{ transports }] = winstonMock.createLogger.mock.calls.at(-1) ?? [];
    expect(transports[0]).toBe(missingMethod);

    const throwsOnOriginal = makeLogGetterTransport([fn, fn, fn, FLUSH_THROW]);
    new WinstonLogger("Ctx", { transports: [throwsOnOriginal as any] });
    [{ transports }] = winstonMock.createLogger.mock.calls.at(-1) ?? [];
    expect(transports[0]).toBe(throwsOnOriginal);

    const originalNotFunction = makeLogGetterTransport([fn, fn, fn, 42]);
    new WinstonLogger("Ctx", { transports: [originalNotFunction as any] });
    [{ transports }] = winstonMock.createLogger.mock.calls.at(-1) ?? [];
    expect(transports[0]).toBe(originalNotFunction);
  });

  it("returns transports unchanged when the log property cannot be redefined", () => {
    const winstonMock = getWinstonMock();
    const original = function originalLog(_info: unknown, _cb?: () => void) {
        void _info;
        void _cb;
      return undefined;
    };
    const transport: Record<string, any> = {};
    Object.defineProperty(transport, "log", {
      value: original,
      writable: true,
      configurable: false,
    });
    new WinstonLogger("Ctx", { transports: [transport as any] });
    const [{ transports }] = winstonMock.createLogger.mock.calls.at(-1) ?? [];
    expect(transports[0]).toBe(transport);
    expect(transport.log).toBe(original);
  });

  it("does not wrap a transport that was already guarded", () => {
    const winstonMock = getWinstonMock();
    const transport = {
      log(_info: unknown, _cb?: () => void) {
        void _info;
        void _cb;
        return undefined;
      },
    };
    new WinstonLogger("Ctx", { transports: [transport as any] });
    const firstGuarded = transport.log;

    new WinstonLogger("Ctx", { transports: [transport as any] });
    const [{ transports }] = winstonMock.createLogger.mock.calls.at(-1) ?? [];
    expect(transports[0]).toBe(transport);
    expect(transport.log).toBe(firstGuarded);
  });

  it("guards write-style transports and settles callbacks at most once", () => {
    let writes = 0;
    const transport: Record<string, any> = {
      write(_info: unknown, cb?: () => void) {
        writes += 1;
        cb?.();
        cb?.();
      },
    };
    new WinstonLogger("Ctx", { transports: [transport as any] });
    const callback = jest.fn();
    transport.write({ level: "info" }, callback);
    expect(writes).toBe(1);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it("swallows transport throws and callback throws without leaking", () => {
    const throwingTransport: Record<string, any> = {
      log(_info: unknown, _cb?: () => void) {
        void _info;
        void _cb;
        throw new Error("transport boom");
      },
    };
    new WinstonLogger("Ctx", { transports: [throwingTransport as any] });
    expect(() => throwingTransport.log({ level: "info" })).not.toThrow();

    const callbackThrows: Record<string, any> = {
      log(_info: unknown, cb?: () => void) {
        void _info;
        void cb;
        throw new Error("transport boom with callback");
      },
    };
    new WinstonLogger("Ctx", { transports: [callbackThrows as any] });
    const callback = jest.fn(() => {
      throw new Error("callback boom");
    });
    expect(() =>
      callbackThrows.log({ level: "info" }, callback)
    ).not.toThrow();
    expect(callback).toHaveBeenCalledTimes(1);

    const callbackThenThrow: Record<string, any> = {
      log(_info: unknown, cb?: () => void) {
        cb?.();
        throw new Error("after callback boom");
      },
    };
    new WinstonLogger("Ctx", { transports: [callbackThenThrow as any] });
    const called = jest.fn();
    expect(() =>
      callbackThenThrow.log.call(null, { level: "info" }, called)
    ).not.toThrow();
    expect(called).toHaveBeenCalledTimes(1);
  });

  it("suppresses reentrant transport writes and settles the nested callback", () => {
    let calls = 0;
    const nestedCb = jest.fn();
    const transport: Record<string, any> = {
      log(_info: unknown, cb?: () => void) {
        calls += 1;
        if (calls === 1) {
          transport.log({ level: "info" }, nestedCb);
        }
        cb?.();
      },
    };
    new WinstonLogger("Ctx", { transports: [transport as any] });
    const outerCb = jest.fn();
    transport.log({ level: "info" }, outerCb);
    expect(calls).toBe(1);
    expect(nestedCb).toHaveBeenCalledTimes(1);
    expect(outerCb).toHaveBeenCalledTimes(1);
  });

  it("reports transport errors to safe listeners and ignores hostile emitters", () => {
    const withNoEmit: Record<string, any> = {
      log(_info: unknown, _cb?: () => void) {
        void _info;
        void _cb;
        throw new Error("boom no emit");
      },
    };
    new WinstonLogger("Ctx", { transports: [withNoEmit as any] });
    expect(() => withNoEmit.log({ level: "info" })).not.toThrow();

    const listenersThrow: Record<string, any> = {
      emit: jest.fn(),
      listeners() {
        throw new Error("listeners boom");
      },
      log(_info: unknown, _cb?: () => void) {
        void _info;
        void _cb;
        throw new Error("boom listeners");
      },
    };
    new WinstonLogger("Ctx", { transports: [listenersThrow as any] });
    expect(() => listenersThrow.log({ level: "info" })).not.toThrow();

    const autoHandler = () => {};
    const autoHandlerAlt = () => {};
    const readableFirst = function readableListener() {
      // unpipe( and removeListener("error")
      return "removeListener('error')";
    };
    const readableSecond = function onerror() {
      return "unpipe";
    };
    const namelessThrowing = new Proxy(function () {}, {
      get(target, prop) {
        if (prop === "name") throw new Error("name boom");
        return Reflect.get(target, prop);
      },
      apply() {
        return undefined;
      },
    });
    const throwingListener = () => {
      throw new Error("listener boom");
    };
    const goodListener = jest.fn();
    const withListeners: Record<string, any> = {
      __winstonerror: autoHandler,
      __winstonError: autoHandlerAlt,
      emit: jest.fn(),
      listeners() {
        return [
          null,
          autoHandler,
          autoHandlerAlt,
          readableFirst,
          readableSecond,
          namelessThrowing,
          throwingListener,
          goodListener,
        ];
      },
      log(_info: unknown, _cb?: () => void) {
        void _info;
        void _cb;
        throw new Error("boom listeners list");
      },
    };
    new WinstonLogger("Ctx", { transports: [withListeners as any] });
    expect(() => withListeners.log({ level: "info" })).not.toThrow();
    expect(goodListener).toHaveBeenCalledTimes(1);
    expect((goodListener.mock.calls[0][0] as Error).message).toBe(
      "boom listeners list"
    );

    const emitOnly: Record<string, any> = {
      emit: jest.fn(),
      listenerCount: () => 1,
      log(_info: unknown, _cb?: () => void) {
        void _info;
        void _cb;
        throw new Error("boom emit only");
      },
    };
    new WinstonLogger("Ctx", { transports: [emitOnly as any] });
    expect(() => emitOnly.log({ level: "info" })).not.toThrow();
    expect(emitOnly.emit).toHaveBeenCalledTimes(1);

    const parent = {
      emit: jest.fn(),
      listenerCount: () => 1,
    };
    const withParent: Record<string, any> = {
      emit: jest.fn(),
      listeners: () => [],
      parent,
      log(_info: unknown, _cb?: () => void) {
        void _info;
        void _cb;
        throw new Error("boom parent");
      },
    };
    new WinstonLogger("Ctx", { transports: [withParent as any] });
    expect(() => withParent.log({ level: "info" })).not.toThrow();
    expect(parent.emit).toHaveBeenCalledTimes(1);

    const throwingParent = {
      emit: jest.fn(() => {
        throw new Error("parent emit boom");
      }),
      listenerCount: () => 1,
    };
    const withThrowingParent: Record<string, any> = {
      emit: jest.fn(),
      listeners: () => [],
      parent: throwingParent,
      log(_info: unknown, _cb?: () => void) {
        void _info;
        void _cb;
        throw new Error("boom throwing parent");
      },
    };
    new WinstonLogger("Ctx", { transports: [withThrowingParent as any] });
    expect(() => withThrowingParent.log({ level: "info" })).not.toThrow();

    const hostileParentGetter: Record<string, any> = {
      log(_info: unknown, _cb?: () => void) {
        void _info;
        void _cb;
        throw new Error("boom parent getter");
      },
    };
    Object.defineProperty(hostileParentGetter, "parent", {
      configurable: true,
      get() {
        throw new Error("parent getter boom");
      },
    });
    new WinstonLogger("Ctx", {
      transports: [hostileParentGetter as any],
    });
    expect(() => hostileParentGetter.log({ level: "info" })).not.toThrow();
  });

  it("builds JSON formats with available winston format helpers", () => {
    const winstonMock = getWinstonMock();
    const format = winstonMock.format;
    format.errors = jest.fn((options: unknown) => ({ errors: options }));
    format.timestamp = jest.fn(() => ({ timestamp: true }));
    format.json = jest.fn((options: unknown) => ({ json: options }));
    format.combine = jest.fn((...parts: unknown[]) => ({ combine: parts }));

    new WinstonLogger("Ctx", {
      format: LoggingMode.JSON,
      timestamp: true,
    });
    const [config] = winstonMock.createLogger.mock.calls.at(-1) ?? [];
    expect(format.errors).toHaveBeenCalledWith({ stack: true });
    expect(format.timestamp).toHaveBeenCalledTimes(1);
    expect(format.json).toHaveBeenCalledWith({ maximumDepth: 1000 });
    expect(format.combine).toHaveBeenCalledTimes(1);
    expect(config.format).toEqual({
      combine: [
        { errors: { stack: true } },
        { timestamp: true },
        { json: { maximumDepth: 1000 } },
      ],
    });

    Object.keys(format).forEach((key) => delete format[key]);
    new WinstonLogger("Ctx", { format: LoggingMode.JSON, timestamp: false });
    const [minimal] = winstonMock.createLogger.mock.calls.at(-1) ?? [];
    expect(minimal.format).toEqual([]);
  });

  it("emits JSON correlation, context, action and error fields", () => {
    configure({
      format: LoggingMode.JSON,
      correlationId: "corr-7",
      contextSeparator: "",
    });
    const winstonMock = getWinstonMock();
    const logger = new WinstonLogger("Ctx");
    const child = logger.for("Child");

    child.info("json message");
    let entry = winstonMock.__logSpy.mock.calls.at(-1)?.[0];
    expect(entry).toMatchObject({
      level: "info",
      message: "json message",
      context: "Ctx.Child",
      correlationId: "corr-7",
    });

    child.action("purchase");
    entry = winstonMock.__logSpy.mock.calls.at(-1)?.[0];
    expect(entry).toMatchObject({ action: "purchase" });
    expect(entry.actionCode).toBeUndefined();

    child.action("purchase", 7);
    entry = winstonMock.__logSpy.mock.calls.at(-1)?.[0];
    expect(entry).toMatchObject({ action: "purchase", actionCode: 7 });

    const nameless = new Error("failure");
    nameless.name = "";
    Object.defineProperty(nameless, "code", {
      value: 500,
      enumerable: true,
    });
    child.error("error message", nameless);
    entry = winstonMock.__logSpy.mock.calls.at(-1)?.[0];
    expect(entry).toMatchObject({ errorCode: 500 });
    expect(entry.errorName).toBeUndefined();
    expect(typeof entry.stack).toBe("string");

    configure({ format: LoggingMode.RAW });
    const rawLogger = new WinstonLogger("Ctx");
    rawLogger.action("raw_action", 9);
    entry = winstonMock.__logSpy.mock.calls.at(-1)?.[0];
    expect(entry).toMatchObject({ action: "raw_action", actionCode: 9 });
    rawLogger.action("raw_action_uncoded");
    entry = winstonMock.__logSpy.mock.calls.at(-1)?.[0];
    expect(entry).toMatchObject({ action: "raw_action_uncoded" });
    expect(entry.actionCode).toBeUndefined();
  });

  it("swallows errors thrown by the underlying winston logger", () => {
    const winstonMock = getWinstonMock();
    winstonMock.__logSpy.mockImplementation(() => {
      throw new Error("winston log boom");
    });
    const logger = new WinstonLogger("Ctx");
    expect(() => logger.info("safe")).not.toThrow();
  });

  it("handles child bindings, drivers without child and failing filters", () => {
    const logger = new WinstonLogger("Parent");
    expect((logger.child() as any).context).toEqual(["Parent"]);
    expect((logger.child({ name: "Named" }) as any).context).toEqual([
      "Parent",
      "Named",
    ]);
    expect((logger.child({ unbound: true }) as any).context).toEqual([
      "Parent",
    ]);

    const driver = makeDriver({
      child: jest.fn(() => ({ log: jest.fn() })),
    });
    const driverLogger = new WinstonLogger("Root", undefined, driver);
    const driverChild = driverLogger.child({ name: "Nested" });
    expect(driver.child).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Nested" })
    );
    expect((driverChild as any).context).toEqual(["Root", "Nested"]);

    const filteringLogger = new WinstonLogger("Filtered");
    (filteringLogger as any).applyMetaFilters = () => {
      throw new Error("meta filter boom");
    };
    const safeChild = filteringLogger.child({ name: "secret" });
    expect((safeChild as any).context).toEqual(["Filtered"]);
  });

  it("flushes driver callbacks and promises while guarding throwers", async () => {
    const settle = async (logger: WinstonLogger) => {
      await Promise.resolve(logger.flush());
    };

    const noFlush = makeDriver();
    await expect(
      settle(new WinstonLogger("Ctx", undefined, noFlush))
    ).resolves.toBeUndefined();

    const rejectingPromise = makeDriver({
      flush: () => Promise.reject(new Error("promise flush rejected")),
    });
    await expect(
      settle(new WinstonLogger("Ctx", undefined, rejectingPromise))
    ).rejects.toThrow("promise flush rejected");

    const resolvingPromise = makeDriver({
      flush: () => Promise.resolve(),
    });
    await expect(
      settle(new WinstonLogger("Ctx", undefined, resolvingPromise))
    ).resolves.toBeUndefined();

    const doubleCallback = makeDriver({
      flush(cb: (err?: Error) => void) {
        cb();
        cb();
      },
    });
    await expect(
      settle(new WinstonLogger("Ctx", undefined, doubleCallback))
    ).resolves.toBeUndefined();

    const errorCallback = makeDriver({
      flush(cb: (err?: Error) => void) {
        cb(new Error("callback flush error"));
      },
    });
    await expect(
      settle(new WinstonLogger("Ctx", undefined, errorCallback))
    ).rejects.toThrow("callback flush error");

    const successfulCallback = makeDriver({
      flush(cb: (err?: Error) => void) {
        cb();
      },
    });
    await expect(
      settle(new WinstonLogger("Ctx", undefined, successfulCallback))
    ).resolves.toBeUndefined();

    const nullResultWithCallback = makeDriver({
      flush(cb: (err?: Error) => void) {
        cb();
        return null;
      },
    });
    await expect(
      settle(new WinstonLogger("Ctx", undefined, nullResultWithCallback))
    ).resolves.toBeUndefined();

    const nonThenableWithCallback = makeDriver({
      flush(cb: (err?: Error) => void) {
        cb();
        return {};
      },
    });
    await expect(
      settle(new WinstonLogger("Ctx", undefined, nonThenableWithCallback))
    ).resolves.toBeUndefined();

    const nullResult = makeDriver({
      flush() {
        return null;
      },
    });
    await expect(
      settle(new WinstonLogger("Ctx", undefined, nullResult))
    ).resolves.toBeUndefined();

    const nonThenable = makeDriver({
      flush() {
        return {};
      },
    });
    await expect(
      settle(new WinstonLogger("Ctx", undefined, nonThenable))
    ).resolves.toBeUndefined();

    const syncThrow = makeDriver({
      flush() {
        throw new Error("sync flush rejected");
      },
    });
    await expect(
      settle(new WinstonLogger("Ctx", undefined, syncThrow))
    ).rejects.toThrow("sync flush rejected");

    const getterThrow = makeDriver();
    Object.defineProperty(getterThrow, "flush", {
      configurable: true,
      get() {
        throw new Error("flush getter boom");
      },
    });
    await expect(
      settle(new WinstonLogger("Ctx", undefined, getterThrow))
    ).rejects.toThrow("flush getter boom");

    const callbackSuccess = makeDriver({
      flush(cb: (err?: Error) => void) {
        cb();
      },
    });
    await new Promise<void>((resolve, reject) => {
      const result = new WinstonLogger(
        "Ctx",
        undefined,
        callbackSuccess
      ).flush((err?: Error) => {
        try {
          expect(err).toBeUndefined();
          resolve();
        } catch (error) {
          reject(error);
        }
      });
      expect(result).toBeUndefined();
    });

    const callbackFailure = makeDriver({
      flush(cb: (err?: Error) => void) {
        cb(new Error("callback error"));
      },
    });
    await new Promise<void>((resolve, reject) => {
      new WinstonLogger("Ctx", undefined, callbackFailure).flush(
        (err?: Error) => {
          try {
            expect(err?.message).toBe("callback error");
            resolve();
          } catch (error) {
            reject(error);
          }
        }
      );
    });
  });

  it("closes winston drivers defensively", () => {
    const close = jest.fn();
    const withClose = makeDriver({ close });
    new WinstonLogger("Ctx", undefined, withClose).close();
    expect(close).toHaveBeenCalledTimes(1);

    expect(() =>
      new WinstonLogger("Ctx", undefined, makeDriver()).close()
    ).not.toThrow();

    const throwingClose = makeDriver({
      close() {
        throw new Error("close boom");
      },
    });
    expect(() =>
      new WinstonLogger("Ctx", undefined, throwingClose).close()
    ).not.toThrow();

    const getterThrowing = makeDriver();
    Object.defineProperty(getterThrowing, "close", {
      configurable: true,
      get() {
        throw new Error("close getter boom");
      },
    });
    expect(() =>
      new WinstonLogger("Ctx", undefined, getterThrowing).close()
    ).not.toThrow();
  });
});
