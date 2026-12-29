#!/usr/bin/env node
/**
 * Fail when a workspace package has a TypeScript file its `typecheck` script
 * does not cover, or a build that emits its tests.
 *
 * Vitest and Playwright strip types without checking them, so a test file no
 * `typecheck` reads can go wrong unnoticed (#420). Most packages leave their
 * tests out of `tsconfig.json`, which their build uses, and check them through
 * a second `tsconfig.test.json`. This keeps a new package from forgetting that.
 *
 * The file lists come from the TypeScript config parser, so `include`,
 * `exclude` and `extends` mean here what they mean to `tsc`. Nothing is
 * compiled, and nothing has to be built first.
 *
 * Usage: node scripts/check-typecheck-coverage.mjs
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const TS_FILE = /\.[cm]?tsx?$/;
const TEST_FILE = /\.(test|spec)\.[cm]?tsx?$/;
const isTest = (file) => TEST_FILE.test(file) || file.split("/").includes("__tests__");

const commandsOf = (script = "") => script.split(/&&|\|\||;/).map((command) => command.trim());

/** The config a command hands to `tsc -p`, if it does. */
const projectOf = (command) => /\btsc\b.*\s(?:-p|--project)[\s=]+(\S+)/.exec(command)?.[1];

/** The `tsc` calls in a script without `-p`, whose files this check can't tell. */
function unreadableCalls(script) {
  return commandsOf(script).filter((command) => /\btsc\b/.test(command) && !projectOf(command));
}

/** The configs a package script hands to `tsc -p` or, for Astro sites, `astro check`. */
export function configsOf(script) {
  const configs = [];
  for (const command of commandsOf(script)) {
    if (/\bastro check\b/.test(command)) configs.push("tsconfig.json");
    const project = projectOf(command);
    if (project) configs.push(project);
  }
  return configs;
}

/** The files a tsconfig selects, relative to the package, with `/` separators. */
function filesOf(dir, config) {
  const path = join(dir, config);
  const fail = (diagnostic) => {
    throw new Error(`${path}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`);
  };
  const parsed = ts.getParsedCommandLineOfConfigFile(
    path,
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: fail },
  );
  if (parsed.errors.length > 0) fail(parsed.errors[0]);
  return parsed.fileNames.map((file) => relative(dir, file).replaceAll("\\", "/"));
}

/**
 * What is wrong with one package, or an empty list. `files` are the package's
 * own files, relative to `dir`.
 */
export function packageProblems(dir, files) {
  const sources = files.filter((file) => TS_FILE.test(file));
  if (sources.length === 0) return [];

  const { scripts = {} } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const configs = configsOf(scripts.typecheck);
  if (configs.length === 0) {
    return ["has TypeScript files, but no `typecheck` script that runs `tsc -p <config>`"];
  }

  const problems = [];
  for (const name of ["typecheck", "build"]) {
    for (const call of unreadableCalls(scripts[name])) {
      problems.push(
        `\`${name}\` runs \`${call}\`, which this check can't read; use \`tsc -p <config>\``,
      );
    }
  }
  const covered = new Set(configs.flatMap((config) => filesOf(dir, config)));
  for (const file of sources) {
    if (!covered.has(file)) problems.push(`${file} is not type-checked`);
  }
  for (const config of configsOf(scripts.build)) {
    for (const file of filesOf(dir, config)) {
      if (isTest(file)) problems.push(`${file} is built into the output by ${config}`);
    }
  }
  return problems;
}

/** Workspace files by package folder. Files not added to git yet count, ignored ones don't. */
function workspaceFiles(root) {
  const patterns = ["oss/apps/*", "oss/packages/*", "examples/*"];
  const out = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...patterns],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const packages = new Map();
  for (const path of new Set(out.split("\0"))) {
    const dir = /^(?:oss\/(?:apps|packages)|examples)\/[^/]+(?=\/)/.exec(path)?.[0];
    // `--cached` still lists a file that was deleted but not committed.
    if (!dir || !existsSync(join(root, dir, "package.json")) || !existsSync(join(root, path))) {
      continue;
    }
    if (!packages.has(dir)) packages.set(dir, []);
    packages.get(dir).push(path.slice(dir.length + 1));
  }
  return packages;
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const packages = workspaceFiles(root);
  let count = 0;
  for (const [dir, files] of packages) {
    for (const problem of packageProblems(join(root, dir), files)) {
      console.error(`${dir}: ${problem}`);
      count += 1;
    }
  }
  if (count > 0) {
    console.error(
      `\n${count} problem(s). If a file is not type-checked, give the package a tsconfig.test.json that` +
        " includes its tests, and run it from `typecheck` as the other packages do (e.g." +
        " oss/packages/schema). If tests are built into the output, add them to the `exclude` of the" +
        " config the build uses.",
    );
    process.exit(1);
  }
  console.log(`Every TypeScript file in ${packages.size} workspace packages is type-checked.`);
}

// Node reports the script's real path, but `argv` has it as typed, perhaps through a link.
const invoked = process.argv[1];
if (invoked && existsSync(invoked) && realpathSync(invoked) === fileURLToPath(import.meta.url)) {
  main();
}
