import { EventEmitter } from "node:events";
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

class HealthyWinstonTransport extends Transport {
  messages: Record<string, any>[] = [];

  constructor() {
    super();
    (this as any).level = "silly";
  }

  log(info: Record<string, any>, callback?: () => void): void {
    this.messages.push(info);
    if (typeof callback === "function") callback();
  }
}

class ThrowingWinstonTransport extends Transport {
  calls = 0;

  constructor() {
    super();
    (this as any).level = "silly";
  }

  log(info: Record<string, any>, callback?: () => void): void {
    void info;
    void callback;
    this.calls += 1;
    throw new Error("winston transport boom");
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
  meta: true,
  separator: "-",
  contextSeparator: ".",
  pattern: "{level} [{timestamp}] {app} {context} {separator} {message} {stack}",
  format: LoggingMode.JSON,
  correlationId: undefined,
  filters: undefined,
});

const configure = (overrides: Partial<LoggingConfig> = {}) =>
  Logging.setConfig({ ...baseConfig(), ...overrides } as LoggingConfig);

const createRecordTransport = () => {
  const records: any[] = [];
  const transport = {
    log(record: any) {
      records.push(record);
    },
  };
  return { records, transport };
};

describe("Native sink isolation (integration)", () => {
  beforeEach(() => configure());
  afterEach(() => {
    configure();
    jest.restoreAllMocks();
  });

  it("isolates a throwing Pino destination while healthy destination and record-aware transport still receive once", () => {
    const { records, transport } = createRecordTransport();
    let destinationCalls = 0;
    const throwing = {
      write() {
        destinationCalls += 1;
        throw new Error("destination boom");
      },
    };
    const healthy = new PinoSink();
    const logger = new PinoLogger("Ctx", {
      ...baseConfig(),
      transports: [transport, throwing, healthy],
    });
    const error = new Error("boom");

    expect(() => logger.error("pino error", error)).not.toThrow();
    expect(destinationCalls).toBe(1);
    expect(healthy.lines()).toHaveLength(1);
    expect(JSON.parse(healthy.lines()[0]).msg).toBe("pino error");
    expect(records).toHaveLength(1);
    expect(records[0].error).toBe(error);
    expect(records[0].filteredMessage).toBe("pino error");
  });

  it("blocks infinite recursion from a re-entrant Pino destination", () => {
    const { records, transport } = createRecordTransport();
    let destinationCalls = 0;
    const holder: { logger?: PinoLogger } = {};
    const reentrant = {
      write() {
        destinationCalls += 1;
        holder.logger?.info("again");
      },
    };
    const healthy = new PinoSink();
    const logger = new PinoLogger("Ctx", {
      ...baseConfig(),
      transports: [transport, reentrant, healthy],
    });
    holder.logger = logger;

    expect(() => logger.info("first")).not.toThrow();
    expect(destinationCalls).toBe(1);
    expect(healthy.lines()).toHaveLength(1);
    expect(JSON.parse(healthy.lines()[0]).msg).toBe("first");
    expect(records).toHaveLength(1);
    expect(records[0].filteredMessage).toBe("first");
  });

  it("notifies an existing Pino destination error listener safely and requires none when absent", () => {
    const dest = new EventEmitter() as EventEmitter & {
      write: (chunk: string) => void;
    };
    dest.write = () => {
      throw new Error("destination listener boom");
    };
    const handler = jest.fn();
    dest.on("error", handler);
    const logger = new PinoLogger("Ctx", {
      ...baseConfig(),
      transports: [dest],
    });

    expect(() => logger.info("listener test")).not.toThrow();
    expect(handler).toHaveBeenCalledTimes(1);
    expect((handler.mock.calls[0][0] as Error).message).toBe(
      "destination listener boom"
    );

    const silent = {
      write() {
        throw new Error("silent destination boom");
      },
    };
    const silentLogger = new PinoLogger("Ctx", {
      ...baseConfig(),
      transports: [silent],
    });
    expect(() => silentLogger.info("no listener test")).not.toThrow();
  });

  it("isolates a throwing Winston native transport while healthy transport and record-aware transport still receive once", () => {
    const { records, transport } = createRecordTransport();
    const throwing = new ThrowingWinstonTransport();
    const healthy = new HealthyWinstonTransport();
    const logger = new WinstonLogger("Ctx", {
      ...baseConfig(),
      transports: [transport, throwing, healthy],
    });

    expect(() => logger.info("winston info")).not.toThrow();
    expect(throwing.calls).toBe(1);
    expect(healthy.messages).toHaveLength(1);
    expect(healthy.messages[0]).toMatchObject({
      level: "info",
      message: "winston info",
    });
    expect(records).toHaveLength(1);
    expect(records[0].filteredMessage).toBe("winston info");
  });

  it("blocks infinite recursion from a re-entrant Winston native transport", () => {
    const { records, transport } = createRecordTransport();
    let transportCalls = 0;
    const holder: { logger?: WinstonLogger } = {};
    class ReentrantTransport extends Transport {
      constructor() {
        super();
        (this as any).level = "silly";
      }

      log(_info: Record<string, any>, callback?: () => void): void {
        transportCalls += 1;
        holder.logger?.info("again");
        if (typeof callback === "function") callback();
      }
    }
    const healthy = new HealthyWinstonTransport();
    const logger = new WinstonLogger("Ctx", {
      ...baseConfig(),
      transports: [transport, new ReentrantTransport(), healthy],
    });
    holder.logger = logger;

    expect(() => logger.info("first")).not.toThrow();
    expect(transportCalls).toBe(1);
    expect(healthy.messages).toHaveLength(1);
    expect(healthy.messages[0].message).toBe("first");
    expect(records).toHaveLength(1);
    expect(records[0].filteredMessage).toBe("first");
  });

  it("notifies existing Winston transport/logger error listeners safely and requires none when absent", () => {
    const throwing = new ThrowingWinstonTransport();
    const logger = new WinstonLogger("Ctx", {
      ...baseConfig(),
      transports: [throwing, new HealthyWinstonTransport()],
    });
    const handler = jest.fn();
    (logger as any).winston.on("error", handler);

    expect(() => logger.info("listener test")).not.toThrow();
    expect(handler).toHaveBeenCalledTimes(1);
    expect((handler.mock.calls[0][0] as Error).message).toBe(
      "winston transport boom"
    );

    const silent = new ThrowingWinstonTransport();
    const silentLogger = new WinstonLogger("Ctx", {
      ...baseConfig(),
      transports: [silent],
    });
    expect(() => silentLogger.info("no listener test")).not.toThrow();
  });

  it("notifies a transport-owned Winston error listener with no logger-level listener exactly once per throw", () => {
    const throwing = new ThrowingWinstonTransport();
    const healthy = new HealthyWinstonTransport();
    const logger = new WinstonLogger("Ctx", {
      ...baseConfig(),
      transports: [throwing, healthy],
    });
    const handler = jest.fn();
    throwing.on("error", handler);

    expect(() => logger.info("first")).not.toThrow();
    expect(handler).toHaveBeenCalledTimes(1);
    expect((handler.mock.calls[0][0] as Error).message).toBe(
      "winston transport boom"
    );
    expect(throwing.calls).toBe(1);
    expect(healthy.messages).toHaveLength(1);
    expect(healthy.messages[0].message).toBe("first");

    expect(() => logger.info("second")).not.toThrow();
    expect(handler).toHaveBeenCalledTimes(2);
    expect(throwing.calls).toBe(2);
    expect(healthy.messages).toHaveLength(2);
    expect(healthy.messages[1].message).toBe("second");
  });

  it("fires logger-level and transport-owned Winston error listeners exactly once each on a single throw", () => {
    const throwing = new ThrowingWinstonTransport();
    const healthy = new HealthyWinstonTransport();
    const logger = new WinstonLogger("Ctx", {
      ...baseConfig(),
      transports: [throwing, healthy],
    });
    const loggerHandler = jest.fn();
    const transportHandler = jest.fn();
    (logger as any).winston.on("error", loggerHandler);
    throwing.on("error", transportHandler);

    expect(() => logger.info("both listeners")).not.toThrow();
    expect(loggerHandler).toHaveBeenCalledTimes(1);
    expect(transportHandler).toHaveBeenCalledTimes(1);
    expect((loggerHandler.mock.calls[0][0] as Error).message).toBe(
      "winston transport boom"
    );
    expect((transportHandler.mock.calls[0][0] as Error).message).toBe(
      "winston transport boom"
    );
    expect(throwing.calls).toBe(1);
    expect(healthy.messages).toHaveLength(1);
    expect(healthy.messages[0].message).toBe("both listeners");
  });

  it("settles a throwing Winston transport stream callback without error so later writes are not blocked", () => {
    const throwing = new ThrowingWinstonTransport();
    const healthy = new HealthyWinstonTransport();
    const logger = new WinstonLogger("Ctx", {
      ...baseConfig(),
      transports: [throwing, healthy],
    });

    expect(() => logger.info("first")).not.toThrow();
    expect(throwing.calls).toBe(1);
    expect(() => logger.info("second")).not.toThrow();
    expect(throwing.calls).toBe(2);
    expect(healthy.messages).toHaveLength(2);
  });
});
