#!/usr/bin/env node
/**
 * Check the blog notes in `.blog-notes/` (ADR 0059).
 *
 * Fails when a note is malformed: a bad `kind`, an unknown package, or a docs
 * path with no page behind it. With `--base <ref>` it also WARNS, without
 * failing, when the changes since that ref look user-visible (a `minor` or
 * `major` changeset, or a new docs page) and add no note. Whether a change is
 * worth announcing is a judgement call, so that part never blocks a PR.
 *
 * Usage: node scripts/blog-notes-check.mjs [--base <ref>]
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  DOCS_DIR,
  NOTES_DIR,
  noteErrors,
  readNotes,
  ROOT,
  splitFrontmatter,
} from "./blog-notes.mjs";

/**
 * Why a change looks like it needs a note, or an empty list.
 * `changes` is `[status, path]` per changed file; `read` returns a file's text.
 */
export function missingNoteReasons(changes, read) {
  const isNote = (path) =>
    path.startsWith(`${NOTES_DIR}/`) && path.endsWith(".md") && !path.endsWith("/README.md");
  if (changes.some(([status, path]) => status !== "D" && isNote(path))) return [];

  const reasons = [];
  for (const [status, path] of changes) {
    if (status !== "A") continue;
    if (/^\.changeset\/[^/]+\.md$/.test(path) && !path.endsWith("/README.md")) {
      const bumps = Object.values(splitFrontmatter(read(path))?.data ?? {});
      const bump = ["major", "minor"].find((level) => bumps.includes(level));
      if (bump) reasons.push(`${path} has a ${bump} bump`);
    } else if (path.startsWith(`${DOCS_DIR}/`) && /\.mdx?$/.test(path)) {
      reasons.push(`${path} is a new docs page`);
    }
  }
  return reasons;
}

function changedFiles(base) {
  const out = execFileSync("git", ["diff", "--name-status", "--no-renames", base, "HEAD"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t"));
}

function main() {
  const { values } = parseArgs({ options: { base: { type: "string" } } });
  const notes = readNotes();
  const errors = noteErrors(notes);
  if (errors.length > 0) {
    console.error(
      `These blog notes need a fix (format: ${NOTES_DIR}/README.md):\n  ${errors.join("\n  ")}`,
    );
    process.exit(1);
  }
  console.log(`ok  ${notes.length} blog note(s), all valid`);

  if (!values.base) return;
  const reasons = missingNoteReasons(changedFiles(values.base), (path) =>
    existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), "utf8") : "",
  );
  if (reasons.length === 0) return;
  const message =
    `No blog note, but this change looks user-visible: ${reasons.join("; ")}. ` +
    `Add one if it is (${NOTES_DIR}/README.md).`;
  console.log(process.env.GITHUB_ACTIONS ? `::warning::${message}` : `warning  ${message}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
