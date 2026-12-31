import { Writable } from "node:stream";
import Transport from "winston-transport";
import {
  DefaultLoggingConfig,
  LogLevel,
  Logging,
  LoggingConfig,
  LoggingMode,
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
  filters: [],
});

const configure = (overrides: Partial<LoggingConfig> = {}) =>
  Logging.setConfig({ ...baseConfig(), ...overrides } as LoggingConfig);

const buildPino = (conf: Partial<LoggingConfig> = {}) => {
  const sink = new PinoSink();
  const logger = new PinoLogger("Ctx", { ...conf, transports: [sink] });
  return { logger, sink };
};

const buildWinston = (conf: Partial<LoggingConfig> = {}) => {
  const transport = new WinstonSink();
  const logger = new WinstonLogger("Ctx", { ...conf, transports: [transport] });
  return { logger, transport };
};

// Mixed suite: the first tests pin pre-existing hardening gaps as characterization
// behavior, while the SEC-LOG-4 / SEC-LOG-5 cases below are regression fixes (not
// mere pins) for the structured-emit defects found in the round-2 security gate.
describe("Logging security characterization and SEC-LOG fixes", () => {
  beforeEach(() => configure());
  afterEach(() => jest.restoreAllMocks());

  it("characterization: pino raw redact covers structured err but not the rendered message", () => {
    configure({
      format: LoggingMode.RAW,
      pinoOptions: { redact: ["err.message", "err.stack"] },
    });
    const { logger, sink } = buildPino();
    const error = new Error("boom-secret");

    logger.error("failed", error);

    const parsed = JSON.parse(sink.lines()[0]);
    expect(parsed.err).toMatchObject({
      message: "[Redacted]",
      stack: "[Redacted]",
    });
    expect(parsed.msg).toContain("boom-secret");
  });

  it("pino json redacts structured meta with the default filter and honors configurable replacement", () => {
    configure({
      format: LoggingMode.JSON,
      meta: true,
      filters: undefined,
    });
    const { logger, sink } = buildPino();

    logger.info("my secret value", {
      token: "secret-token",
      nested: { password: "hunter2" },
      userId: "u1",
    });

    const parsed = JSON.parse(sink.lines()[0]);
    expect(parsed.msg).toBe("my secret value");
    expect(parsed.token).toBe("[REDACTED]");
    expect(parsed.nested).toEqual({ password: "[REDACTED]" });
    expect(parsed.userId).toBe("u1");

    configure({
      format: LoggingMode.JSON,
      meta: true,
      filters: undefined,
      redaction: { replacement: "[MASKED]" },
    });
    const custom = buildPino();
    custom.logger.info("token=secret-token", {
      token: "secret-token",
      userId: "u1",
    });

    const customParsed = JSON.parse(custom.sink.lines()[0]);
    expect(customParsed.msg).toBe("[MASKED]");
    expect(customParsed.token).toBe("[MASKED]");
    expect(customParsed.userId).toBe("u1");
  });

  it("characterization: pino spreads request-like meta verbatim without Nest request serialization", () => {
    configure({ format: LoggingMode.JSON, meta: true });
    const { logger, sink } = buildPino();
    const requestLike = {
      method: "GET",
      url: "/orders",
      headers: { authorization: "Bearer secret" },
      user: { id: "u1" },
    };

    logger.info("request", requestLike);

    const parsed = JSON.parse(sink.lines()[0]);
    expect(parsed).toMatchObject({
      method: "GET",
      url: "/orders",
      headers: { authorization: "Bearer secret" },
      user: { id: "u1" },
    });
  });

  it("characterization: winston spreads request-like meta verbatim without Nest request serialization", () => {
    configure({ format: LoggingMode.JSON, meta: true });
    const { logger, transport } = buildWinston();
    const requestLike = {
      method: "GET",
      url: "/orders",
      headers: { authorization: "Bearer secret" },
      user: { id: "u1" },
    };

    logger.info("request", requestLike);

    expect(transport.messages[0]).toMatchObject({
      method: "GET",
      url: "/orders",
      headers: { authorization: "Bearer secret" },
      user: { id: "u1" },
    });
  });

  describe("SEC-LOG-4 fix: structured emit must not throw on circular/deep meta", () => {
    const buildCircular = (): Record<string, unknown> => {
      const circular: Record<string, unknown> = { tag: "circular" };
      circular.self = circular;
      return circular;
    };

    const buildDeep = (depth = 5000): Record<string, unknown> => {
      const root: Record<string, unknown> = {};
      let cursor = root;
      for (let index = 0; index < depth; index += 1) {
        const next: Record<string, unknown> = {};
        cursor.next = next;
        cursor = next;
      }
      return root;
    };

    it("pino json completes and emits a line for circular and 5000-deep meta", () => {
      configure({ format: LoggingMode.JSON, meta: true });
      const { logger, sink } = buildPino();

      expect(() => logger.info("circular", buildCircular())).not.toThrow();
      expect(() => logger.info("deep", buildDeep())).not.toThrow();

      const lines = sink.lines();
      expect(lines.length).toBeGreaterThanOrEqual(2);
      lines.forEach((line) => expect(() => JSON.parse(line)).not.toThrow());
    });

    it("winston json completes and emits a line for circular and 5000-deep meta", () => {
      configure({ format: LoggingMode.JSON, meta: true });
      const { logger, transport } = buildWinston();

      expect(() => logger.info("circular", buildCircular())).not.toThrow();
      expect(() => logger.info("deep", buildDeep())).not.toThrow();

      expect(transport.messages.length).toBeGreaterThanOrEqual(2);
      expect(transport.messages[0].message).toBe("circular");
      expect(transport.messages[1].message).toBe("deep");
    });
  });

  describe("SEC-LOG-5 fix: structured emit must not accept reserved-key meta spoofing", () => {
    const spoof = {
      level: 90,
      time: "1999-01-01T00:00:00.000Z",
      message: "SPOOFED",
      timestamp: "1999-01-01T00:00:00.000Z",
    };

    it("pino json keeps engine-owned level/time/message authoritative", () => {
      configure({ format: LoggingMode.JSON, meta: true, timestamp: true });
      const { logger, sink } = buildPino();

      logger.info("real", spoof);

      const line = sink.lines()[0];
      const parsed = JSON.parse(line);
      expect(parsed.level).toBe(50);
      expect(parsed.msg).toBe("real");
      expect(parsed.time).not.toBe(spoof.time);
      expect(parsed).not.toHaveProperty("timestamp");
      expect((line.match(/"time"/g) || []).length).toBe(1);
      expect((line.match(/"level"/g) || []).length).toBe(1);
    });

    it("winston json keeps engine-owned level/message and drops spoofed timestamp", () => {
      configure({ format: LoggingMode.JSON, meta: true, timestamp: false });
      const { logger, transport } = buildWinston();

      logger.info("real", spoof);

      const entry = transport.messages[0];
      expect(entry.level).toBe("info");
      expect(entry.message).toBe("real");
      expect(entry).not.toHaveProperty("timestamp");
      expect(entry).not.toHaveProperty("time");
    });
  });
});
