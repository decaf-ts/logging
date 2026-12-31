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
});

const configure = (overrides: Partial<LoggingConfig> = {}) =>
  Logging.setConfig({ ...baseConfig(), ...overrides } as LoggingConfig);

const capture = (run: () => void): string[] => {
  const calls: string[] = [];
  const methods = ["log", "debug", "error", "warn", "trace"] as const;
  const originals = methods.map((method) => console[method]);
  methods.forEach((method) => {
    (console as any)[method] = (first: unknown) => calls.push(String(first));
  });
  try {
    run();
  } finally {
    methods.forEach((method, index) => {
      (console as any)[method] = originals[index];
    });
  }
  return calls;
};

describe("Logging redaction parity across transports (integration)", () => {
  beforeEach(() => configure());
  afterEach(() => configure());

  it("redacts filtered meta consistently in console raw/JSON, Pino and Winston structured output", () => {
    const payload = {
      token: "secret-token",
      Authorization: "Bearer abc",
      nested: { api_key: "key-abc", userId: "u1" },
      note: "password=hunter2",
      userId: "u1",
    };
    const expectedMeta = {
      token: "[REDACTED]",
      Authorization: "[REDACTED]",
      nested: { api_key: "[REDACTED]", userId: "u1" },
      note: "[REDACTED]",
      userId: "u1",
    };

    configure({ meta: true, format: LoggingMode.RAW });
    const rawCalls = capture(() =>
      new MiniLogger("Ctx").info("login token=secret-token", payload)
    );
    expect(rawCalls).toHaveLength(1);
    expect(rawCalls[0]).toContain("[REDACTED]");
    expect(rawCalls[0]).toContain('"userId":"u1"');
    expect(rawCalls[0]).not.toContain("secret-token");
    expect(rawCalls[0]).not.toContain("Bearer abc");
    expect(rawCalls[0]).not.toContain("key-abc");
    expect(rawCalls[0]).not.toContain("hunter2");

    configure({ meta: true, format: LoggingMode.JSON });
    const jsonCalls = capture(() =>
      new MiniLogger("Ctx").info("login token=secret-token", payload)
    );
    expect(jsonCalls).toHaveLength(1);
    const consoleEntry = JSON.parse(jsonCalls[0]);
    expect(consoleEntry.message).toBe("login [REDACTED]");
    expect(consoleEntry.meta).toEqual(expectedMeta);

    configure({ meta: true, format: LoggingMode.JSON });
    const sink = new PinoSink();
    const pinoLogger = new PinoLogger("Ctx", { transports: [sink] });
    pinoLogger.info("login token=secret-token", payload);
    const pinoEntry = JSON.parse(sink.lines()[0]);
    expect(pinoEntry.msg).toBe("login [REDACTED]");
    expect({
      token: pinoEntry.token,
      Authorization: pinoEntry.Authorization,
      nested: pinoEntry.nested,
      note: pinoEntry.note,
      userId: pinoEntry.userId,
    }).toEqual(expectedMeta);

    configure({ meta: true, format: LoggingMode.JSON });
    const winstonSink = new WinstonSink();
    const winstonLogger = new WinstonLogger("Ctx", {
      transports: [winstonSink],
    });
    winstonLogger.info("login token=secret-token", payload);
    expect(winstonSink.messages).toHaveLength(1);
    const winstonEntry = winstonSink.messages[0];
    expect(winstonEntry.message).toBe("login [REDACTED]");
    expect({
      token: winstonEntry.token,
      Authorization: winstonEntry.Authorization,
      nested: winstonEntry.nested,
      note: winstonEntry.note,
      userId: winstonEntry.userId,
    }).toEqual(expectedMeta);

    expect(payload.token).toBe("secret-token");
    expect(payload.Authorization).toBe("Bearer abc");
    expect(payload.nested.api_key).toBe("key-abc");
    expect(payload.note).toBe("password=hunter2");
  });
});
