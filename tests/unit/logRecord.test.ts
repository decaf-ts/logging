import {
  DefaultLoggingConfig,
  LogLevel,
  Logging,
  LoggingConfig,
  LoggingMode,
  MiniLogger,
  PatternFilter,
} from "../../src";

class ProbeLogger extends MiniLogger {
  build(...args: any[]): any {
    return (this as any).buildRecord(...args);
  }

  render(record: any): string {
    return (this as any).renderRecord(record);
  }

  emitRecord(record: any): void {
    (this as any).emit(record);
  }

  createLogLegacy(...args: any[]): string {
    return (this as any).createLog(...args);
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

describe("MiniLogger buildRecord/renderRecord/emit seam", () => {
  beforeEach(() => configure());
  afterEach(() => jest.restoreAllMocks());

  it("normalizes message, context, level and meta into a LogRecord", () => {
    configure({ meta: true });
    const logger = new ProbeLogger("Ctx");
    const record = logger.build(
      LogLevel.info,
      "hello",
      undefined,
      { userId: "u1" }
    );

    expect(record.level).toBe(LogLevel.info);
    expect(record.message).toBe("hello");
    expect(record.filteredMessage).toBe("hello");
    expect(record.context).toEqual(["Ctx"]);
    expect(record.meta).toEqual({ userId: "u1" });
    expect(record.metaString).toBe('{"userId":"u1"}');
    expect(record.config).toBeDefined();
    expect(record.timestamp).toBeUndefined();
  });

  it("captures a decaf timestamp only when configured", () => {
    configure({ timestamp: true });
    const logger = new ProbeLogger("Ctx");
    const record = logger.build(LogLevel.info, "hello");
    expect(record.timestamp).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
    );
  });

  it("retains the real Error plus code, name and stack", () => {
    const logger = new ProbeLogger("Ctx");
    const error = new Error("boom") as Error & { code: number };
    error.code = 500;

    const record = logger.build(LogLevel.error, "failed", error);

    expect(record.error).toBe(error);
    expect(record.errorCode).toBe(500);
    expect(record.errorName).toBe("Error");
    expect(record.stack).toContain("failed - Stack trace:");
    expect(record.stackLabel).toBe("failed");
  });

  it("always keeps action meta and carries no message", () => {
    configure({ meta: false });
    const logger = new ProbeLogger("Ctx");
    const record = logger.build(
      undefined,
      "",
      undefined,
      { userId: "u1" },
      "user_login",
      3001
    );

    expect(record.action).toBe("user_login");
    expect(record.actionCode).toBe(3001);
    expect(record.meta).toEqual({ userId: "u1" });
    expect(record.message).toBe("");
  });

  it("drops meta at build time when meta display is off for ordinary logs", () => {
    configure({ meta: false });
    const logger = new ProbeLogger("Ctx");
    const record = logger.build(
      LogLevel.info,
      "msg",
      undefined,
      { userId: "u1" }
    );
    expect(record.meta).toBeUndefined();
    expect(record.metaString).toBeUndefined();
  });

  it("applies filters to both the message and meta payload", () => {
    configure({ filters: [new PatternFilter(/secret/g, "***")], meta: true });
    const logger = new ProbeLogger("Ctx");
    const record = logger.build(
      LogLevel.info,
      "my secret",
      undefined,
      { token: "secret" }
    );
    expect(record.filteredMessage).toBe("my ***");
    expect(record.metaString).toBe('{"token":"***"}');
  });

  it("renders the record identically to the legacy createLog entry point", () => {
    configure({ meta: true });
    const logger = new ProbeLogger("Ctx");
    const args = [LogLevel.info, "hello", undefined, { userId: "u1" }];
    const record = logger.build(...args);
    expect(logger.render(record)).toBe(logger.createLogLegacy(...args));
    expect(logger.render(record)).toBe('INFO Ctx - hello {"userId":"u1"}');
  });

  it("renders raw and json output from the same record", () => {
    const logger = new ProbeLogger("Ctx");
    const record = logger.build(LogLevel.info, "hello");
    expect(logger.render(record)).toBe("INFO Ctx - hello");

    configure({ format: LoggingMode.JSON });
    const jsonLogger = new ProbeLogger("Ctx");
    const jsonRecord = jsonLogger.build(LogLevel.info, "hello");
    expect(jsonLogger.render(jsonRecord)).toBe(
      '{"level":"INFO","context":"Ctx","separator":"-","message":"hello"}'
    );
  });

  it("emits actions through console.log and errors through console.error", () => {
    const logger = new ProbeLogger("Ctx");
    const logSpy = jest.spyOn(console, "log").mockImplementation();
    const errorSpy = jest.spyOn(console, "error").mockImplementation();

    logger.emitRecord(
      logger.build(undefined, "", undefined, { a: 1 }, "evt", 7)
    );
    logger.emitRecord(logger.build(LogLevel.error, "boom"));

    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy.mock.calls[0][0]).toBe('evt - 7 Ctx - {"a":1}');
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0][0]).toBe("ERROR Ctx - boom");
  });
});
