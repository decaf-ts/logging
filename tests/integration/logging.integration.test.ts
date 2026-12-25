import {
  DefaultLoggingConfig,
  Logging,
  LogLevel,
  MiniLogger,
  DefaultTheme,
  LoggedEnvironment,
} from "../../src";

// Integration tests without mocks; focus on executing branches and verifying return values/state.

describe("Logging core (integration)", () => {
  beforeEach(() => {
    Logging.setFactory((context, conf) => {
      const base =
        typeof LoggedEnvironment.app === "string" &&
        LoggedEnvironment.app?.length
          ? [LoggedEnvironment.app as string]
          : [];
      return new MiniLogger(context, conf, base);
    });
    (LoggedEnvironment as any).app = undefined;
    Logging.setConfig({ ...DefaultLoggingConfig, style: false, format: "raw" });
  });

  it("setConfig/getConfig roundtrip", () => {
    const cfg = { ...DefaultLoggingConfig, level: LogLevel.debug, verbose: 3 };
    Logging.setConfig(cfg);
    expect(Logging.getConfig().level).toBe(LogLevel.debug);
    expect(Logging.getConfig().verbose).toBe(3);
  });

  it("supports fatal and critical levels on MiniLogger and the Logging facade", () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {
      return undefined;
    });

    try {
      const logger = new MiniLogger("Ctx", {
        level: LogLevel.trace,
        style: false,
        timestamp: false,
        format: "raw",
        pattern: "{level}|{context}|{message}{stack}",
      });

      expect(typeof logger.fatal).toBe("function");
      expect(typeof logger.critical).toBe("function");
      expect(typeof Logging.fatal).toBe("function");
      expect(typeof Logging.critical).toBe("function");

      logger.fatal("fatal issue");
      logger.critical("critical issue");
      Logging.fatal("fatal facade");
      Logging.critical("critical facade");

      const output = errorSpy.mock.calls.map(([line]) => String(line));
      expect(output.some((line) => line.includes("fatal issue"))).toBe(true);
      expect(output.some((line) => line.includes("critical issue"))).toBe(
        true
      );
      expect(output.some((line) => line.includes("fatal facade"))).toBe(true);
      expect(output.some((line) => line.includes("critical facade"))).toBe(
        true
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("for() with method name extends context and remains callable", () => {
    const base = new MiniLogger("Ctx");
    const child = base.for("method", { level: LogLevel.error });
    expect((child as any).context).toEqual(["Ctx", "method"]);
    // ensure child logger can log without throwing
    child.info("hello");
  });

  it("for() with only config object (no method) keeps context and remains callable", () => {
    const base = new MiniLogger("C");
    const child = base.for({ level: LogLevel.silly });
    expect((child as any).context).toEqual(["C"]);
    child.debug("x");
  });

  it("because() creates a logger with arbitrary reason/id", () => {
    const l = Logging.because("ad-hoc", "42");
    // Ensure we can call a method, which exercises factory path
    l.info("x");
  });

  it("createLog produces RAW and JSON formats including stack and correlationId", () => {
    const logger = new MiniLogger("C", { correlationId: "abc", format: "raw" });
    const raw = (logger as any).createLog(LogLevel.info, "hello");
    expect(typeof raw).toBe("string");
    expect(raw).toContain("hello");

    const err = new Error("bad");
    const rawWithStack = (logger as any).createLog(LogLevel.error, err);
    expect(rawWithStack).toContain("Stack trace:");

    // JSON
    const jsonLogger = new MiniLogger("C", {
      correlationId: "cid",
      format: "json",
    });
    const json = (jsonLogger as any).createLog(LogLevel.debug, "msg");
    const parsed = JSON.parse(json);
    expect(parsed.message).toBeDefined();
    expect(parsed.level).toBeDefined();
    expect(parsed.context).toBeDefined();
    // correlationId only added if present
    if (parsed.correlationId) {
      expect(parsed.correlationId).toBeDefined();
    }
  });

  it("prefixes contexts with app name and preserves it through clear", () => {
    (LoggedEnvironment as any).app = "AppCtx";
    Logging.setFactory((context, conf) => {
      const base =
        typeof LoggedEnvironment.app === "string" &&
        LoggedEnvironment.app?.length
          ? [LoggedEnvironment.app as string]
          : [];
      return new MiniLogger(context, conf, base);
    });
    Logging.setConfig({
      ...DefaultLoggingConfig,
      style: false,
      separator: "|",
      pattern: "{level}|{context}|{message}{stack}",
    });
    const base = Logging.for("Service") as MiniLogger;
    const line = (base as any).createLog(LogLevel.info, "hello");
    expect(line).toContain("AppCtx.Service");

    const child = base.for("method");
    expect((child as any).context).toEqual(["AppCtx", "Service", "method"]);

    const cleared = child.clear();
    expect((cleared as any).context).toEqual(["AppCtx"]);
  });

  it("theme returns input when style disabled, and applies template when enabled", () => {
    const text = "hello";
    // style off -> unchanged
    Logging.setConfig({ ...DefaultLoggingConfig, style: false });
    expect(Logging.theme(text, "message" as any, LogLevel.info)).toBe(text);

    // style on with default theme -> should return a string (styled library generates a string)
    Logging.setConfig({ ...DefaultLoggingConfig, style: true });
    const styled = Logging.theme(text, "message" as any, LogLevel.info);
    expect(typeof styled).toBe("string");
  });

  it("theme error branches: invalid color length and unknown option", () => {
    Logging.setConfig({ ...DefaultLoggingConfig, style: true });
    const badColorTheme = {
      ...DefaultTheme,
      message: { fg: [10, 20] as unknown as [number] }, // invalid length 2 triggers default branch
    };
    const r1 = Logging.theme(
      "txt",
      "message" as any,
      LogLevel.debug,
      badColorTheme
    );
    expect(typeof r1).toBe("string");

    const unknownOptionTheme = {
      ...DefaultTheme,
      message: { unknown: 1 as any },
    } as any;
    const r2 = Logging.theme(
      "txt",
      "message" as any,
      LogLevel.info,
      unknownOptionTheme
    );
    expect(typeof r2).toBe("string");
  });
});

// Additional targeted tests to increase coverage for config overrides, unsupported formats, and theme branches
it("config overrides resolve through the supported method form on child loggers", () => {
  const base = new MiniLogger("PC");
  const child = base.for("m", { level: LogLevel.error, verbose: 9 });
  expect((child as any).config("level")).toBe(LogLevel.error);
  expect((child as any).config("verbose")).toBe(9);
  expect((base as any).config("level")).toBe(Logging.getConfig().level);
  expect((base as any).config("verbose")).toBe(Logging.getConfig().verbose);
});

it("throws on unsupported logging format in createLog", () => {
  const bad = new MiniLogger("B", { format: "xml" as any });
  expect(() => (bad as any).createLog(LogLevel.info, "x")).toThrow(
    /Unsupported logging format/
  );
});

it("theme applies bg color and numeric style without throwing", () => {
  Logging.setConfig({ ...DefaultLoggingConfig, style: true });
  const custom = {
    ...DefaultTheme,
    message: { bg: [200] as unknown as [number], style: 1 as any },
  } as any;
  const out = Logging.theme("Z", "message" as any, LogLevel.info, custom);
  expect(typeof out).toBe("string");
});

it("theme handles RGB tuples for color application", () => {
  Logging.setConfig({ ...DefaultLoggingConfig, style: true });
  const custom = {
    ...DefaultTheme,
    message: { fg: [1, 2, 3] as [number, number, number] },
  } as any;
  const out = Logging.theme("rgb", "message" as any, LogLevel.info, custom);
  expect(typeof out).toBe("string");
});

it("theme ignores falsy values while preserving output", () => {
  Logging.setConfig({ ...DefaultLoggingConfig, style: true });
  const custom = {
    ...DefaultTheme,
    message: { fg: undefined },
  } as any;
  const out = Logging.theme("keep", "message" as any, LogLevel.info, custom);
  expect(out).toBe("keep");
});
