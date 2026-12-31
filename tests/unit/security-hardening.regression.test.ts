import {
  DefaultLoggingConfig,
  DefaultRedactionReplacement,
  LogLevel,
  Logging,
  LoggingConfig,
  LoggingMode,
  MiniLogger,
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
  filters: undefined,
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

describe("Logging security hardening regressions (unit)", () => {
  beforeEach(() => configure());
  afterEach(() => configure());

  it("redacts default string pattern samples including JSON and header forms", () => {
    configure({ meta: true, filters: undefined });
    const logger = new ProbeLogger("Ctx");
    const samples: Array<{ text: string; secrets: string[]; keys?: string[] }> = [
      {
        text: '{"accessToken":"secretvalue"}',
        secrets: ["secretvalue"],
        keys: ["accessToken"],
      },
      {
        text: '{"token":"secretvalue"}',
        secrets: ["secretvalue"],
        keys: ["token"],
      },
      {
        text: '{"password":"secretvalue"}',
        secrets: ["secretvalue"],
        keys: ["password"],
      },
      {
        text: '{"password":"..."}',
        secrets: ["..."],
        keys: ["password"],
      },
      {
        text: '{"authorization":"Basic dXNlcjpwYXNz"}',
        secrets: ["Basic dXNlcjpwYXNz", "dXNlcjpwYXNz"],
        keys: ["authorization"],
      },
      { text: "DB_PASSWORD=hunter2", secrets: ["hunter2"] },
      { text: "client_secret=abc123", secrets: ["abc123"] },
      { text: "my_access_token=abc123", secrets: ["abc123"] },
      {
        text: "Cookie: sessionid=abc123",
        secrets: ["sessionid=abc123", "abc123"],
      },
      {
        text: "set-cookie: sessionid=abc123",
        secrets: ["sessionid=abc123", "abc123"],
      },
    ];

    samples.forEach(({ text, secrets, keys }) => {
      const messageRecord = logger.build(LogLevel.info, text);
      expect(messageRecord.filteredMessage).not.toBe(text);
      secrets.forEach((secret) => {
        expect(messageRecord.filteredMessage).not.toContain(secret);
      });
      (keys || []).forEach((key) => {
        expect(messageRecord.filteredMessage).not.toContain(key);
      });
      expect(messageRecord.filteredMessage).toContain(
        DefaultRedactionReplacement
      );

      const metaRecord = logger.build(LogLevel.info, "ok", undefined, {
        note: text,
      });
      const metaString = JSON.stringify(metaRecord.meta);
      secrets.forEach((secret) => expect(metaString).not.toContain(secret));
      (keys || []).forEach((key) => {
        expect(metaRecord.meta.note).not.toContain(key);
      });
      expect(metaRecord.meta.note).toContain(DefaultRedactionReplacement);
    });
  });

  it("redacts sensitive JSON strings nested in metadata values", () => {
    configure({ meta: true, filters: undefined });
    const logger = new ProbeLogger("Ctx");

    const record = logger.build(LogLevel.info, "ok", undefined, {
      payload: '{"accessToken":"secret"}',
      header: "Cookie: sessionid=abc123",
      userId: "u1",
    });

    expect(record.meta).toEqual({
      payload: "{[REDACTED]}",
      header: "[REDACTED]",
      userId: "u1",
    });
    const serialized = JSON.stringify(record.meta);
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("accessToken");
    expect(serialized).not.toContain("sessionid");
    expect(serialized).not.toContain("abc123");
  });

  it("keeps previously asserted message samples exactly replaced", () => {
    configure({ meta: true, filters: undefined });
    const logger = new ProbeLogger("Ctx");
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
      const record = logger.build(LogLevel.info, sample);
      expect(record.filteredMessage).toBe(DefaultRedactionReplacement);
    });
  });

  it("redacts structured key matching variants and preserves non-sensitive keys", () => {
    configure({ meta: true, filters: undefined });
    const logger = new ProbeLogger("Ctx");

    const record = logger.build(LogLevel.info, "ok", undefined, {
      clientSecret: "client-secret-value",
      PASSWORD_HASH: "password-hash-value",
      userPassword: "user-password-value",
      credentials: { value: "credentials-value" },
      headers: { "x-api-key": "header-api-key-value" },
      X_Custom: "custom-ok",
      userId: "user-1",
    });

    expect(record.meta).toEqual({
      clientSecret: "[REDACTED]",
      PASSWORD_HASH: "[REDACTED]",
      userPassword: "[REDACTED]",
      credentials: "[REDACTED]",
      headers: { "x-api-key": "[REDACTED]" },
      X_Custom: "custom-ok",
      userId: "user-1",
    });
    const serialized = JSON.stringify(record.meta);
    [
      "client-secret-value",
      "password-hash-value",
      "user-password-value",
      "credentials-value",
      "header-api-key-value",
    ].forEach((secret) => expect(serialized).not.toContain(secret));
  });

  it("strips own toJSON and __proto__ meta keys without leaking or polluting", () => {
    configure({ meta: true, filters: undefined });
    const logger = new ProbeLogger("Ctx");

    const meta: Record<string, any> = {
      userId: "u1",
      toJSON() {
        return { token: "TOJSON_SECRET", password: "TOJSON_PASSWORD" };
      },
      nested: {
        safe: "kept",
        toJSON() {
          return { token: "NESTED_TOJSON_SECRET" };
        },
      },
    };
    Object.defineProperty(meta.nested, "__proto__", {
      value: { toJSON: () => ({ token: "NESTED_PROTO_SECRET" }) },
      enumerable: true,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(meta, "__proto__", {
      value: { toJSON: () => ({ token: "PROTO_SECRET" }) },
      enumerable: true,
      configurable: true,
      writable: true,
    });

    const record = logger.build(LogLevel.info, "bypass", undefined, meta);

    expect(record.meta).toEqual({
      userId: "u1",
      nested: { safe: "kept" },
    });
    expect(record.meta).not.toHaveProperty("toJSON");
    expect(Object.prototype.hasOwnProperty.call(record.meta, "__proto__")).toBe(
      false
    );
    expect(Object.getPrototypeOf(record.meta)).toBe(Object.prototype);
    expect(record.meta.toJSON).toBeUndefined();
    expect(Object.getPrototypeOf(record.meta.nested)).toBe(Object.prototype);
    expect(
      Object.prototype.hasOwnProperty.call(record.meta.nested, "__proto__")
    ).toBe(false);
    const serialized = JSON.stringify(record.meta);
    expect(serialized).not.toContain("SECRET");
    expect(serialized).not.toContain("toJSON");
    expect(serialized).not.toContain("__proto__");
    expect(({} as Record<string, unknown>).token).toBeUndefined();
  });

  it("fails closed on throwing and revoked proxies alongside redacted siblings", () => {
    configure({ meta: true, filters: undefined });
    const logger = new ProbeLogger("Ctx");
    const throwingProxy = new Proxy(
      { inner: "proxy-inner-secret" },
      {
        getPrototypeOf() {
          throw new Error("getPrototypeOf boom");
        },
      }
    );
    const revoked = Proxy.revocable(
      { inner: "revoked-inner-secret" },
      {}
    );
    revoked.revoke();
    const meta = {
      token: "sibling-secret",
      throwing: throwingProxy,
      revoked: revoked.proxy,
      userId: "u1",
    };

    let record: any;
    expect(() => {
      record = logger.build(LogLevel.info, "proxies", undefined, meta);
    }).not.toThrow();

    expect(record.meta.token).toBe("[REDACTED]");
    expect(record.meta.userId).toBe("u1");
    expect(record.meta.throwing).toBe("[Unreadable]");
    expect(record.meta.revoked).toBe("[Unreadable]");
    const serialized = JSON.stringify(record.meta);
    expect(serialized).not.toContain("sibling-secret");
    expect(serialized).not.toContain("proxy-inner-secret");
    expect(serialized).not.toContain("revoked-inner-secret");

    const calls = capture(() => {
      expect(() => logger.info("proxies", meta)).not.toThrow();
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain("sibling-secret");
    expect(calls[0]).not.toContain("proxy-inner-secret");
    expect(calls[0]).not.toContain("revoked-inner-secret");
  });

  it("produces JSON-safe metadata for opaque, function, symbol and error values", () => {
    configure({ meta: true, filters: undefined });
    const logger = new ProbeLogger("Ctx");
    const circularError = new Error("Bearer error-secret");
    (circularError as any).self = circularError;
    (circularError as any).token = "error-token-secret";
    const symbolKey = Symbol("symbol-key-secret");
    const meta: Record<string | symbol, unknown> = {
      big: 10n,
      fn: () => "function-secret",
      sym: Symbol("symbol-secret"),
      [symbolKey]: "symbol-key-value-secret",
      map: new Map([["secret", "map-secret"]]),
      set: new Set(["set-secret"]),
      date: new Date("2024-01-01T00:00:00.000Z"),
      error: circularError,
      token: "top-secret",
    };

    let record: any;
    expect(() => {
      record = logger.build(LogLevel.info, "safe", undefined, meta);
    }).not.toThrow();
    expect(() => JSON.stringify(record.meta)).not.toThrow();

    const parsed = JSON.parse(JSON.stringify(record.meta));
    expect(parsed.big).toBe("10");
    expect(parsed.map).toBe("[Map size=1]");
    expect(parsed.set).toBe("[Set size=1]");
    expect(parsed.date).toBe("2024-01-01T00:00:00.000Z");
    expect(parsed.error).toMatchObject({
      name: "Error",
      message: "[REDACTED]",
    });
    expect(parsed.error.stack).toContain("[REDACTED]");
    expect(parsed.token).toBe("[REDACTED]");
    expect(parsed).not.toHaveProperty("fn");
    expect(parsed).not.toHaveProperty("sym");
    expect(Object.getOwnPropertySymbols(record.meta)).toHaveLength(0);
    const serialized = JSON.stringify(record.meta);
    [
      "error-secret",
      "error-token-secret",
      "function-secret",
      "symbol-secret",
      "symbol-key-value-secret",
      "map-secret",
      "set-secret",
      "top-secret",
    ].forEach((secret) => expect(serialized).not.toContain(secret));
  });

  it("keeps 3000 and 5000 deep metadata JSON-safe and redacted", () => {
    configure({ meta: true, filters: undefined });
    const logger = new ProbeLogger("Ctx");

    [3000, 5000].forEach((depth) => {
      const rootSecret = `root-secret-${depth}`;
      const leafSecret = `leaf-secret-${depth}`;
      const deep: Record<string, any> = { token: rootSecret };
      let cursor = deep;
      for (let index = 0; index < depth; index += 1) {
        const next: Record<string, any> = {};
        cursor.next = next;
        cursor = next;
      }
      cursor.password = leafSecret;

      let record: any;
      expect(() => {
        record = logger.build(LogLevel.info, "deep", undefined, deep);
      }).not.toThrow();
      expect(record.meta.token).toBe("[REDACTED]");

      let serialized = "";
      expect(() => {
        serialized = JSON.stringify(record.meta);
      }).not.toThrow();
      expect(serialized).toContain("[MaxDepth]");
      expect(serialized).not.toContain(rootSecret);
      expect(serialized).not.toContain(leafSecret);
      expect(deep.token).toBe(rootSecret);
    });
  });

  it("isolates transports with throwing log, write, flush and close accessors", async () => {
    configure({ meta: false, filters: [] });
    const healthyRecord = { log: jest.fn() };
    const healthyWrite = { write: jest.fn() };
    const throwingLogGetter = {
      get log(): never {
        throw new Error("log getter boom");
      },
    };
    const throwingWriteGetter = {
      get write(): never {
        throw new Error("write getter boom");
      },
    };
    const throwingFlushClose = {
      log: jest.fn(),
      get flush(): never {
        throw new Error("flush getter boom");
      },
      get close(): never {
        throw new Error("close getter boom");
      },
    };
    const logger = new MiniLogger("Ctx", {
      transports: [
        throwingLogGetter,
        healthyRecord,
        throwingWriteGetter,
        healthyWrite,
        throwingFlushClose,
      ],
    });
    const logSpy = jest.spyOn(console, "log").mockImplementation();

    expect(() => logger.info("still here")).not.toThrow();
    expect(healthyRecord.log).toHaveBeenCalledTimes(1);
    expect(healthyWrite.write).toHaveBeenCalledTimes(1);
    expect(throwingFlushClose.log).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledTimes(1);

    const healthyFlush = jest.fn(async () => undefined);
    const flushLogger = new MiniLogger("Ctx", {
      transports: [
        {
          log: jest.fn(),
          get flush(): never {
            throw new Error("flush getter boom");
          },
        },
        { log: jest.fn(), flush: healthyFlush },
      ],
    });
    await expect(flushLogger.flush()).resolves.toBeUndefined();
    expect(healthyFlush).toHaveBeenCalledTimes(1);

    const healthyClose = jest.fn();
    const closeLogger = new MiniLogger("Ctx", {
      transports: [
        {
          log: jest.fn(),
          get close(): never {
            throw new Error("close getter boom");
          },
        },
        { log: jest.fn(), close: healthyClose },
      ],
    });
    expect(() => closeLogger.close()).not.toThrow();
    expect(healthyClose).toHaveBeenCalledTimes(1);
    logSpy.mockRestore();
  });
});
