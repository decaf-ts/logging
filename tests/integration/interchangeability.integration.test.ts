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
}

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
  level: LogLevel.info,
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
  filters: [],
  pinoOptions: undefined,
});

const configure = (overrides: Partial<LoggingConfig> = {}) =>
  Logging.setConfig({ ...baseConfig(), ...overrides } as LoggingConfig);

type Backend = {
  name: string;
  entries: () => Record<string, any>[];
  flush: () => Promise<void>;
  assertChildBinding: (entries: Record<string, any>[]) => void;
};

const runSequence = (logger: any): void => {
  logger.for("child").info("hello", { userId: "u1" });
  logger.error(new Error("boom"));
  logger.action("evt", 7, { a: 1 });
  logger.debug("quiet");
};

const buildDefault = (): Backend => {
  configure();
  const lines: string[] = [];
  const methods = ["log", "debug", "error", "warn", "trace"] as const;
  const originals = methods.map((method) => console[method]);
  methods.forEach((method) => {
    (console as any)[method] = (first: unknown) => lines.push(String(first));
  });
  const logger = new MiniLogger("Ctx");
  try {
    runSequence(logger);
  } finally {
    methods.forEach((method, index) => {
      (console as any)[method] = originals[index];
    });
  }
  return {
    name: "default",
    entries: () => lines.map((line) => JSON.parse(line)),
    flush: async () => undefined,
    assertChildBinding: (entries) => {
      const entry = entries.find((item) => item.message === "hello");
      expect(entry?.context).toBe("Ctx.child");
    },
  };
};

const buildWinston = (): Backend => {
  configure();
  const transport = new MemoryTransport();
  const logger = new WinstonLogger("Ctx", { transports: [transport] });
  runSequence(logger);
  return {
    name: "winston",
    entries: () =>
      transport.messages.map((message) => JSON.parse(JSON.stringify(message))),
    flush: () =>
      new Promise<void>((resolve, reject) => {
        logger.flush((err) => (err ? reject(err) : resolve()));
      }),
    assertChildBinding: (entries) => {
      const entry = entries.find((item) => item.message === "hello");
      expect(entry?.context).toBe("Ctx.child");
    },
  };
};

const buildPino = (): Backend => {
  configure();
  const stream = new MemoryStream();
  const logger = new PinoLogger("Ctx", { transports: [stream] });
  const parent = (logger as unknown as { pino: unknown }).pino;
  const child = logger.for("child");
  expect((child as unknown as { pino: unknown }).pino).not.toBe(parent);
  child.info("hello", { userId: "u1" });
  logger.error(new Error("boom"));
  logger.action("evt", 7, { a: 1 });
  logger.debug("quiet");
  return {
    name: "pino",
    entries: () => stream.lines().map((line) => JSON.parse(line)),
    flush: () =>
      new Promise<void>((resolve, reject) => {
        logger.flush((err) => (err ? reject(err) : resolve()));
      }),
    assertChildBinding: (entries) => {
      const entry = entries.find((item) => item.msg === "hello");
      expect(entry?.context).toBe("Ctx.child");
    },
  };
};

const messageOf = (entry: Record<string, any>): string | undefined =>
  entry.message ?? entry.msg;

const metaOf = (
  entry: Record<string, any>,
  key: string
): unknown => entry.meta?.[key] ?? entry[key];

const errorTextOf = (entry: Record<string, any>): string | undefined =>
  entry.stack ??
  entry.err?.stack ??
  entry.err?.message ??
  (entry.err ? JSON.stringify(entry.err) : undefined);

describe.each<[string, () => Backend]>([
  ["default", buildDefault],
  ["winston", buildWinston],
  ["pino", buildPino],
])("Interchangeability matrix: %s", (_name, build) => {
  it("produces JSON-valid entries for the shared call sequence", () => {
    const backend = build();
    const entries = backend.entries();
    expect(entries).toHaveLength(3);
    entries.forEach((entry) => expect(entry).toBeInstanceOf(Object));
  });

  it("filters levels below the configured threshold", () => {
    const backend = build();
    const entries = backend.entries();
    expect(entries.some((entry) => messageOf(entry) === "quiet")).toBe(false);
  });

  it("preserves context, meta, error and action semantics", () => {
    const backend = build();
    const entries = backend.entries();

    const hello = entries.find((entry) => messageOf(entry) === "hello");
    expect(hello).toBeDefined();
    expect(hello?.context).toBe("Ctx.child");
    expect(metaOf(hello as Record<string, any>, "userId")).toBe("u1");

    const boom = entries.find((entry) => messageOf(entry) === "boom");
    expect(boom).toBeDefined();
    expect(errorTextOf(boom as Record<string, any>)).toContain("boom");

    const action = entries.find((entry) => entry.action === "evt");
    expect(action).toBeDefined();
    expect(String(action?.actionCode)).toBe("7");
    expect(metaOf(action as Record<string, any>, "a")).toBe(1);
  });

  it("extends context for child loggers", () => {
    const backend = build();
    backend.assertChildBinding(backend.entries());
  });

  it("supports flush without throwing", async () => {
    const backend = build();
    await expect(backend.flush()).resolves.toBeUndefined();
  });
});
