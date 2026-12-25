import { DefaultLoggingConfig, Logging, LogLevel, MiniLogger } from "../../src";

const measureUsPerOp = (iterations: number, fn: (i: number) => void): number => {
  const warmup = Math.min(iterations, 5000);
  for (let i = 0; i < warmup; i++) fn(i);
  const start = process.hrtime.bigint();
  for (let i = 0; i < iterations; i++) fn(i);
  const end = process.hrtime.bigint();
  return Number(end - start) / 1000 / iterations;
};

const expectContext = (logger: MiniLogger, expected: string[]): void => {
  const context = (logger as any).context as string[];
  if (
    context.length !== expected.length ||
    expected.some((segment, index) => context[index] !== segment)
  ) {
    throw new Error(
      `unexpected context: ${JSON.stringify(context)} != ${JSON.stringify(expected)}`
    );
  }
};

describe("logging cleanup micro benchmark (unit)", () => {
  beforeAll(() => {
    Logging.setConfig({
      ...DefaultLoggingConfig,
      level: LogLevel.info,
      style: false,
      filters: [],
    });
  });

  afterAll(() => {
    Logging.setConfig({ ...DefaultLoggingConfig });
  });

  it("measures the disabled-level fast path", () => {
    const logger = new MiniLogger("Bench", { level: LogLevel.info });
    const debugSpy = jest
      .spyOn(console, "debug")
      .mockImplementation(() => undefined);
    const buildSpy = jest.spyOn(logger as any, "buildRecord");
    try {
      const iterations = Number(
        process.env.LOGGING_BENCH_ITERATIONS ?? 100000
      );
      const disabledUs = measureUsPerOp(iterations, () => {
        logger.debug("filtered");
      });
      expect(debugSpy).not.toHaveBeenCalled();
      expect(buildSpy).not.toHaveBeenCalled();
      expect(disabledUs).toBeGreaterThan(0);
      expect(disabledUs).toBeLessThan(100);
      console.log(
        `[logging-benchmark] disabled-level=${disabledUs.toFixed(4)} us/op (n=${iterations})`
      );
    } finally {
      debugSpy.mockRestore();
      buildSpy.mockRestore();
    }
  });

  it("measures for() and clear().for() child creation", () => {
    const logger = new MiniLogger("Bench", { level: LogLevel.info });
    const iterations = Number(process.env.LOGGING_BENCH_ITERATIONS ?? 100000);

    let last: MiniLogger | undefined;
    const forUs = measureUsPerOp(iterations, () => {
      last = logger.for("a");
    });
    expectContext(last as MiniLogger, ["Bench", "a"]);

    const clearForUs = measureUsPerOp(iterations, () => {
      last = logger.clear().for("c");
    });
    expectContext(last as MiniLogger, ["Bench", "c"]);

    const chainUs = measureUsPerOp(iterations, () => {
      last = logger.for("a").clear().for("c");
    });
    expectContext(last as MiniLogger, ["Bench", "c"]);

    expect(forUs).toBeGreaterThan(0);
    expect(clearForUs).toBeGreaterThan(0);
    expect(chainUs).toBeGreaterThan(0);
    expect(forUs).toBeLessThan(100);
    expect(clearForUs).toBeLessThan(100);
    expect(chainUs).toBeLessThan(100);

    console.log(
      `[logging-benchmark] for=${forUs.toFixed(4)} us/op, clear().for=${clearForUs.toFixed(4)} us/op, for().clear().for=${chainUs.toFixed(4)} us/op (n=${iterations})`
    );
  });
});
