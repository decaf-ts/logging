import {
  DefaultLoggingConfig,
  LoggedEnvironment,
  Logging,
  LoggingMode,
  LogLevel,
  MiniLogger,
  PatternFilter,
  stripReservedLogMeta,
} from "../../src";

const originalApp = (LoggedEnvironment as any).app;

const resetConfig = () => {
  Logging.setConfig({ ...DefaultLoggingConfig, filters: [] });
  (LoggedEnvironment as any).app = undefined;
};

describe("Logging config snapshot and record capture (unit)", () => {
  beforeEach(() => {
    resetConfig();
  });

  afterAll(() => {
    resetConfig();
    (LoggedEnvironment as any).app = originalApp;
  });

  describe("Logging.getConfig", () => {
    it("returns a frozen snapshot whose mutation cannot change Logging state", () => {
      const snapshot = Logging.getConfig();

      expect(Object.isFrozen(snapshot)).toBe(true);
      expect(() => {
        (snapshot as any).level = LogLevel.debug;
      }).toThrow(TypeError);
      expect(() => {
        (snapshot as any).injected = true;
      }).toThrow(TypeError);

      expect(Logging.getConfig().level).toBe(DefaultLoggingConfig.level);
      expect((Logging.getConfig() as any).injected).toBeUndefined();
      expect(Logging.getConfig()).not.toBe(Logging.getConfigRef());
    });

    it("returns a stable cached snapshot until the config version changes", () => {
      const first = Logging.getConfig();
      expect(Logging.getConfig()).toBe(first);

      Logging.setConfig({ level: LogLevel.debug });
      const second = Logging.getConfig();

      expect(second).not.toBe(first);
      expect(second.level).toBe(LogLevel.debug);
      expect(first.level).toBe(DefaultLoggingConfig.level);
      expect(Logging.getConfig()).toBe(second);
    });

    it("reflects direct LoggedEnvironment mutations in the next snapshot", () => {
      const before = Logging.getConfig();
      expect(before.app).toBeUndefined();

      (LoggedEnvironment as any).app = "DirectApp";
      const afterApp = Logging.getConfig();
      expect(afterApp).not.toBe(before);
      expect(afterApp.app).toBe("DirectApp");

      (LoggedEnvironment as any).level = LogLevel.trace;
      const afterLevel = Logging.getConfig();
      expect(afterLevel).not.toBe(afterApp);
      expect(afterLevel.level).toBe(LogLevel.trace);
    });

    it("keeps getConfigRef live and advances the version on config/environment mutations", () => {
      const ref = Logging.getConfigRef();
      expect(ref).toBe(LoggedEnvironment);

      const v0 = Logging.getConfigVersion();
      Logging.setConfig({ verbose: 2 });
      const v1 = Logging.getConfigVersion();
      expect(v1).toBeGreaterThan(v0);

      (ref as any).app = "RefApp";
      const v2 = Logging.getConfigVersion();
      expect(v2).toBeGreaterThan(v1);
      expect(Logging.getConfig().app).toBe("RefApp");

      (ref as any).level = LogLevel.warn;
      const v3 = Logging.getConfigVersion();
      expect(v3).toBeGreaterThan(v2);
      expect(Logging.getConfig().level).toBe(LogLevel.warn);
      expect(Logging.getConfigRef()).toBe(ref);
    });
  });

  describe("MiniLogger.getConfigSnapshot", () => {
    it("caches each logger snapshot until the config version changes", () => {
      Logging.setConfig({
        ...DefaultLoggingConfig,
        level: LogLevel.info,
        filters: [],
      });
      const child = new MiniLogger("Ctx").for("method", { verbose: 2 });

      const first = (child as any).getConfigSnapshot();
      expect((child as any).getConfigSnapshot()).toBe(first);
      expect(first.level).toBe(LogLevel.info);
      expect(first.verbose).toBe(2);

      Logging.setConfig({ level: LogLevel.debug });
      const second = (child as any).getConfigSnapshot();
      expect(second).not.toBe(first);
      expect(second.level).toBe(LogLevel.debug);
      expect(second.verbose).toBe(2);
      expect((child as any).getConfigSnapshot()).toBe(second);
      expect(first.level).toBe(LogLevel.info);

      (LoggedEnvironment as any).app = "EnvApp";
      const third = (child as any).getConfigSnapshot();
      expect(third).not.toBe(second);
      expect(third.app).toBe("EnvApp");
    });

    it("invalidates the logger snapshot cache on setConfig and keeps prior records intact", () => {
      Logging.setConfig({
        ...DefaultLoggingConfig,
        format: LoggingMode.RAW,
        pattern: "{message}",
        meta: true,
        filters: [],
      });
      const logger = new MiniLogger("Ctx", { level: LogLevel.error });
      const beforeSnapshot = (logger as any).getConfigSnapshot();
      const beforeRecord = (logger as any).buildRecord(
        LogLevel.error,
        "before"
      );

      logger.setConfig({ pattern: "{level}:{message}" });

      const afterSnapshot = (logger as any).getConfigSnapshot();
      expect(afterSnapshot).not.toBe(beforeSnapshot);
      expect(beforeSnapshot.pattern).toBe("{message}");
      expect(afterSnapshot.pattern).toBe("{level}:{message}");
      expect((logger as any).renderRecord(beforeRecord)).toBe("before");

      const afterRecord = (logger as any).buildRecord(
        LogLevel.error,
        "after"
      );
      expect((logger as any).renderRecord(afterRecord)).toBe("ERROR:after");
    });
  });

  describe("record build capture and fast path", () => {
    it("captures config at record build time", () => {
      Logging.setConfig({
        ...DefaultLoggingConfig,
        level: LogLevel.info,
        format: LoggingMode.RAW,
        pattern: "{message}",
        meta: true,
        filters: [],
      });
      const logger = new MiniLogger("Ctx");

      const first = (logger as any).buildRecord(LogLevel.info, "first");
      expect(first.config.level).toBe(LogLevel.info);
      expect(first.config.pattern).toBe("{message}");
      expect(Object.isFrozen(first.config)).toBe(true);
      expect((logger as any).buildRecord(LogLevel.info, "again").config).toBe(
        first.config
      );

      Logging.setConfig({ level: LogLevel.debug, pattern: "{level}:{message}" });
      const second = (logger as any).buildRecord(LogLevel.debug, "second");

      expect(first.config.level).toBe(LogLevel.info);
      expect(first.config.pattern).toBe("{message}");
      expect(second.config.level).toBe(LogLevel.debug);
      expect(second.config.pattern).toBe("{level}:{message}");
      expect((logger as any).renderRecord(first)).toBe("first");
      expect((logger as any).renderRecord(second)).toBe("DEBUG:second");
    });

    it("does not emit disabled levels and resolves level from the cached snapshot", () => {
      Logging.setConfig({
        ...DefaultLoggingConfig,
        level: LogLevel.info,
        filters: [],
      });
      const logger = new MiniLogger("Ctx");
      const debugSpy = jest
        .spyOn(console, "debug")
        .mockImplementation(() => undefined);
      const traceSpy = jest
        .spyOn(console, "trace")
        .mockImplementation(() => undefined);
      const infoSpy = jest
        .spyOn(console, "log")
        .mockImplementation(() => undefined);
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      const buildSpy = jest.spyOn(logger as any, "buildRecord");

      try {
        expect(Logging.getConfig().level).toBe(LogLevel.info);
        const refSpy = jest.spyOn(Logging, "getConfigRef");

        for (let i = 0; i < 100; i++) {
          logger.debug("filtered debug");
          logger.trace("filtered trace");
        }

        expect(debugSpy).not.toHaveBeenCalled();
        expect(traceSpy).not.toHaveBeenCalled();
        expect(infoSpy).not.toHaveBeenCalled();
        expect(buildSpy).not.toHaveBeenCalled();
        expect(refSpy).not.toHaveBeenCalled();

        Logging.setConfig({ level: LogLevel.error });
        expect(refSpy).not.toHaveBeenCalled();

        logger.info("now filtered");
        expect(infoSpy).not.toHaveBeenCalled();
        expect(buildSpy).not.toHaveBeenCalled();
        expect(refSpy).toHaveBeenCalled();

        logger.error("emitted");
        expect(errorSpy).toHaveBeenCalledTimes(1);
        expect(String(errorSpy.mock.calls[0][0])).toContain("emitted");
        expect(buildSpy).toHaveBeenCalledTimes(1);
        refSpy.mockRestore();
      } finally {
        debugSpy.mockRestore();
        traceSpy.mockRestore();
        infoSpy.mockRestore();
        errorSpy.mockRestore();
        buildSpy.mockRestore();
      }
    });

    it("keeps filter and reserved-meta behavior through snapshot-built records", () => {
      const secretFilter = new PatternFilter(/secret/g, "***");
      Logging.setConfig({
        ...DefaultLoggingConfig,
        level: LogLevel.info,
        format: LoggingMode.RAW,
        pattern: "{message}",
        meta: true,
        filters: [secretFilter],
      });
      const logger = new MiniLogger("Ctx");

      const record = (logger as any).buildRecord(
        LogLevel.info,
        "login secret",
        undefined,
        { requestId: "r1", token: "secret" }
      );

      expect(record.message).toBe("login secret");
      expect(record.filteredMessage).toBe("login ***");
      expect(record.metaString).toBe('{"requestId":"r1","token":"***"}');
      const rendered = (logger as any).renderRecord(record);
      expect(rendered).toContain("login ***");
      expect(rendered).not.toContain("secret");

      const stripped = stripReservedLogMeta({
        level: "spoofed",
        message: "spoofed",
        time: 1,
        context: "spoofed",
        requestId: "r1",
      } as any);
      expect(stripped).toEqual({ requestId: "r1" });
    });
  });
});
