import { Writable } from "node:stream";
import {
  DefaultLoggingConfig,
  LogLevel,
  Logging,
  LoggingMode,
  LoggingConfig,
} from "../../src";
import { PinoLogger } from "../../src/pino/pino";

class MemoryStream extends Writable {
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

  entries(): Record<string, any>[] {
    return this.lines().map((line) => JSON.parse(line));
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
  pinoOptions: undefined,
});

const configure = (overrides: Partial<LoggingConfig> = {}) => {
  Logging.setConfig({ ...baseConfig(), ...overrides } as LoggingConfig);
};

const buildLogger = (
  context = "Ctx",
  conf?: Partial<LoggingConfig>
): { logger: PinoLogger; sink: MemoryStream } => {
  const sink = new MemoryStream();
  const logger = new PinoLogger(context, {
    ...(conf || {}),
    transports: [sink],
  });
  return { logger, sink };
};

const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe("PinoLogger structured output (P0/P1)", () => {
  beforeEach(() => configure());
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("P0-1 timestamp regression", () => {
    it("emits valid JSON with exactly one pino-owned time and no duplicate timestamp", () => {
      configure({ ...DefaultLoggingConfig, timestamp: true });
      const { logger, sink } = buildLogger();

      logger.info("hello");

      const lines = sink.lines();
      expect(lines).toHaveLength(1);
      const line = lines[0];
      expect(() => JSON.parse(line)).not.toThrow();
      const parsed = JSON.parse(line);
      expect(typeof parsed.time).toBe("string");
      expect(parsed.time).toMatch(iso);
      expect(parsed).not.toHaveProperty("timestamp");
      expect(parsed.msg).not.toContain(parsed.time);
      expect(parsed.msg).not.toMatch(iso);
      expect(parsed.msg).not.toContain("[");
      expect((line.match(/"time"/g) || []).length).toBe(1);
    });

    it("keeps the legacy rendered line in raw mode with the decaf timestamp suppressed", () => {
      configure({ timestamp: true, format: LoggingMode.RAW });
      const { logger, sink } = buildLogger();

      logger.info("hello");

      const parsed = JSON.parse(sink.lines()[0]);
      expect(parsed.msg).toBe("INFO Ctx - hello");
    });
  });

  describe("P0-3 action routing", () => {
    it("routes actions through pino at level=error instead of console", () => {
      configure({ level: LogLevel.error, format: LoggingMode.JSON });
      const consoleSpy = jest.spyOn(console, "log").mockImplementation();
      const { logger, sink } = buildLogger();

      logger.action("user_login", 3001, { userId: "u1" });

      expect(consoleSpy).not.toHaveBeenCalled();
      const entries = sink.entries();
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        action: "user_login",
        actionCode: 3001,
        userId: "u1",
        msg: "user_login",
      });
      expect(entries[0].level).toBe(100);
    });

    it("routes actions through pino in raw mode too", () => {
      configure({ level: LogLevel.error, format: LoggingMode.RAW });
      const consoleSpy = jest.spyOn(console, "log").mockImplementation();
      const { logger, sink } = buildLogger();

      logger.action("user_logout", 9002);

      expect(consoleSpy).not.toHaveBeenCalled();
      const parsed = JSON.parse(sink.lines()[0]);
      expect(parsed.action).toBe("user_logout");
      expect(parsed.actionCode).toBe(9002);
    });
  });

  describe("P1-2 native structured output", () => {
    it("emits native meta keys, context and a single-encoded message", () => {
      configure({ format: LoggingMode.JSON, meta: true });
      const { logger, sink } = buildLogger();

      logger.info("hello", { userId: "u1" });

      const parsed = sink.entries()[0];
      expect(parsed.msg).toBe("hello");
      expect(typeof parsed.msg).toBe("string");
      expect(parsed.msg.startsWith('"')).toBe(false);
      expect(parsed.userId).toBe("u1");
      expect(parsed.context).toBe("Ctx");
    });

    it("emits native err fields for real errors", () => {
      configure({ format: LoggingMode.JSON });
      const { logger, sink } = buildLogger();
      const error = new Error("boom") as Error & { code: number };
      error.code = 501;

      logger.error("failed", error);

      const parsed = sink.entries()[0];
      expect(parsed.msg).toBe("failed");
      expect(parsed.err).toMatchObject({
        type: "Error",
        message: "boom",
        code: 501,
      });
      expect(typeof parsed.err.stack).toBe("string");
      expect(parsed.errorCode).toBe(501);
      expect(parsed.errorName).toBe("Error");
      expect(parsed.context).toBe("Ctx");
    });

    it("creates a native pino child binding for for('method')", () => {
      configure({
        format: LoggingMode.RAW,
        pattern: "{level}|{context}|{message}",
      });
      const { logger, sink } = buildLogger();

      const child = logger.for("m");
      child.info("hi");

      expect((child as unknown as { pino: unknown }).pino).not.toBe(
        (logger as unknown as { pino: unknown }).pino
      );
      const parsed = JSON.parse(sink.lines()[0]);
      expect(parsed.context).toBe("m");
      expect(parsed.msg).toBe("INFO|Ctx.m|hi");
    });

    it("joins the full context in json mode for child loggers", () => {
      configure({ format: LoggingMode.JSON });
      const { logger, sink } = buildLogger();

      logger.for("m").info("hi");

      const parsed = JSON.parse(sink.lines()[0]);
      expect(parsed.context).toBe("Ctx.m");
      expect(parsed.msg).toBe("hi");
    });

    it("forwards pinoOptions (redact, serializers, base, mixin, formatters, hooks)", () => {
      let hookCalled = false;
      configure({
        format: LoggingMode.JSON,
        meta: true,
        pinoOptions: {
          redact: ["password"],
          serializers: { userId: (value: string) => `user:${value}` },
          base: { service: "svc" },
          mixin: () => ({ traceId: "t1" }),
          formatters: {
            level: (label: string) => ({ level: `lvl-${label}` }),
          },
          hooks: {
            logMethod(args: unknown[], method: (...a: unknown[]) => void) {
              hookCalled = true;
              method.apply(this, args);
            },
          },
        },
      });
      const { logger, sink } = buildLogger();

      logger.info("hello", { password: "secret", userId: "u1" });

      const parsed = sink.entries()[0];
      expect(parsed.password).toBe("[Redacted]");
      expect(parsed.userId).toBe("user:u1");
      expect(parsed.service).toBe("svc");
      expect(parsed.traceId).toBe("t1");
      expect(parsed.level).toBe("lvl-info");
      expect(hookCalled).toBe(true);
      expect(parsed.msg).toBe("hello");
    });

    it("supports flush(callback)", async () => {
      configure();
      const { logger } = buildLogger();

      await new Promise<void>((resolve, reject) => {
        logger.flush((err) => (err ? reject(err) : resolve()));
      });
    });

    it("maps every decaf level to its explicit pino numeric level", () => {
      configure({ level: LogLevel.silly, format: LoggingMode.JSON });
      const { logger, sink } = buildLogger("L");

      const methods = [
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
      ] as const;
      methods.forEach((method) => logger[method]("x"));

      const levels = sink.entries().map((entry) => entry.level);
      expect(levels).toEqual([100, 90, 80, 70, 60, 50, 40, 30, 20, 10]);
    });

    it("accepts the Nest-shaped public log(message, context) without losing the message", () => {
      configure({ format: LoggingMode.JSON });
      const { logger, sink } = buildLogger();

      (logger as unknown as { log: (m: string, c: string) => void }).log(
        "hello",
        "NestCtx"
      );

      const parsed = sink.entries()[0];
      expect(parsed.msg).toBe("hello");
      expect(parsed.context).toBe("Ctx.NestCtx");
    });

    it("still supports the level-shaped public log(level, message)", () => {
      configure({ format: LoggingMode.JSON });
      const { logger, sink } = buildLogger();

      (logger as unknown as {
        log: (l: LogLevel, m: string) => void;
      }).log(LogLevel.warn, "careful");

      const parsed = sink.entries()[0];
      expect(parsed.msg).toBe("careful");
      expect(parsed.level).toBe(60);
    });
  });

  describe("P1-3 native context dedup (JSON)", () => {
    it("emits exactly one context key for a for('method') child in json mode", () => {
      configure({ format: LoggingMode.JSON });
      const { logger, sink } = buildLogger();

      logger.for("child").info("hi");

      const line = sink.lines()[0];
      expect((line.match(/"context"/g) || []).length).toBe(1);
      const parsed = JSON.parse(line);
      expect(parsed.context).toBe("Ctx.child");
      expect(parsed.msg).toBe("hi");
    });

    it("emits exactly one context key across nested for() chains in json mode", () => {
      configure({ format: LoggingMode.JSON });
      const { logger, sink } = buildLogger();

      logger.for("a").for("b").info("hi");

      const line = sink.lines()[0];
      expect((line.match(/"context"/g) || []).length).toBe(1);
      expect(JSON.parse(line).context).toBe("Ctx.a.b");
    });

    it("keeps raw-mode child output byte-compatible", () => {
      configure({
        format: LoggingMode.RAW,
        pattern: "{level}|{context}|{message}",
      });
      const { logger, sink } = buildLogger();

      logger.for("m").info("hi");

      const parsed = JSON.parse(sink.lines()[0]);
      expect(parsed.context).toBe("m");
      expect(parsed.msg).toBe("INFO|Ctx.m|hi");
    });
  });
});
