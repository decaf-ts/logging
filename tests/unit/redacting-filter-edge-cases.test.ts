import {
  LoggingConfig,
  RedactingFilter,
  sanitizeMeta,
} from "../../src";

const configWith = (redaction?: Record<string, unknown>): LoggingConfig =>
  ({ redaction } as unknown as LoggingConfig);

describe("RedactingFilter edge cases (unit)", () => {
  it("skips non-string, empty and invalid keys and patterns", () => {
    const filter = new RedactingFilter();
    const config = configWith({
      keys: [null, 42, "", "token", { nested: true }],
      patterns: ["", null, 7, "[invalid(", "secret-[0-9]+"],
      replacement: "[M]",
    });

    expect(filter.filter(config, "value secret-123 token=abc", [])).toBe(
      "value [M] token=abc"
    );

    const meta = filter.filterMeta(
      config,
      { token: "abc", other: "secret-456", userId: "u1" },
      []
    );
    expect(meta).toEqual({ token: "[M]", other: "[M]", userId: "u1" });
  });

  it("returns inputs unchanged when redaction is disabled directly", () => {
    const filter = new RedactingFilter();
    const config = configWith({ enabled: false, replacement: "[M]" });

    expect(filter.filter(config, "password=secret", [])).toBe(
      "password=secret"
    );

    const meta = { password: "secret" };
    expect(filter.filterMeta(config, meta, [])).toBe(meta);
  });

  it("normalizes opaque metadata values fail-closed", () => {
    const filter = new RedactingFilter();
    const config = configWith({ replacement: "[M]" });

    const err = new Error("password=abc");
    const fallbackErr = new Error("ignored");
    Object.defineProperty(fallbackErr, "name", {
      value: "",
      configurable: true,
    });
    Object.defineProperty(fallbackErr, "message", {
      value: undefined,
      configurable: true,
    });
    Object.defineProperty(fallbackErr, "stack", {
      value: 123,
      configurable: true,
    });
    Object.defineProperty(fallbackErr, "code", {
      value: 123n,
      configurable: true,
    });

    const stringCodeErr = new Error("plain");
    Object.defineProperty(stringCodeErr, "code", {
      value: "password=abc",
      enumerable: true,
      configurable: true,
    });

    const numberCodeErr = new Error("plain");
    Object.defineProperty(numberCodeErr, "code", {
      value: 7,
      enumerable: true,
      configurable: true,
    });

    const brokenDate = new Proxy(new Date(), {});

    const meta = filter.filterMeta(
      config,
      {
        when: new Date("2024-01-01T00:00:00.000Z"),
        invalidDate: new Date(NaN),
        regex: /token=abc/i,
        err,
        fallbackErr,
        stringCodeErr,
        numberCodeErr,
        buffer: new ArrayBuffer(8),
        view: new Uint8Array([1, 2, 3]),
        map: new Map([["a", 1]]),
        set: new Set([1, 2]),
        brokenDate,
      } as any,
      []
    ) as Record<string, any>;

    expect(meta.when).toBe("2024-01-01T00:00:00.000Z");
    expect(meta.invalidDate).toBe("Invalid Date");
    expect(meta.regex).toBe("/[M]");
    expect(meta.err).toEqual({
      name: "Error",
      message: "[M]",
      stack: expect.stringContaining("[M]"),
    });
    expect(meta.fallbackErr).toEqual({
      name: "Error",
      message: "",
      code: "123",
    });
    expect(meta.stringCodeErr).toEqual({
      name: "Error",
      message: "plain",
      stack: expect.any(String),
      code: "[M]",
    });
    expect(meta.numberCodeErr.code).toBe(7);
    expect(meta.buffer).toBe("[ArrayBuffer 8]");
    expect(meta.view).toBe("[ArrayBufferView 3]");
    expect(meta.map).toBe("[Map size=1]");
    expect(meta.set).toBe("[Set size=2]");
    expect(meta.brokenDate).toBe("[M]");
  });

  it("preserves shared references, handles array roots and unreadable getters", () => {
    const filter = new RedactingFilter();
    const config = configWith({ replacement: "[M]" });

    const shared = { token: "secret", label: "shared" };
    const result = filter.filterMeta(
      config,
      { first: shared, second: shared } as any,
      []
    ) as Record<string, any>;
    expect(result.first).toEqual({ token: "[M]", label: "shared" });
    expect(result.second).toEqual({ token: "[M]", label: "shared" });
    expect(result.first).toBe(result.second);

    const arrayResult = filter.filterMeta(
      config,
      [{ token: "secret" }] as any,
      []
    ) as any[];
    expect(Array.isArray(arrayResult)).toBe(true);
    expect(arrayResult).toEqual([{ token: "[M]" }]);

    const throwingMeta: Record<string, unknown> = {};
    Object.defineProperty(throwingMeta, "note", {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error("unreadable");
      },
    });
    expect(filter.filterMeta(config, throwingMeta as any, [])).toEqual({
      note: "[M]",
    });
    expect(
      filter.filterMeta(
        configWith({ replacement: "" }),
        throwingMeta as any,
        []
      )
    ).toEqual({ note: "[Unreadable]" });
  });

  it("fails closed for hostile metadata containers and invalid redaction config", () => {
    const filter = new RedactingFilter();

    const keyless = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("no keys");
        },
      }
    );
    expect(sanitizeMeta(keyless as any)).toEqual({});

    const revokedRoot = Proxy.revocable({}, {});
    revokedRoot.revoke();
    expect(sanitizeMeta(revokedRoot.proxy as any)).toEqual({
      unreadable: "[Unreadable]",
    });

    const nestedRevocable = Proxy.revocable({}, {});
    const nested = { nested: nestedRevocable.proxy };
    nestedRevocable.revoke();
    expect(sanitizeMeta(nested as any)).toEqual({
      nested: "[Unreadable]",
    });

    const revokedKeys = Proxy.revocable([], {});
    revokedKeys.revoke();
    expect(
      filter.filterMeta(
        configWith({ keys: revokedKeys.proxy, replacement: "[M]" }),
        { a: 1 },
        []
      )
    ).toEqual({ unreadable: "[M]" });

    const revokedKeysEmpty = Proxy.revocable([], {});
    revokedKeysEmpty.revoke();
    expect(
      filter.filterMeta(
        configWith({ keys: revokedKeysEmpty.proxy, replacement: "" }),
        { a: 1 },
        []
      )
    ).toEqual({ unreadable: "[Unreadable]" });
  });
});
