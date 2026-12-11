#!/usr/bin/env node
/**
 * Publishes `@uptimizr/mcp` to the official MCP Registry
 * (https://registry.modelcontextprotocol.io) as `io.github.RaananW/uptimizr`.
 *
 * Run by the Release workflow after a release, and by its manual "publish to the MCP Registry"
 * option for the version already on npm. It:
 *
 *   1. reads the version from `oss/packages/mcp/package.json`; with `--release-set <file>` (the
 *      output of `scripts/unpublished-packages.mjs` taken before the npm publish) it does nothing
 *      unless that file lists `@uptimizr/mcp@<version>`, i.e. unless this release published it;
 *   2. waits until npm serves that version (every 20 s, for up to 15 min), because the registry
 *      checks the package's `mcpName` on npm;
 *   3. writes the version into `server.json` (in the runner's checkout only, never committed);
 *   4. downloads the pinned `mcp-publisher`, checks its SHA-256, logs in with GitHub OIDC (needs
 *      `id-token: write`; no stored secret) and publishes.
 *
 * It never fails a release: any problem is printed as a GitHub Actions warning and the script
 * exits 0.
 *
 * Usage: node scripts/mcp-registry-publish.mjs [--release-set <file>]
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Pinned mcp-publisher. To move it, take the version, and the sha256 digest of the
// linux_amd64 asset, from the release on https://github.com/modelcontextprotocol/registry.
const PUBLISHER_VERSION = "1.8.23";
const PUBLISHER_ASSET = "mcp-publisher_linux_amd64.tar.gz";
const PUBLISHER_SHA256 = "d338561760933e87af6dfce4673b0b9e76d2bb7b954f8d090a9285a77a2d449c";

const PKG_DIR = "oss/packages/mcp";
// A constant, not the name read from package.json, so nothing read from a file goes into a URL.
const PKG_NAME = "@uptimizr/mcp";
const POLL_INTERVAL_MS = 20_000;
const POLL_TIMEOUT_MS = 15 * 60_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function isOnNpm(version) {
  try {
    const res = await fetch(`https://registry.npmjs.org/${PKG_NAME}`, {
      headers: { accept: "application/json", "cache-control": "no-cache" },
    });
    if (!res.ok) return false;
    const data = await res.json();
    return Boolean(data.versions && data.versions[version]);
  } catch {
    return false;
  }
}

async function waitForNpm(version) {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  for (;;) {
    if (await isOnNpm(version)) return;
    if (Date.now() >= deadline) {
      throw new Error(`${PKG_NAME}@${version} was not visible on npm after 15 minutes`);
    }
    console.log(`${PKG_NAME}@${version} is not on npm yet; checking again in 20 s`);
    await sleep(POLL_INTERVAL_MS);
  }
}

async function downloadPublisher() {
  const url =
    "https://github.com/modelcontextprotocol/registry/releases/download/" +
    `v${PUBLISHER_VERSION}/${PUBLISHER_ASSET}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`downloading ${url} answered ${res.status}`);
  const archive = Buffer.from(await res.arrayBuffer());
  const digest = createHash("sha256").update(archive).digest("hex");
  if (digest !== PUBLISHER_SHA256) {
    throw new Error(`${PUBLISHER_ASSET} has SHA-256 ${digest}, expected ${PUBLISHER_SHA256}`);
  }
  // Piped into tar, never written to disk as downloaded; only a checked archive gets this far.
  const dir = mkdtempSync(join(tmpdir(), "mcp-publisher-"));
  execFileSync("tar", ["-xzf", "-", "-C", dir, "mcp-publisher"], {
    input: archive,
    stdio: ["pipe", "inherit", "inherit"],
  });
  return join(dir, "mcp-publisher");
}

async function main() {
  const manifest = JSON.parse(readFileSync(`${PKG_DIR}/package.json`, "utf8"));
  const { name, version, mcpName } = manifest;
  if (name !== PKG_NAME) throw new Error(`${PKG_DIR}/package.json names ${name}, not ${PKG_NAME}`);

  const releaseSet = argValue("--release-set");
  if (releaseSet !== undefined) {
    const released = readFileSync(releaseSet, "utf8").split(/\r?\n/).map((l) => l.trim());
    if (!released.includes(`${name}@${version}`)) {
      console.log(`${name}@${version} is not part of this release; nothing to list.`);
      return;
    }
  }

  if (process.platform !== "linux" || process.arch !== "x64") {
    throw new Error("the pinned mcp-publisher needs a linux x64 runner");
  }

  const serverPath = `${PKG_DIR}/server.json`;
  const server = JSON.parse(readFileSync(serverPath, "utf8"));
  if (server.name !== mcpName) {
    throw new Error(`server.json name ${server.name} differs from mcpName ${mcpName}`);
  }
  if (server.packages?.[0]?.identifier !== name) {
    throw new Error(`server.json's package is ${server.packages?.[0]?.identifier}, not ${name}`);
  }

  await waitForNpm(version);

  server.version = version;
  server.packages[0].version = version;
  writeFileSync(serverPath, `${JSON.stringify(server, null, 2)}\n`);

  const publisher = await downloadPublisher();
  execFileSync(publisher, ["login", "github-oidc"], { cwd: PKG_DIR, stdio: "inherit" });
  execFileSync(publisher, ["publish"], { cwd: PKG_DIR, stdio: "inherit" });
  console.log(`Listed ${mcpName} ${version} on the MCP Registry.`);
}

try {
  await main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  // A warning, never a failure: the npm release and its tags must stand whatever happens here.
  console.log(`::warning title=MCP Registry::Not listed on the MCP Registry: ${message}`);
}
