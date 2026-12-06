#!/usr/bin/env node
/**
 * Draft the "Shipped since last time" section of a blog post (ADR 0059).
 *
 * Two sources, both in git, so the output is the same for everyone at the same
 * commit and needs no network:
 *
 * - The notes in `.blog-notes/`, each written by the PR that made the change. A
 *   note is used only when it has been RELEASED: the commit that added it must
 *   be in a release tag of every package it lists. The others wait.
 * - The packages released since a date. The date comes from the git tags, since
 *   `CHANGELOG.md` has none; the text comes from `CHANGELOG.md`.
 *
 * The draft goes to stdout, or to a file with `--out`. What needs a decision
 * goes to stderr: changelog entries with no note, notes still waiting for a
 * release, and the `git rm` for the notes the draft used. Nothing is published
 * or deleted.
 *
 * Usage: pnpm blog:digest --since <YYYY-MM-DD> [--out <file>]
 * Run `git fetch --tags` first: an old clone doesn't know the latest releases.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  docsFile,
  noteErrors,
  readNotes,
  readPackages,
  ROOT,
  splitFrontmatter,
} from "./blog-notes.mjs";

const REPO = "https://github.com/RaananW/Uptimizr";
const SECTIONS = [
  { title: "New", kinds: ["feature"] },
  { title: "Improved", kinds: ["improvement"] },
  { title: "Fixed", kinds: ["fix"] },
  { title: "Breaking changes and deprecations", kinds: ["breaking", "deprecation"] },
];

/** The PR number a squash-merged commit subject ends with, or `null`. */
export function prNumber(subject) {
  return /\(#(\d+)\)$/.exec(subject.trim())?.[1] ?? null;
}

/**
 * The entries of each version in a Changesets changelog, as a map from version to
 * `{ sha, text }`. Dependency bumps are left out, so a version that only moved its
 * dependencies maps to an empty list.
 */
export function parseChangelog(markdown) {
  const versions = new Map();
  let entries = null;
  let entry = null;
  for (const line of markdown.replaceAll("\r\n", "\n").split("\n")) {
    const version = /^## (\d\S*)/.exec(line)?.[1];
    if (version) {
      entries = [];
      entry = null;
      versions.set(version, entries);
    } else if (entries && /^#/.test(line)) {
      entry = null;
    } else if (entries && line.startsWith("- ")) {
      const match = /^- (?:([0-9a-f]{7,40}): )?(.*)$/.exec(line);
      // "Updated dependencies [sha]" and the "@uptimizr/x@1.2.3" lines that go with it.
      const isDependency = !match[1] && /^(Updated dependencies|\S+@\d+\.\d+\.\d+)/.test(match[2]);
      entry = isDependency ? null : { sha: match[1] ?? null, text: match[2] };
      if (entry) entries.push(entry);
    } else if (entry) {
      entry.text += `\n${line.replace(/^ {2}/, "")}`;
    }
  }
  for (const list of versions.values()) for (const e of list) e.text = e.text.trim();
  return versions;
}

/** The first sentence of a changelog entry, on one line and safe inside a table cell. */
export function firstSentence(text) {
  const line = text.split(/\n\s*\n/)[0].replace(/\s+/g, " ");
  const sentence = /^.*?[.!?](?=\s+[A-Z`@]|$)/.exec(line)?.[0] ?? line;
  return sentence.replaceAll("|", "\\|");
}

/** Split `name@1.2.3` at its last `@`, so scoped names stay whole. */
export function parseTag(tag) {
  const at = tag.lastIndexOf("@");
  return { name: tag.slice(0, at), version: tag.slice(at + 1) };
}

/** Render the draft from released notes and the packages released in the window. */
export function renderDigest({ notes, releases }) {
  const out = ["## Shipped since last time", ""];
  for (const { title, kinds } of SECTIONS) {
    const group = notes.filter((note) => kinds.includes(note.kind));
    if (group.length === 0) continue;
    out.push(`### ${title}`, "");
    for (const note of group) {
      const links = note.docs.map(({ title: label, path }) => `[${label}](${path})`);
      const meta = [
        `Docs: ${links.join(", ")}.`,
        note.versions.length > 0 ? `In ${note.versions.map((v) => `\`${v}\``).join(", ")}` : null,
        note.pr ? `([#${note.pr}](${REPO}/pull/${note.pr}))` : null,
      ].filter(Boolean);
      const body = note.body.split("\n").join("\n  ").replace(/^ +$/gm, "");
      out.push(`- ${body} ${meta.join(" ")}`);
    }
    out.push("");
  }

  const changed = releases.filter((release) => release.entries.length > 0);
  const bumped = releases.filter((release) => release.entries.length === 0);
  if (changed.length > 0) {
    out.push("### Versions", "", "| Package | Version | Highlights |", "| --- | --- | --- |");
    for (const { name, version, entries } of changed) {
      const highlights = entries.map((entry) => firstSentence(entry.text)).join("<br>");
      const npm = `https://www.npmjs.com/package/${name}/v/${version}`;
      out.push(`| \`${name}\` | [${version}](${npm}) | ${highlights} |`);
    }
    out.push("");
  }
  if (bumped.length > 0) {
    const list = bumped.map(({ name, version }) => `\`${name}@${version}\``).join(", ");
    out.push(`Released with updated dependencies only: ${list}.`, "");
  }
  if (notes.length === 0 && releases.length === 0) out.push("Nothing was released.", "");
  return out.join("\n");
}

// --- git ------------------------------------------------------------------------

function git(...args) {
  // UTC, so a tag's date doesn't depend on who runs the script.
  return execFileSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, TZ: "UTC" },
  }).trim();
}

const lines = (text) => text.split("\n").filter(Boolean);

/** The commit that added `file` (the latest, if it was removed and added again), or `null`. */
function addedIn(file) {
  const out = git("log", "-1", "--diff-filter=A", "--format=%H%x09%s", "HEAD", "--", file);
  if (!out) return null;
  const [sha, subject] = out.split("\t");
  return { sha, pr: prNumber(subject) };
}

/** The first release tag of `name` that contains `sha`, or `null` while it is unreleased. */
function firstReleaseWith(name, sha) {
  return lines(git("tag", "--contains", sha, "--sort=v:refname", "--list", `${name}@*`))[0] ?? null;
}

/** What each package released on or after `since`: its newest version and all its entries. */
function releasesSince(since, packages) {
  const tags = lines(
    git(
      "for-each-ref",
      "--sort=v:refname",
      "--format=%(creatordate:short-local)%09%(refname:short)",
      "refs/tags/*@*",
      "refs/tags/**/*@*",
    ),
  );
  const byName = new Map();
  for (const line of new Set(tags)) {
    const [date, tag] = line.split("\t");
    const { name, version } = parseTag(tag);
    if (date < since || !packages.get(name)?.released) continue;
    byName.set(name, [...(byName.get(name) ?? []), version]);
  }
  return [...byName]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, versions]) => {
      const file = join(ROOT, packages.get(name).dir, "CHANGELOG.md");
      const changelog = existsSync(file) ? parseChangelog(readFileSync(file, "utf8")) : new Map();
      return {
        name,
        version: versions.at(-1),
        entries: versions.toReversed().flatMap((version) => changelog.get(version) ?? []),
      };
    });
}

function docsLink(path) {
  const page = splitFrontmatter(readFileSync(join(ROOT, docsFile(path)), "utf8"));
  return { path, title: page?.data?.title ?? path };
}

function main() {
  const { values } = parseArgs({
    options: { since: { type: "string" }, out: { type: "string" } },
  });
  const { since } = values;
  if (!since || !/^\d{4}-\d{2}-\d{2}$/.test(since)) {
    throw new Error("pass --since <YYYY-MM-DD>, the date of the last post");
  }
  if (git("rev-parse", "--is-shallow-repository") === "true") {
    throw new Error("this is a shallow clone; run `git fetch --unshallow --tags` first");
  }

  const packages = readPackages();
  const all = readNotes({ packages });
  const errors = noteErrors(all);
  if (errors.length > 0) throw new Error(`fix these blog notes first:\n  ${errors.join("\n  ")}`);

  const used = [];
  const waiting = [];
  for (const note of all) {
    const added = addedIn(note.file);
    const tags = added ? note.packages.map((name) => firstReleaseWith(name, added.sha)) : [];
    const missing = note.packages.filter((_, i) => !tags[i]);
    if (!added) waiting.push(`${note.file}: not committed yet`);
    else if (missing.length > 0)
      waiting.push(`${note.file}: no release yet of ${missing.join(", ")}`);
    else used.push({ ...note, ...added, versions: tags, docs: note.docs.map(docsLink) });
  }

  const releases = releasesSince(since, packages);
  const noNote = new Map();
  for (const { name, entries } of releases) {
    for (const { sha, text } of entries) {
      if (sha && used.some((note) => note.sha.startsWith(sha))) continue;
      const pr = sha ? prNumber(git("log", "-1", "--format=%s", sha)) : null;
      const key = sha ?? text;
      const found = noNote.get(key) ?? { pr, text: firstSentence(text), names: [] };
      if (!found.names.includes(name)) found.names.push(name);
      noNote.set(key, found);
    }
  }

  const draft = renderDigest({ notes: used, releases });
  if (values.out) writeFileSync(resolve(values.out), draft);
  else process.stdout.write(draft);

  const report = [];
  if (noNote.size > 0) {
    report.push("No blog note (decide whether to mention them):");
    for (const { pr, text, names } of noNote.values()) {
      report.push(`  ${pr ? `#${pr}` : "-"} ${names.join(", ")}: ${text}`);
    }
  }
  if (waiting.length > 0) {
    report.push(
      "Waiting for a release (leave these notes in place):",
      ...waiting.map((w) => `  ${w}`),
    );
  }
  if (used.length > 0) {
    report.push("Once the post uses them, delete these notes in the same PR:");
    report.push(`  git rm ${used.map((note) => note.file).join(" ")}`);
  }
  if (report.length > 0) console.error(`\n${report.join("\n")}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
