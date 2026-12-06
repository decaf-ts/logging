import {
  DefaultLoggingConfig,
  LogLevel,
  Logging,
  LoggingConfig,
  LoggingMode,
  MiniLogger,
  PatternFilter,
} from "../../src";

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

type Captured = { method: string; output: string }[];

const normalizeStack = (value: string): string =>
  value.replace(/^[ \t]+/gm, " ");

const capture = (run: () => void): Captured => {
  const calls: Captured = [];
  const methods = ["log", "debug", "error", "warn", "trace"] as const;
  const originals = methods.map((method) => console[method]);
  methods.forEach((method) => {
    (console as any)[method] = (first: unknown) =>
      calls.push({ method, output: String(first) });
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

const render = (
  configureFirst: () => void,
  run: (logger: MiniLogger) => void
): Captured => {
  configureFirst();
  const logger = new MiniLogger("Ctx");
  return capture(() => run(logger));
};

describe("Default MiniLogger parity with pinned pre-record output (P1-1)", () => {
  afterEach(() => configure());

  it("renders info byte-identically in raw mode", () => {
    const calls = render(
      () => configure(),
      (logger) => logger.info("hello")
    );
    expect(calls).toEqual([{ method: "log", output: "INFO Ctx - hello" }]);
  });

  it("renders error, stack and code byte-identically in raw mode", () => {
    const error = new Error("boom") as Error & { code: number };
    error.code = 500;
    const calls = render(
      () => configure(),
      (logger) => logger.error("failed", error)
    );
    expect(calls.map((call) => call.method)).toEqual(["error"]);
    expect(normalizeStack(calls[0].output)).toBe(
      normalizeStack(
        `ERROR Ctx - failed | failed - Stack trace:\n${error.stack}`
      )
    );
  });

  it("renders action plus meta byte-identically in raw mode", () => {
    const calls = render(
      () => configure(),
      (logger) => logger.action("user_login", 3001, { userId: "u1" })
    );
    expect(calls).toEqual([
      { method: "log", output: 'user_login - 3001 Ctx - {"userId":"u1"}' },
    ]);
  });

  it("omits meta when the meta display setting is off", () => {
    const calls = render(
      () => configure({ meta: false }),
      (logger) => logger.info("msg", { userId: "u1" })
    );
    expect(calls[0].output).toBe("INFO Ctx - msg");
  });

  it("appends meta when the meta display setting is on", () => {
    const calls = render(
      () => configure({ meta: true }),
      (logger) => logger.info("msg", { userId: "u1" })
    );
    expect(calls[0].output).toBe('INFO Ctx - msg {"userId":"u1"}');
  });

  it("honors a custom pattern byte-identically", () => {
    const calls = render(
      () => configure({ pattern: "{level}|{context}|{message}" }),
      (logger) => logger.info("hi")
    );
    expect(calls[0].output).toBe("INFO|Ctx|hi");
  });

  it("applies filters byte-identically", () => {
    const calls = render(
      () => configure({ filters: [new PatternFilter(/secret/g, "***")] }),
      (logger) => logger.info("my secret value")
    );
    expect(calls[0].output).toBe("INFO Ctx - my *** value");
  });

  it("renders correlation ids through the pattern byte-identically", () => {
    const calls = render(
      () =>
        configure({
          correlationId: "cid-1",
          pattern: "{level}|{context}|{correlationId}|{message}",
        }),
      (logger) => logger.info("hi")
    );
    expect(calls[0].output).toBe("INFO|Ctx|cid-1|hi");
  });

  it("renders info byte-identically in json mode", () => {
    const calls = render(
      () => configure({ format: LoggingMode.JSON }),
      (logger) => logger.info("hello")
    );
    expect(calls[0].output).toBe(
      '{"level":"INFO","context":"Ctx","separator":"-","message":"hello"}'
    );
  });

  it("renders error byte-identically in json mode", () => {
    const error = new Error("boom") as Error & { code: number };
    error.code = 500;
    const calls = render(
      () => configure({ format: LoggingMode.JSON }),
      (logger) => logger.error("failed", error)
    );
    const parsed = JSON.parse(calls[0].output);
    const { stack, ...rest } = parsed;
    expect(rest).toEqual({
      level: "ERROR",
      context: "Ctx",
      separator: "-",
      message: "failed",
      errorCode: "500",
      errorName: "Error",
    });
    expect(normalizeStack(stack)).toBe(
      normalizeStack(` | failed - Stack trace:\n${error.stack}`)
    );
  });

  it("renders action plus meta byte-identically in json mode", () => {
    const calls = render(
      () => configure({ format: LoggingMode.JSON }),
      (logger) => logger.action("user_login", 3001, { userId: "u1" })
    );
    expect(calls[0].output).toBe(
      '{"level":"user_login - 3001","context":"Ctx","separator":"-","action":"user_login","actionCode":"3001","meta":{"userId":"u1"}}'
    );
  });

  it("omits meta byte-identically in json mode when display is off", () => {
    const calls = render(
      () => configure({ format: LoggingMode.JSON, meta: false }),
      (logger) => logger.info("msg", { userId: "u1" })
    );
    expect(calls[0].output).toBe(
      '{"level":"INFO","context":"Ctx","separator":"-","message":"msg"}'
    );
  });

  it("appends meta byte-identically in json mode when display is on", () => {
    const calls = render(
      () => configure({ format: LoggingMode.JSON, meta: true }),
      (logger) => logger.info("msg", { userId: "u1" })
    );
    expect(calls[0].output).toBe(
      '{"level":"INFO","context":"Ctx","separator":"-","message":"msg","meta":{"userId":"u1"}}'
    );
  });

  it("emits correlation ids byte-identically in json mode", () => {
    const calls = render(
      () => configure({ format: LoggingMode.JSON, correlationId: "cid-1" }),
      (logger) => logger.info("hi")
    );
    expect(calls[0].output).toBe(
      '{"level":"INFO","context":"Ctx","separator":"-","message":"hi","correlationId":"cid-1"}'
    );
  });

  it("keeps a decaf timestamp when configured, without changing the rest", () => {
    const calls = render(
      () => configure({ timestamp: true }),
      (logger) => logger.info("hello")
    );
    expect(calls[0].output).toMatch(
      /^INFO \[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\] Ctx - hello$/
    );
  });
});
