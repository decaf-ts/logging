import * as winston from "winston";
import Transport from "winston-transport";
import {
  DefaultLoggingConfig,
  LogLevel,
  Logging,
  LoggingConfig,
  LoggingMode,
} from "../../src";
import {
  WinstonFactory,
  WinstonLogger,
} from "../../src/winston/winston";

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

class MemoryTransport extends Transport {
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
  filters: [],
});

const configure = (overrides: Partial<LoggingConfig> = {}) =>
  Logging.setConfig({ ...baseConfig(), ...overrides } as LoggingConfig);

const normalizeStack = (value: string): string =>
  value.replace(/^[ \t]+/gm, " ");

const buildLogger = (
  context = "Ctx",
  conf?: Partial<LoggingConfig>
): { logger: WinstonLogger; transport: MemoryTransport } => {
  const transport = new MemoryTransport();
  const logger = new WinstonLogger(context, {
    ...(conf || {}),
    transports: [transport],
  });
  return { logger, transport };
};

describe("WinstonLogger structured output (P1-3)", () => {
  beforeEach(() => configure());
  afterEach(() => jest.restoreAllMocks());

  it("accepts a pre-built winston instance through the factory without creating a new one", () => {
    const transport = new MemoryTransport();
    const unused = new MemoryTransport();
    const instance = winston.createLogger({
      levels: WinstonLevels,
      level: "warn",
      transports: [transport],
    });

    const logger = WinstonFactory(
      "Ctx",
      { transports: [unused] },
      instance
    );

    expect(logger).toBeInstanceOf(WinstonLogger);
    expect((logger as unknown as { winston: unknown }).winston).toBe(instance);
    expect((logger as any).config("level")).toBe(LogLevel.warn);

    logger.warn("hello");
    expect(transport.messages).toHaveLength(1);
    expect(unused.messages).toHaveLength(0);
    expect(transport.messages[0].level).toBe("warn");
    expect(transport.messages[0].message).toContain("hello");
  });

  it("accepts a pre-built winston instance through the constructor", () => {
    const transport = new MemoryTransport();
    const instance = winston.createLogger({
      levels: WinstonLevels,
      level: "info",
      transports: [transport],
    });

    const logger = new WinstonLogger("Ctx", undefined, instance);
    expect((logger as unknown as { winston: unknown }).winston).toBe(instance);
  });

  it("emits native json fields for message, meta and context", () => {
    configure({ format: LoggingMode.JSON, meta: true });
    const { logger, transport } = buildLogger();

    logger.info("hello", { userId: "u1" });

    expect(transport.messages[0]).toMatchObject({
      level: "info",
      message: "hello",
      userId: "u1",
      context: "Ctx",
    });
  });

  it("emits native json stack and error fields for real errors", () => {
    configure({ format: LoggingMode.JSON });
    const { logger, transport } = buildLogger();
    const error = new Error("boom") as Error & { code: number };
    error.code = 500;

    logger.error("failed", error);

    const entry = transport.messages[0];
    expect(entry).toMatchObject({
      level: "error",
      message: "failed",
      context: "Ctx",
      errorName: "Error",
      errorCode: 500,
    });
    expect(entry.stack).toContain("Error: boom");
  });

  it("keeps the raw printf output unchanged", () => {
    configure({ format: LoggingMode.RAW });
    const { logger, transport } = buildLogger();
    const error = new Error("boom");

    logger.info("hello");
    logger.error("failed", error);
    logger.action("evt", 7, { a: 1 });

    expect(transport.messages[0]).toMatchObject({
      level: "info",
      message: "INFO Ctx - hello",
    });
    expect(normalizeStack(transport.messages[1].message)).toBe(
      normalizeStack(`ERROR Ctx - failed | failed - Stack trace:\n${error.stack}`)
    );
    expect(transport.messages[2]).toMatchObject({
      level: "benchmark",
      message: 'evt - 7 Ctx - {"a":1}',
      action: "evt",
      actionCode: 7,
    });
  });

  it("creates a child logger with an extended context and derived winston logger", () => {
    configure({ format: LoggingMode.JSON });
    const { logger, transport } = buildLogger();

    const child = logger.child({ context: "m" });
    child.info("hi");

    expect(child).toBeInstanceOf(WinstonLogger);
    expect((child as unknown as { winston: unknown }).winston).not.toBe(
      (logger as unknown as { winston: unknown }).winston
    );
    expect(child.context).toEqual(["Ctx", "m"]);
    expect(transport.messages[0]).toMatchObject({
      message: "hi",
      context: "Ctx.m",
    });
  });

  it("flushes with a callback and closes the underlying instance", async () => {
    configure();
    const transport = new MemoryTransport();
    const instance = winston.createLogger({
      levels: WinstonLevels,
      level: "info",
      transports: [transport],
    });
    const closeSpy = jest.spyOn(instance, "close");
    const logger = new WinstonLogger("Ctx", undefined, instance);

    await new Promise<void>((resolve, reject) => {
      logger.flush((err) => (err ? reject(err) : resolve()));
    });
    logger.close();

    expect(closeSpy).toHaveBeenCalled();
  });

  it("exposes the full decaf API surface and keeps actions level-independent", () => {
    configure({ level: LogLevel.error, format: LoggingMode.JSON });
    const { logger, transport } = buildLogger("Ctx");

    (
      [
        "benchmark",
        "fatal",
        "critical",
        "error",
        "warn",
        "info",
        "verbose",
        "debug",
        "trace",
        "silly",
        "action",
        "for",
        "clear",
        "setConfig",
      ] as const
    ).forEach((method) => expect(typeof logger[method]).toBe("function"));
    expect(Array.isArray(logger.root)).toBe(true);

    logger.action("evt", 7, { a: 1 });

    expect(transport.messages).toHaveLength(1);
    expect(transport.messages[0]).toMatchObject({
      level: "benchmark",
      message: "evt",
      action: "evt",
      actionCode: 7,
      a: 1,
      context: "Ctx",
    });
  });

  it("filters levels below the configured threshold", () => {
    configure({ level: LogLevel.info, format: LoggingMode.JSON });
    const { logger, transport } = buildLogger();

    logger.debug("quiet");
    logger.info("loud");

    expect(transport.messages).toHaveLength(1);
    expect(transport.messages[0].message).toBe("loud");
  });

  describe("P1-3 native timestamp parity", () => {
    it("omits the native timestamp in json mode when timestamp is false", () => {
      configure({ format: LoggingMode.JSON, timestamp: false, meta: true });
      const { logger, transport } = buildLogger();

      logger.info("hello", { userId: "u1" });

      const entry = transport.messages[0];
      expect(entry).not.toHaveProperty("timestamp");
      expect(JSON.stringify(entry)).not.toContain('"timestamp"');
      expect(entry).toMatchObject({
        level: "info",
        message: "hello",
        context: "Ctx",
        userId: "u1",
      });
    });

    it("emits exactly one valid native timestamp in json mode when timestamp is true", () => {
      configure({ format: LoggingMode.JSON, timestamp: true, meta: true });
      const { logger, transport } = buildLogger();

      logger.info("hello", { userId: "u1" });

      const entry = transport.messages[0];
      expect(typeof entry.timestamp).toBe("string");
      expect(Number.isNaN(Date.parse(entry.timestamp))).toBe(false);
      expect(entry).toMatchObject({
        level: "info",
        message: "hello",
        context: "Ctx",
        userId: "u1",
      });
    });
  });
});
