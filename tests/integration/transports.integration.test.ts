import { Writable } from "node:stream";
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

describe("Structured logger record-aware transports (integration)", () => {
  beforeEach(() => configure());
  afterEach(() => {
    configure();
    jest.restoreAllMocks();
  });

  it("dispatches Pino record-aware transport once alongside the native destination", () => {
    configure({ format: LoggingMode.JSON, meta: true, filters: undefined });
    const sink = new PinoSink();
    const recordTransport = createRecordTransport();
    const logger = new PinoLogger("Ctx", {
      transports: [recordTransport.transport, sink],
    });

    logger.info("hello token=secret-token", {
      token: "secret-token",
      userId: "u1",
    });

    expect(recordTransport.records).toHaveLength(1);
    expect(recordTransport.records[0].message).toBe(
      "hello token=secret-token"
    );
    expect(recordTransport.records[0].filteredMessage).toBe(
      "hello [REDACTED]"
    );
    expect(recordTransport.records[0].meta).toEqual({
      token: "[REDACTED]",
      userId: "u1",
    });
    expect(sink.lines()).toHaveLength(1);
    const parsed = JSON.parse(sink.lines()[0]);
    expect(parsed.msg).toBe("hello [REDACTED]");
    expect(parsed.token).toBe("[REDACTED]");
    expect(parsed.userId).toBe("u1");
  });

  it("dispatches Winston record-aware transport once alongside the native destination", () => {
    configure({ format: LoggingMode.JSON, meta: true, filters: undefined });
    const sink = new WinstonSink();
    const recordTransport = createRecordTransport();
    const logger = new WinstonLogger("Ctx", {
      transports: [recordTransport.transport, sink],
    });

    logger.info("hello token=secret-token", {
      token: "secret-token",
      userId: "u1",
    });

    expect(recordTransport.records).toHaveLength(1);
    expect(recordTransport.records[0].filteredMessage).toBe(
      "hello [REDACTED]"
    );
    expect(recordTransport.records[0].meta).toEqual({
      token: "[REDACTED]",
      userId: "u1",
    });
    expect(sink.messages).toHaveLength(1);
    expect(sink.messages[0]).toMatchObject({
      level: "info",
      message: "hello [REDACTED]",
      token: "[REDACTED]",
      userId: "u1",
    });
  });

  it("preserves the real Error instance across MiniLogger, Pino and Winston record-aware transports", () => {
    configure({ format: LoggingMode.JSON, meta: true, filters: [] });
    const error = new Error("boom") as Error & { code: number };
    error.code = 503;
    jest.spyOn(console, "error").mockImplementation();

    const miniTransport = createRecordTransport();
    const miniLogger = new MiniLogger("Ctx", {
      transports: [miniTransport.transport],
    });
    miniLogger.error("failed", error, { requestId: "r1" });
    expect(miniTransport.records).toHaveLength(1);
    expect(miniTransport.records[0].error).toBe(error);
    expect(miniTransport.records[0].errorCode).toBe(503);
    expect(miniTransport.records[0].meta).toEqual({ requestId: "r1" });

    const pinoSink = new PinoSink();
    const pinoTransport = createRecordTransport();
    const pinoLogger = new PinoLogger("Ctx", {
      transports: [pinoTransport.transport, pinoSink],
    });
    pinoLogger.error("failed", error);
    expect(pinoTransport.records).toHaveLength(1);
    expect(pinoTransport.records[0].error).toBe(error);
    expect(pinoTransport.records[0].errorCode).toBe(503);
    expect(pinoSink.lines()).toHaveLength(1);
    const pinoParsed = JSON.parse(pinoSink.lines()[0]);
    expect(pinoParsed.err).toMatchObject({ message: "boom", code: 503 });

    const winstonSink = new WinstonSink();
    const winstonTransport = createRecordTransport();
    const winstonLogger = new WinstonLogger("Ctx", {
      transports: [winstonTransport.transport, winstonSink],
    });
    winstonLogger.error("failed", error);
    expect(winstonTransport.records).toHaveLength(1);
    expect(winstonTransport.records[0].error).toBe(error);
    expect(winstonTransport.records[0].errorCode).toBe(503);
    expect(winstonSink.messages).toHaveLength(1);
    expect(winstonSink.messages[0]).toMatchObject({
      level: "error",
      message: "failed",
      errorCode: 503,
      errorName: "Error",
    });
  });

  it("delegates optional flush and close to Pino and Winston record-aware transports", async () => {
    configure({ format: LoggingMode.JSON, filters: [] });

    const pinoTransport = createRecordTransport();
    const pinoLogger = new PinoLogger("Ctx", {
      transports: [pinoTransport.transport, new PinoSink()],
    });
    await expect(pinoLogger.flush()).resolves.toBeUndefined();
    expect(pinoTransport.flush).toHaveBeenCalledTimes(1);
    pinoLogger.close();
    expect(pinoTransport.close).toHaveBeenCalledTimes(1);

    const winstonTransport = createRecordTransport();
    const winstonLogger = new WinstonLogger("Ctx", {
      transports: [winstonTransport.transport, new WinstonSink()],
    });
    await expect(winstonLogger.flush()).resolves.toBeUndefined();
    expect(winstonTransport.flush).toHaveBeenCalledTimes(1);
    winstonLogger.close();
    expect(winstonTransport.close).toHaveBeenCalledTimes(1);
  });
});
