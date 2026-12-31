import { types } from "util";
import {
  DefaultLoggingConfig,
  Environment,
  LoggedEnvironment,
  Logging,
  MiniLogger,
} from "../../src";

const resetConfig = () => {
  Logging.setConfig({ ...DefaultLoggingConfig, filters: [] });
};

const findProxyPaths = (
  value: unknown,
  seen = new WeakSet<object>(),
  path = "$"
): string[] => {
  if (!value || typeof value !== "object") return [];
  if (types.isProxy(value)) return [path];
  if (seen.has(value)) return [];
  seen.add(value);
  const findings: string[] = [];
  for (const key of Object.keys(value as Record<string, unknown>)) {
    findings.push(
      ...findProxyPaths(
        (value as Record<string, unknown>)[key],
        seen,
        `${path}.${key}`
      )
    );
  }
  return findings;
};

const hashObject = (value: unknown, seen = new WeakSet<object>()): string => {
  if (value === null) return "null";
  if (typeof value === "function")
    return `function:${(value as { name?: string }).name || "anonymous"}`;
  if (typeof value !== "object") return `${typeof value}:${String(value)}`;
  const object = value as object;
  if (seen.has(object)) return "[circular]";
  seen.add(object);
  try {
    if (Array.isArray(object))
      return `[${object.map((entry) => hashObject(entry, seen)).join(",")}]`;
    const record = object as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${hashObject(record[key], seen)}`)
      .join(",")}}`;
  } finally {
    seen.delete(object);
  }
};

describe("Logging config-snapshot regression (unit)", () => {
  beforeEach(() => {
    resetConfig();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("does not expose snapshot caches or Environment proxies on logger own enumerable keys", () => {
    const logger = new MiniLogger("Ctx", { verbose: 1 });
    const child = logger.for("method", { verbose: 2 });

    for (const target of [logger, child]) {
      expect((target as any).getConfigSnapshot()).toBeDefined();
      expect((target as any)._configCache).toBeUndefined();

      const keys = Object.keys(target);
      expect(keys).not.toContain("_configCache");
      expect(keys).not.toContain("conf");
      expect(keys.filter((key) => /cache|snapshot|config/i.test(key))).toEqual(
        []
      );

      const confDescriptor = Object.getOwnPropertyDescriptor(target, "conf");
      expect(confDescriptor?.enumerable).toBe(false);
      expect(findProxyPaths(target)).toEqual([]);
      for (const key of keys) {
        expect(findProxyPaths((target as any)[key])).toEqual([]);
      }
    }
  });

  it("hashes MiniLogger and context-override objects without Environment traversal", () => {
    const logger = new MiniLogger("Ctx", { verbose: 1 });
    expect((logger as any).getConfigSnapshot()).toBeDefined();
    const child = logger.for("method", { verbose: 2 });
    expect((child as any).getConfigSnapshot()).toBeDefined();

    const hasRuntimePathSpy = jest.spyOn(
      Environment as any,
      "hasRuntimePath"
    );
    const getRuntimeChildKeysSpy = jest.spyOn(
      Environment as any,
      "getRuntimeChildKeys"
    );
    const buildEnvProxySpy = jest.spyOn(
      Environment as any,
      "buildEnvProxy"
    );
    const readRuntimeForPathSpy = jest.spyOn(
      Environment as any,
      "readRuntimeForPath"
    );

    const start = Date.now();
    const loggerHash = hashObject(logger);
    const overrideHash = hashObject({ logger });
    const childHash = hashObject({ logger: child });
    const elapsed = Date.now() - start;

    expect(loggerHash).toBe(hashObject(logger));
    expect(overrideHash).toBe(hashObject({ logger }));
    expect(childHash).toBe(hashObject({ logger: child }));
    expect(elapsed).toBeLessThan(1000);

    expect(hasRuntimePathSpy).not.toHaveBeenCalled();
    expect(getRuntimeChildKeysSpy).not.toHaveBeenCalled();
    expect(buildEnvProxySpy).not.toHaveBeenCalled();
    expect(readRuntimeForPathSpy).not.toHaveBeenCalled();
  });

  it("keeps Logging.getConfig limited to logging keys with no Environment proxies after accumulate", () => {
    const logger = new MiniLogger("Ctx", { verbose: 1 });
    expect((logger as any).getConfigSnapshot()).toBeDefined();

    Logging.setConfig({
      ...DefaultLoggingConfig,
      filters: [],
      redaction: {
        enabled: true,
        replacement: "[MASKED]",
        keys: ["password"],
        patterns: ["Bearer"],
      },
    });

    LoggedEnvironment.accumulate({
      database: {
        url: "postgres://user:pass@localhost/db",
        password: "db-secret-password",
      },
      apiKey: "sk-live-secret-key",
      unrelated: {
        nested: {
          token: "nested-secret-token",
        },
      },
    });

    const snapshot = Logging.getConfig();
    const allowedKeys = new Set([
      ...Object.keys(DefaultLoggingConfig),
      "app",
      "correlationId",
      "transports",
      "pinoOptions",
    ]);

    const keys = Object.keys(snapshot);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(allowedKeys.has(key)).toBe(true);
    }
    for (const key of ["database", "apiKey", "unrelated"]) {
      expect(keys).not.toContain(key);
      expect((snapshot as any)[key]).toBeUndefined();
    }

    expect(findProxyPaths(snapshot)).toEqual([]);
    expect(types.isProxy(snapshot.theme)).toBe(false);
    expect(types.isProxy((snapshot.theme as any).logLevel)).toBe(false);
    expect(types.isProxy(snapshot.redaction)).toBe(false);
    expect(types.isProxy(snapshot.redaction?.keys)).toBe(false);
    expect(types.isProxy(snapshot.redaction?.patterns)).toBe(false);
    expect(Object.getPrototypeOf(snapshot)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(snapshot.theme)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(snapshot.redaction)).toBe(Object.prototype);
    expect(Array.isArray(snapshot.redaction?.keys)).toBe(true);
    expect(snapshot.redaction?.keys).toEqual(["password"]);
    expect(Array.isArray(snapshot.redaction?.patterns)).toBe(true);
    expect(snapshot.redaction?.patterns).toEqual(["Bearer"]);

    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain("db-secret-password");
    expect(serialized).not.toContain("sk-live-secret-key");
    expect(serialized).not.toContain("nested-secret-token");
    expect(Logging.getConfigRef()).toBe(LoggedEnvironment);
  });
});
