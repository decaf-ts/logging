import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const root = resolve(__dirname, "../..");
const packageJson = JSON.parse(
  readFileSync(resolve(root, "package.json"), "utf8")
);
const cjsRoot = resolve(root, "lib/cjs/index.cjs");

const BLOCKED = ["pino", "winston", "winston-transport"];

const blockScript = `
const Module = require("module");
const { createRequire } = require("module");
const path = require("path");
const orig = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  const blocked = ${JSON.stringify(BLOCKED)};
  if (blocked.some((name) => request === name || request.startsWith(name + "/"))) {
    const error = new Error("blocked optional dependency: " + request);
    error.code = "MODULE_NOT_FOUND";
    throw error;
  }
  return orig.call(this, request, ...args);
};
const req = createRequire(path.join(process.cwd(), "package.json"));
const root = req("@decaf-ts/logging");
if (typeof root.MiniLogger !== "function" || typeof root.Logging !== "function") {
  throw new Error("root entry did not expose MiniLogger/Logging");
}
process.stdout.write("root-ok");
`;

const requireScript = `
const { createRequire } = require("module");
const path = require("path");
const req = createRequire(path.join(process.cwd(), "package.json"));
const pino = req("@decaf-ts/logging/pino");
const winston = req("@decaf-ts/logging/winston");
if (typeof pino.PinoLogger !== "function") throw new Error("no PinoLogger");
if (typeof winston.WinstonLogger !== "function") throw new Error("no WinstonLogger");
process.stdout.write("adapters-ok");
`;

const esmScript = `
import { pathToFileURL } from "node:url";
import path from "node:path";
const base = pathToFileURL(path.join(process.cwd(), "lib/esm")).href;
const [root, pino, winston] = await Promise.all([
  import(base + "/index.js"),
  import(base + "/pino/index.js"),
  import(base + "/winston/index.js"),
]);
if (typeof root.MiniLogger !== "function") throw new Error("no esm MiniLogger");
if (typeof pino.PinoLogger !== "function") throw new Error("no esm PinoLogger");
if (typeof winston.WinstonLogger !== "function") throw new Error("no esm WinstonLogger");
process.stdout.write("esm-ok");
`;

const runCjs = (script: string): string =>
  execFileSync(process.execPath, ["-e", script], {
    cwd: root,
    encoding: "utf8",
  });

const runEsm = (script: string): string =>
  execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
  });

describe("Packaging contract (P0-2)", () => {
  beforeAll(() => {
    if (!existsSync(cjsRoot)) {
      throw new Error(
        `Built artefacts are required for the packaging test; run 'npm run build:prod'. Missing ${cjsRoot}`
      );
    }
  });

  it("declares pino and winston as optional peer dependencies", () => {
    expect(packageJson.peerDependencies).toMatchObject({
      pino: expect.any(String),
      winston: expect.any(String),
    });
    expect(packageJson.peerDependenciesMeta).toEqual({
      pino: { optional: true },
      winston: { optional: true },
    });
    expect(packageJson.optionalDependencies).toBeUndefined();
  });

  it("pins concrete dependency ranges instead of 'latest'", () => {
    const sections = [
      "dependencies",
      "devDependencies",
      "peerDependencies",
      "optionalDependencies",
    ];
    const offenders: string[] = [];
    sections.forEach((section) => {
      const value = packageJson[section] as Record<string, string> | undefined;
      Object.entries(value || {}).forEach(([name, range]) => {
        if (range === "latest") offenders.push(`${section}:${name}`);
      });
    });
    expect(offenders).toEqual([]);
    expect(packageJson.dependencies["styled-string-builder"]).toMatch(/^\^/);
    expect(packageJson.dependencies["typed-object-accumulator"]).toMatch(/^\^/);
  });

  it("exports the root, /pino and /winston entry points", () => {
    expect(packageJson.exports).toEqual(
      expect.objectContaining({
        ".": expect.any(Object),
        "./pino": expect.any(Object),
        "./winston": expect.any(Object),
      })
    );
  });

  it("imports the root entry point with pino and winston absent (CJS)", () => {
    expect(runCjs(blockScript)).toContain("root-ok");
  });

  it("resolves /pino and /winston when the optional adapters are present (CJS)", () => {
    expect(runCjs(requireScript)).toContain("adapters-ok");
  });

  it("resolves the root, /pino and /winston entry points (ESM)", () => {
    expect(runEsm(esmScript)).toContain("esm-ok");
  });

  it("does not require the optional adapters from the built root", () => {
    const source = readFileSync(cjsRoot, "utf8");
    BLOCKED.forEach((name) => {
      expect(source).not.toContain(`require("${name}")`);
      expect(source).not.toContain(`require('${name}')`);
    });
    const require = createRequire(cjsRoot);
    expect(typeof require(resolve(root, "lib/cjs/index.cjs")).MiniLogger).toBe(
      "function"
    );
  });
});
