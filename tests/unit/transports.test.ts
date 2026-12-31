import {
  DefaultLoggingConfig,
  LogLevel,
  Logging,
  LoggingConfig,
  LoggingMode,
  MiniLogger,
  PatternFilter,
  RedactingFilter,
} from "../../src";

class ProbeLogger extends MiniLogger {
  build(...args: any[]): any {
    return (this as any).buildRecord(...args);
  }

  emitRecord(record: any): void {
    (this as any).emit(record);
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
  filters: [],
});

const configure = (overrides: Partial<LoggingConfig> = {}) =>
  Logging.setConfig({ ...baseConfig(), ...overrides } as LoggingConfig);

describe("MiniLogger transports (unit)", () => {
  beforeEach(() => configure());
  afterEach(() => {
    configure();
    jest.restoreAllMocks();
  });

  it("delivers the rendered string once to a string-only transport", () => {
    configure({ meta: true, filters: [] });
    const chunks: string[] = [];
    const transport = {
      write(chunk: string) {
        chunks.push(chunk);
      },
    };
    const logger = new MiniLogger("Ctx", { transports: [transport] });
    const logSpy = jest.spyOn(console, "log").mockImplementation();

    logger.info("hello", { userId: "u1" });

    expect(chunks).toEqual(['INFO Ctx - hello {"userId":"u1"}']);
    expect(logSpy).toHaveBeenCalledTimes(1);
  });

  it("delivers a normalized LogRecord once with live error, filtered meta and correlation id", () => {
    configure({
      meta: true,
      correlationId: "cid-1",
      filters: [
        new RedactingFilter(),
        new PatternFilter(/secret/g, "***"),
      ],
    });
    const records: any[] = [];
    const transport = {
      log(record: any) {
        records.push(record);
      },
    };
    const logger = new MiniLogger("Ctx", { transports: [transport] });
    const errorSpy = jest.spyOn(console, "error").mockImplementation();
    const error = new Error("boom") as Error & { code: number };
    error.code = 503;

    logger.error("my secret failed", error, {
      token: "secret-token",
      userId: "u1",
    });

    expect(records).toHaveLength(1);
    const record = records[0];
    expect(record.level).toBe(LogLevel.error);
    expect(record.message).toBe("my secret failed");
    expect(record.filteredMessage).toBe("my *** failed");
    expect(record.context).toEqual(["Ctx"]);
    expect(record.meta).toEqual({ token: "[REDACTED]", userId: "u1" });
    expect(record.error).toBe(error);
    expect(record.errorCode).toBe(503);
    expect(record.errorName).toBe("Error");
    expect(record.correlationId).toBe("cid-1");
    expect(record.config).toBeDefined();
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it("delivers action fields and redacted action meta to a record-aware transport", () => {
    configure({ meta: false, filters: [new RedactingFilter()] });
    const records: any[] = [];
    const transport = {
      log(record: any) {
        records.push(record);
      },
    };
    const logger = new MiniLogger("Ctx", { transports: [transport] });
    const logSpy = jest.spyOn(console, "log").mockImplementation();

    logger.action("user_login", 3001, {
      token: "secret-token",
      userId: "u1",
    });

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      action: "user_login",
      actionCode: 3001,
      context: ["Ctx"],
      meta: { token: "[REDACTED]", userId: "u1" },
    });
    expect(records[0].level).toBeUndefined();
    expect(logSpy).toHaveBeenCalledTimes(1);
  });

  it("dedupes transports by object identity and optional id", () => {
    const identityCalls: string[] = [];
    const first = {
      log() {
        identityCalls.push("first");
      },
    };
    const identityLogger = new MiniLogger("Ctx", {
      transports: [first, first],
    });
    jest.spyOn(console, "log").mockImplementation();
    identityLogger.info("hi");
    expect(identityCalls).toEqual(["first"]);

    const idCalls: string[] = [];
    const duplicateA = {
      id: "same",
      log() {
        idCalls.push("a");
      },
    };
    const duplicateB = {
      id: "same",
      log() {
        idCalls.push("b");
      },
    };
    const other = {
      id: "other",
      log() {
        idCalls.push("c");
      },
    };
    const idLogger = new MiniLogger("Ctx", {
      transports: [duplicateA, duplicateB, other],
    });
    idLogger.info("hi");
    expect(idCalls).toEqual(["a", "c"]);
  });

  it("isolates throwing log and write transports from the app", () => {
    const healthyRecord = { log: jest.fn() };
    const healthyWrite = { write: jest.fn() };
    const brokenRecord = {
      log() {
        throw new Error("record boom");
      },
    };
    const brokenWrite = {
      write() {
        throw new Error("write boom");
      },
    };
    const logger = new MiniLogger("Ctx", {
      transports: [
        brokenRecord,
        healthyRecord,
        brokenWrite,
        healthyWrite,
      ],
    });
    const logSpy = jest.spyOn(console, "log").mockImplementation();

    expect(() => logger.info("still here")).not.toThrow();
    expect(healthyRecord.log).toHaveBeenCalledTimes(1);
    expect(healthyWrite.write).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledTimes(1);
  });

  it("prevents infinite recursion from re-entrant record and string transports", () => {
    let recordCalls = 0;
    const recordTransport = {
      log() {
        recordCalls += 1;
        if (recordCalls < 10) recordLogger.info("again");
      },
    };
    const recordLogger = new MiniLogger("Ctx", {
      transports: [recordTransport],
    });
    const logSpy = jest.spyOn(console, "log").mockImplementation();
    expect(() => recordLogger.info("first")).not.toThrow();
    expect(recordCalls).toBe(1);

    let writeCalls = 0;
    const writeTransport = {
      write() {
        writeCalls += 1;
        if (writeCalls < 10) writeLogger.info("again");
      },
    };
    const writeLogger = new MiniLogger("Ctx", {
      transports: [writeTransport],
    });
    expect(() => writeLogger.info("first")).not.toThrow();
    expect(writeCalls).toBe(1);
    expect(logSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("delegates optional flush and close to every transport", async () => {
    const recordFlush = jest.fn(async () => undefined);
    const recordClose = jest.fn();
    const stringFlush = jest.fn(() => Promise.resolve());
    const stringClose = jest.fn();
    const recordTransport = {
      log: jest.fn(),
      flush: recordFlush,
      close: recordClose,
    };
    const stringTransport = {
      write: jest.fn(),
      flush: stringFlush,
      close: stringClose,
    };
    const logger = new MiniLogger("Ctx", {
      transports: [recordTransport, stringTransport],
    });

    await expect(logger.flush()).resolves.toBeUndefined();
    expect(recordFlush).toHaveBeenCalledTimes(1);
    expect(stringFlush).toHaveBeenCalledTimes(1);

    await new Promise<void>((resolve) => logger.flush(() => resolve()));
    expect(recordFlush).toHaveBeenCalledTimes(2);
    expect(stringFlush).toHaveBeenCalledTimes(2);

    logger.close();
    expect(recordClose).toHaveBeenCalledTimes(1);
    expect(stringClose).toHaveBeenCalledTimes(1);

    const throwingFlush = {
      log: jest.fn(),
      flush() {
        throw new Error("flush boom");
      },
    };
    const rejectingFlush = {
      log: jest.fn(),
      flush: () => Promise.reject(new Error("flush rejected")),
    };
    const brokenFlushLogger = new MiniLogger("Ctx", {
      transports: [throwingFlush, rejectingFlush],
    });
    await expect(brokenFlushLogger.flush()).resolves.toBeUndefined();
  });

  it("respects per-logger configuration snapshots for transport dispatch", () => {
    const globalFirst = jest.fn();
    const local = jest.fn();
    const globalSecond = jest.fn();
    configure({ transports: [{ log: globalFirst }] });
    const localLogger = new MiniLogger("Local", {
      transports: [{ log: local }],
    });
    const globalLogger = new MiniLogger("Global");
    jest.spyOn(console, "log").mockImplementation();

    localLogger.info("local");
    globalLogger.info("global");
    expect(local).toHaveBeenCalledTimes(1);
    expect(globalFirst).toHaveBeenCalledTimes(1);

    configure({ transports: [{ log: globalSecond }] });
    localLogger.info("local-2");
    globalLogger.info("global-2");
    expect(local).toHaveBeenCalledTimes(2);
    expect(globalFirst).toHaveBeenCalledTimes(1);
    expect(globalSecond).toHaveBeenCalledTimes(1);

    const firstTransport = jest.fn();
    const secondTransport = jest.fn();
    configure({ filters: [], transports: [{ log: firstTransport }] });
    const probe = new ProbeLogger("Snap", {
      transports: [{ log: firstTransport }],
    });
    const firstRecord = probe.build(LogLevel.info, "first");

    probe.setConfig({ transports: [{ log: secondTransport }] });
    probe.emitRecord(firstRecord);
    expect(firstTransport).toHaveBeenCalledTimes(1);
    expect(secondTransport).not.toHaveBeenCalled();

    const secondRecord = probe.build(LogLevel.info, "second");
    probe.emitRecord(secondRecord);
    expect(secondTransport).toHaveBeenCalledTimes(1);
  });
});
