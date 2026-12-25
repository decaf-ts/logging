import {
  DefaultLoggingConfig,
  LogLevel,
  Logging,
  MiniLogger,
} from "../../src";

describe("logging cleanup immutability (unit)", () => {
  beforeEach(() => {
    Logging.setConfig({ ...DefaultLoggingConfig });
  });

  it("for() and clear() leave parent context and conf untouched", () => {
    const parent = new MiniLogger("Parent", { level: LogLevel.error });
    const child = parent.for("child", { verbose: 3 });

    expect((child as any).context).toEqual(["Parent", "child"]);
    expect((parent as any).context).toEqual(["Parent"]);
    expect((parent as any).conf).toEqual({ level: LogLevel.error });
    expect((child as any).conf).toEqual({
      level: LogLevel.error,
      verbose: 3,
    });

    const cleared = child.clear();
    expect(cleared).not.toBe(child);
    expect((child as any).context).toEqual(["Parent", "child"]);
    expect((child as any).conf).toEqual({
      level: LogLevel.error,
      verbose: 3,
    });
    expect((cleared as any).context).toEqual(["Parent"]);
    expect((cleared as any).conf).toEqual({
      level: LogLevel.error,
      verbose: 3,
    });
    expect((parent as any).context).toEqual(["Parent"]);
    expect((parent as any).conf).toEqual({ level: LogLevel.error });
    expect(parent.root).toEqual(["Parent"]);
  });

  it("returns cloned context arrays so children cannot mutate each other", () => {
    const parent = new MiniLogger("Parent");
    const child = parent.for("child");
    const cleared = child.clear();

    ((cleared as any).context as string[]).push("mutated");
    ((cleared as any).baseContext as string[]).push("mutated-base");

    expect((parent as any).context).toEqual(["Parent"]);
    expect((child as any).context).toEqual(["Parent", "child"]);
    expect(parent.root).toEqual(["Parent"]);
  });

  it("preserves config overrides across for/clear/for chains", () => {
    const parent = new MiniLogger("Parent");
    const child = parent
      .for({ level: LogLevel.debug })
      .for("a")
      .for({ verbose: 5 })
      .for("b");

    expect((child as any).context).toEqual(["Parent", "a", "b"]);

    const cleared = child.clear();
    expect((cleared as any).context).toEqual(["Parent"]);
    expect((cleared as any).config("level")).toBe(LogLevel.debug);
    expect((cleared as any).config("verbose")).toBe(5);

    const next = cleared.for("c");
    expect((next as any).context).toEqual(["Parent", "c"]);
    expect((next as any).config("level")).toBe(LogLevel.debug);
    expect((next as any).config("verbose")).toBe(5);
  });

  it("keeps setConfig on a child local to that child", () => {
    Logging.setConfig({ ...DefaultLoggingConfig, verbose: 2 });
    const parent = new MiniLogger("Parent", { level: LogLevel.info });
    const child = parent.for("child");
    const sibling = parent.for("sibling");

    child.setConfig({ level: LogLevel.debug, verbose: 4 });

    expect((child as any).config("level")).toBe(LogLevel.debug);
    expect((child as any).config("verbose")).toBe(4);
    expect((parent as any).config("level")).toBe(LogLevel.info);
    expect((parent as any).config("verbose")).toBe(2);
    expect((sibling as any).config("level")).toBe(LogLevel.info);
    expect((sibling as any).config("verbose")).toBe(2);
    expect((parent as any).conf).toEqual({ level: LogLevel.info });
  });

  it("preserves custom subclass identity, state, context, and conf through for/clear", () => {
    class CustomLogger extends MiniLogger {
      readonly tag = "custom-tag";

      label(): string {
        return this.tag;
      }
    }

    const parent = new CustomLogger("Custom", { level: LogLevel.error });
    const child = parent.for("Child", { verbose: 2 });

    expect(child).toBeInstanceOf(CustomLogger);
    expect(child).not.toBe(parent);
    expect(child.label()).toBe("custom-tag");
    expect((child as any).context).toEqual(["Custom", "Child"]);
    expect((child as any).config("level")).toBe(LogLevel.error);
    expect((child as any).config("verbose")).toBe(2);

    const cleared = child.clear();
    expect(cleared).toBeInstanceOf(CustomLogger);
    expect(cleared).not.toBe(child);
    expect(cleared.label()).toBe("custom-tag");
    expect((child as any).context).toEqual(["Custom", "Child"]);
    expect((child as any).config("level")).toBe(LogLevel.error);
    expect((child as any).config("verbose")).toBe(2);
    expect((cleared as any).context).toEqual(["Custom"]);
    expect((cleared as any).config("level")).toBe(LogLevel.error);
    expect((cleared as any).config("verbose")).toBe(2);

    const next = cleared.for("Next");
    expect(next).toBeInstanceOf(CustomLogger);
    expect(next.label()).toBe("custom-tag");
    expect((next as any).context).toEqual(["Custom", "Next"]);
    expect((next as any).config("level")).toBe(LogLevel.error);
    expect((next as any).config("verbose")).toBe(2);
  });
});
