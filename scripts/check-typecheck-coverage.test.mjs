import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { configsOf, packageProblems } from "./check-typecheck-coverage.mjs";

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "typecheck-coverage-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const BUILD = { include: ["src/**/*.ts"], exclude: ["**/*.test.ts", "src/__tests__"] };
const TESTS = { extends: "./tsconfig.json", include: ["src/**/*.ts", "*.ts"], exclude: ["dist"] };
const SOURCES = ["src/index.ts", "src/index.test.ts", "src/__tests__/helper.ts"];

/** Write a package with these scripts, configs and (empty) sources, and check it. */
function check(scripts, configs, sources = SOURCES) {
  const files = { "package.json": { scripts }, ...configs };
  for (const [path, content] of Object.entries(files)) {
    writeFileSync(join(dir, path), JSON.stringify(content));
  }
  for (const path of sources) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), "");
  }
  return packageProblems(dir, [...Object.keys(files), ...sources]);
}

test("finds the configs a script type-checks", () => {
  assert.deepEqual(configsOf("tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json"), [
    "tsconfig.json",
    "tsconfig.test.json",
  ]);
  assert.deepEqual(configsOf("tsc --noEmit --project a.json"), ["a.json"]);
  assert.deepEqual(configsOf("astro check --minimumSeverity error"), ["tsconfig.json"]);
  assert.deepEqual(configsOf("vite build"), []);
  assert.deepEqual(configsOf(undefined), []);
});

test("accepts a package that checks its tests with a second config", () => {
  const problems = check(
    {
      build: "tsc -p tsconfig.json",
      typecheck: "tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json",
    },
    { "tsconfig.json": BUILD, "tsconfig.test.json": TESTS },
    [...SOURCES, "vitest.config.ts"],
  );
  assert.deepEqual(problems, []);
});

test("reports tests, helpers and tool configs that no config covers", () => {
  const problems = check(
    { typecheck: "tsc -p tsconfig.json --noEmit" },
    { "tsconfig.json": BUILD },
    [...SOURCES, "vitest.config.ts"],
  );
  assert.deepEqual(problems, [
    "src/index.test.ts is not type-checked",
    "src/__tests__/helper.ts is not type-checked",
    "vitest.config.ts is not type-checked",
  ]);
});

test("reports a test config that `typecheck` does not run", () => {
  const problems = check(
    { typecheck: "tsc -p tsconfig.json --noEmit" },
    { "tsconfig.json": BUILD, "tsconfig.test.json": TESTS },
  );
  assert.equal(problems.length, 2);
});

test("reports test files the build would emit", () => {
  const problems = check(
    { build: "tsc -p tsconfig.json", typecheck: "tsc -p tsconfig.json --noEmit" },
    { "tsconfig.json": { include: ["src/**/*.ts"], exclude: ["dist"] } },
    ["src/index.ts", "src/index.test.ts", "src/__tests__/helper.ts"],
  );
  assert.deepEqual(problems.sort(), [
    "src/__tests__/helper.ts is built into the output by tsconfig.json",
    "src/index.test.ts is built into the output by tsconfig.json",
  ]);
});

test("reports a `tsc` call without `-p`", () => {
  for (const build of ["tsc", "tsc -b tsconfig.json", "vite build && tsc --build"]) {
    const problems = check(
      { build, typecheck: "tsc -p tsconfig.json --noEmit" },
      { "tsconfig.json": { include: ["src/**/*.ts"], exclude: ["dist"] } },
    );
    const call = build.split("&& ").at(-1);
    assert.deepEqual(problems, [
      `\`build\` runs \`${call}\`, which this check can't read; use \`tsc -p <config>\``,
    ]);
  }
});

test("reports a package with TypeScript files and no typecheck script", () => {
  assert.equal(check({ build: "vite build" }, {}).length, 1);
  assert.deepEqual(check({}, {}, []), []);
});

test("a missing config is an error, not a pass", () => {
  assert.throws(() => check({ typecheck: "tsc -p gone.json" }, {}), /gone\.json/);
});
