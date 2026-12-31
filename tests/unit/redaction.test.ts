import {
  DefaultLoggingConfig,
  DefaultRedactionKeys,
  DefaultRedactionPatterns,
  DefaultRedactionReplacement,
  LogLevel,
  Logging,
  LoggingConfig,
  LoggingFilter,
  LoggingMode,
  MiniLogger,
  RedactingFilter,
} from "../../src";

class ProbeLogger extends MiniLogger {
  build(...args: any[]): any {
    return (this as any).buildRecord(...args);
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

type Captured = { method: string; output: string }[];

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

describe("Logging redaction (unit)", () => {
  beforeEach(() => configure());
  afterEach(() => configure());

  it("redacts nested meta keys and string values without mutating caller input", () => {
    configure({ meta: true });
    const logger = new ProbeLogger("Ctx");
    const input = {
      token: "top-secret",
      user: {
        password: "p@ss",
        profile: { apiKey: "key-123", name: "ada" },
      },
      list: [{ access_token: "a1" }, { authorization: "Bearer zz" }],
    };

    const record = logger.build(LogLevel.info, "hello", undefined, input);

    expect(record.meta).toEqual({
      token: "[REDACTED]",
      user: {
        password: "[REDACTED]",
        profile: { apiKey: "[REDACTED]", name: "ada" },
      },
      list: [{ access_token: "[REDACTED]" }, { authorization: "[REDACTED]" }],
    });
    expect(input.token).toBe("top-secret");
    expect(input.user.password).toBe("p@ss");
    expect(input.user.profile.apiKey).toBe("key-123");
    expect(input.list[0].access_token).toBe("a1");
    expect(input.list[1].authorization).toBe("Bearer zz");
  });

  it("redacts action metadata even when meta display is disabled", () => {
    configure({ meta: false });
    const logger = new ProbeLogger("Ctx");

    const record = logger.build(
      undefined,
      "",
      undefined,
      { token: "secret-token", nested: { apiKey: "key-1" }, userId: "u1" },
      "user_login",
      3001
    );

    expect(record.action).toBe("user_login");
    expect(record.actionCode).toBe(3001);
    expect(record.meta).toEqual({
      token: "[REDACTED]",
      nested: { apiKey: "[REDACTED]" },
      userId: "u1",
    });
  });

  it("honors a configurable redaction.replacement for meta and messages", () => {
    configure({
      meta: true,
      redaction: { replacement: "<scrubbed>" },
    });
    const logger = new ProbeLogger("Ctx");

    const record = logger.build(
      LogLevel.info,
      "password=hunter2",
      undefined,
      { password: "hunter2", note: "Bearer abc" }
    );

    expect(record.filteredMessage).toBe("<scrubbed>");
    expect(record.meta).toEqual({
      password: "<scrubbed>",
      note: "<scrubbed>",
    });
  });

  it("opts out when redaction.enabled is false", () => {
    configure({ meta: true, redaction: { enabled: false } });
    const logger = new ProbeLogger("Ctx");

    const record = logger.build(
      LogLevel.info,
      "password=hunter2",
      undefined,
      { password: "hunter2", Authorization: "Bearer abc" }
    );

    expect(record.filteredMessage).toBe("password=hunter2");
    expect(record.meta).toEqual({
      password: "hunter2",
      Authorization: "Bearer abc",
    });
  });

  it("opts out when explicit empty filters are configured", () => {
    configure({ meta: true, filters: [] });
    const logger = new ProbeLogger("Ctx");

    const record = logger.build(
      LogLevel.info,
      "password=hunter2",
      undefined,
      { password: "hunter2", Authorization: "Bearer abc" }
    );

    expect(record.filteredMessage).toBe("password=hunter2");
    expect(record.meta).toEqual({
      password: "hunter2",
      Authorization: "Bearer abc",
    });
  });

  it("uses explicit custom filters instead of default redaction", () => {
    const customFilter: LoggingFilter = {
      filter: (_config, message) => message.replace(/secret/g, "***"),
      filterMeta: (_config, meta) => ({
        ...meta,
        password: "[CUSTOM]",
        customApplied: true,
      }),
    };
    configure({
      meta: true,
      filters: [customFilter],
      redaction: { replacement: "[SHOULD-NOT-APPLY]" },
    });
    const logger = new ProbeLogger("Ctx");

    const record = logger.build(
      LogLevel.info,
      "my secret token=abc",
      undefined,
      { password: "hunter2", token: "secret-token", userId: "u1" }
    );

    expect(record.filteredMessage).toBe("my *** token=abc");
    expect(record.meta).toEqual({
      password: "[CUSTOM]",
      customApplied: true,
      token: "secret-token",
      userId: "u1",
    });
  });

  it("overrides redaction.keys and redaction.patterns independently", () => {
    configure({
      meta: true,
      redaction: { keys: ["customSecret"], patterns: [] },
    });
    const keysLogger = new ProbeLogger("Ctx");

    const keysRecord = keysLogger.build(
      LogLevel.info,
      "password=hunter2 token=abc",
      undefined,
      { customSecret: "v1", password: "hunter2", note: "token=abc" }
    );

    expect(keysRecord.filteredMessage).toBe("password=hunter2 token=abc");
    expect(keysRecord.meta).toEqual({
      customSecret: "[REDACTED]",
      password: "hunter2",
      note: "token=abc",
    });

    configure({
      meta: true,
      redaction: { keys: [], patterns: ["SECRET-[0-9]+"] },
    });
    const patternsLogger = new ProbeLogger("Ctx");

    const patternsRecord = patternsLogger.build(
      LogLevel.info,
      "code SECRET-123",
      undefined,
      { note: "value SECRET-123", password: "hunter2" }
    );

    expect(patternsRecord.filteredMessage).toBe("code [REDACTED]");
    expect(patternsRecord.meta).toEqual({
      note: "value [REDACTED]",
      password: "hunter2",
    });
  });

  it("matches sensitive keys case-insensitively and across separators", () => {
    configure({ meta: true });
    const logger = new ProbeLogger("Ctx");

    const record = logger.build(LogLevel.info, "ok", undefined, {
      Authorization: "Bearer raw",
      API_KEY: "k1",
      access_token: "t1",
      "set-cookie": "c1",
      Password: "p1",
      "refresh-token": "r1",
      X_Custom: "ok",
      note: "PASSWORD=abc",
    });

    expect(record.meta).toEqual({
      Authorization: "[REDACTED]",
      API_KEY: "[REDACTED]",
      access_token: "[REDACTED]",
      "set-cookie": "[REDACTED]",
      Password: "[REDACTED]",
      "refresh-token": "[REDACTED]",
      X_Custom: "ok",
      note: "[REDACTED]",
    });
  });

  it("redacts every default sensitive key and default pattern sample", () => {
    configure({ meta: true });
    const logger = new ProbeLogger("Ctx");
    const sensitive = Object.fromEntries(
      DefaultRedactionKeys.map((key) => [key, `value-${key}`])
    );
    const keyRecord = logger.build(
      LogLevel.info,
      "hello",
      undefined,
      sensitive
    );

    DefaultRedactionKeys.forEach((key) => {
      expect(keyRecord.meta[key]).toBe(DefaultRedactionReplacement);
    });
    expect(DefaultRedactionPatterns.length).toBeGreaterThan(0);

    const samples = [
      "Bearer abc123",
      "token=abc123",
      "access_token: abc123",
      "refreshToken=abc123",
      "api-key: abc123",
      "apikey=abc123",
      "password=abc123",
      "passwd: abc123",
      "secret=abc123",
      "authorization: abc123",
    ];
    samples.forEach((sample) => {
      const messageRecord = logger.build(LogLevel.info, sample);
      expect(messageRecord.filteredMessage).toBe(DefaultRedactionReplacement);
      const metaRecord = logger.build(LogLevel.info, "ok", undefined, {
        note: sample,
      });
      expect(metaRecord.meta.note).toBe(DefaultRedactionReplacement);
    });
  });

  it("handles circular and very deep meta safely without mutating caller input", () => {
    configure({ meta: true });
    const logger = new ProbeLogger("Ctx");

    const circular: Record<string, any> = {
      token: "secret-token",
      label: "root",
    };
    circular.self = circular;

    let circularRecord: any;
    expect(() => {
      circularRecord = logger.build(
        LogLevel.info,
        "circular",
        undefined,
        circular
      );
    }).not.toThrow();
    expect(circularRecord.meta).toMatchObject({
      token: "[REDACTED]",
      label: "root",
      self: "[Circular]",
    });
    expect(circular.self).toBe(circular);
    expect(circular.token).toBe("secret-token");
    expect(() => JSON.stringify(circularRecord.meta)).not.toThrow();

    const deepRoot: Record<string, any> = { password: "root-secret" };
    let cursor = deepRoot;
    for (let index = 0; index < 3000; index += 1) {
      const next: Record<string, any> = {};
      cursor.next = next;
      cursor = next;
    }
    cursor.password = "leaf-secret";

    let deepRecord: any;
    expect(() => {
      deepRecord = logger.build(LogLevel.info, "deep", undefined, deepRoot);
    }).not.toThrow();
    expect(deepRecord.meta.password).toBe("[REDACTED]");
    expect(() => JSON.stringify(deepRecord.meta)).not.toThrow();
    expect(JSON.stringify(deepRecord.meta)).toContain("[MaxDepth]");
    expect(deepRoot.password).toBe("root-secret");
    let depth = 0;
    let originalCursor: Record<string, any> = deepRoot;
    while (originalCursor.next) {
      depth += 1;
      originalCursor = originalCursor.next;
    }
    expect(depth).toBe(3000);
    expect(originalCursor.password).toBe("leaf-secret");
  });

  it("does not throw when logging circular meta through the console", () => {
    configure({ meta: true });
    const logger = new MiniLogger("Ctx");
    const circular: Record<string, any> = { token: "secret-token" };
    circular.self = circular;

    const calls = capture(() => {
      expect(() => logger.info("circular", circular)).not.toThrow();
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].output).toContain("[Circular]");
    expect(calls[0].output).not.toContain("secret-token");
    expect(circular.token).toBe("secret-token");
  });

  it("filters meta and messages in console raw and JSON output", () => {
    configure({ meta: true, filters: undefined, format: LoggingMode.RAW });
    const rawLogger = new MiniLogger("Ctx");
    const rawCalls = capture(() =>
      rawLogger.info("login token=secret-token", {
        token: "secret-token",
        nested: { apiKey: "key-abc" },
        userId: "u1",
      })
    );

    expect(rawCalls).toHaveLength(1);
    expect(rawCalls[0].method).toBe("log");
    expect(rawCalls[0].output).toContain("[REDACTED]");
    expect(rawCalls[0].output).not.toContain("secret-token");
    expect(rawCalls[0].output).not.toContain("key-abc");
    expect(rawCalls[0].output).toContain('"userId":"u1"');

    configure({ meta: true, filters: undefined, format: LoggingMode.JSON });
    const jsonLogger = new MiniLogger("Ctx");
    const jsonCalls = capture(() =>
      jsonLogger.info("login token=secret-token", {
        token: "secret-token",
        nested: { apiKey: "key-abc" },
        userId: "u1",
      })
    );

    expect(jsonCalls).toHaveLength(1);
    const parsed = JSON.parse(jsonCalls[0].output);
    expect(parsed.message).toBe("login [REDACTED]");
    expect(parsed.meta).toEqual({
      token: "[REDACTED]",
      nested: { apiKey: "[REDACTED]" },
      userId: "u1",
    });
  });

  it("keeps RedactingFilter usable directly", () => {
    const filter = new RedactingFilter();
    const config = {
      ...baseConfig(),
      redaction: { replacement: "[MASK]" },
    } as LoggingConfig;
    expect(filter.filter(config, "token=abc", ["Ctx"])).toBe("[MASK]");
    expect(
      filter.filterMeta(config, { token: "abc", userId: "u1" }, ["Ctx"])
    ).toEqual({ token: "[MASK]", userId: "u1" });
  });
});
