/**
 * Reading and validating blog notes, shared by `blog-notes-check.mjs` (CI) and
 * `blog-digest.mjs` (drafting a post). The format is documented in
 * `.blog-notes/README.md` (ADR 0059).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const NOTES_DIR = ".blog-notes";
export const DOCS_DIR = "oss/apps/docs/src/content/docs";
export const KINDS = ["feature", "improvement", "fix", "breaking", "deprecation"];

const FIELDS = ["kind", "packages", "docs"];
const FRONTMATTER = /^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/;

/** Split a Markdown file into its parsed frontmatter and its trimmed body, or `null` without one. */
export function splitFrontmatter(text) {
  const match = FRONTMATTER.exec(text.replaceAll("\r\n", "\n").trim());
  return match ? { data: parseYaml(match[1]), body: (match[2] ?? "").trim() } : null;
}

/** The repo-relative file behind a `/docs/…/` site path, or `null` when no page has that path. */
export function docsFile(sitePath, root = ROOT) {
  const slug = /^\/docs\/(?:([a-z0-9/_-]+)\/)?(?:#.+)?$/i.exec(sitePath)?.[1] ?? "";
  if (!slug && !/^\/docs\/(?:#.+)?$/.test(sitePath)) return null;
  const candidates = slug
    ? [`${slug}.md`, `${slug}.mdx`, `${slug}/index.md`, `${slug}/index.mdx`]
    : ["index.md", "index.mdx"];
  const found = candidates.find((file) => existsSync(join(root, DOCS_DIR, file)));
  return found ? `${DOCS_DIR}/${found}` : null;
}

/**
 * Every workspace package that has a `package.json`, by name.
 * `released` is false for private packages, which go live without a release.
 */
export function readPackages(root = ROOT) {
  const packages = new Map();
  for (const group of ["oss/packages", "oss/apps", "examples"]) {
    for (const entry of readdirSync(join(root, group), { withFileTypes: true })) {
      const manifest = join(root, group, entry.name, "package.json");
      if (!entry.isDirectory() || !existsSync(manifest)) continue;
      const { name, private: isPrivate } = JSON.parse(readFileSync(manifest, "utf8"));
      packages.set(name, { dir: `${group}/${entry.name}`, released: !isPrivate });
    }
  }
  return packages;
}

/**
 * Parse one note. `errors` lists every problem, in words that say how to fix it; the other fields
 * are only complete when it is empty.
 */
export function parseNote(file, text, { packages, root = ROOT }) {
  const errors = [];
  let parsed;
  try {
    parsed = splitFrontmatter(text);
  } catch (err) {
    return { file, errors: [`the frontmatter is not valid YAML: ${err.message.split("\n")[0]}`] };
  }
  if (!parsed || typeof parsed.data !== "object" || parsed.data === null) {
    return { file, errors: ["it has no frontmatter with `kind`, `packages` and `docs`"] };
  }

  const { data, body } = parsed;
  for (const key of Object.keys(data)) {
    if (!FIELDS.includes(key)) errors.push(`unknown field \`${key}\``);
  }
  if (!KINDS.includes(data.kind)) errors.push(`\`kind\` must be one of ${KINDS.join(", ")}`);

  const names = data.packages;
  if (!Array.isArray(names) || names.some((name) => typeof name !== "string")) {
    errors.push("`packages` must be a list of package names, or `[]`");
  } else {
    for (const name of names) {
      const pkg = packages.get(name);
      if (!pkg) errors.push(`\`${name}\` is not a package in this repository`);
      else if (!pkg.released) {
        errors.push(`\`${name}\` is private and never released; leave it out of \`packages\``);
      }
    }
  }

  const docs = data.docs;
  if (!Array.isArray(docs) || docs.length === 0 || docs.some((path) => typeof path !== "string")) {
    errors.push("`docs` must list at least one docs page, such as `/docs/guides/replay/`");
  } else {
    for (const path of docs) {
      if (!docsFile(path, root)) {
        errors.push(`no docs page at \`${path}\` (write it as \`/docs/<page>/\`)`);
      }
    }
  }
  if (!body) errors.push("the text is empty");

  return { file, kind: data.kind, packages: names, docs, body, errors };
}

/** Every note in `.blog-notes/`, sorted by file name. The README is not a note. */
export function readNotes({ root = ROOT, packages = readPackages(root) } = {}) {
  return readdirSync(join(root, NOTES_DIR))
    .filter((name) => name.endsWith(".md") && name !== "README.md")
    .sort()
    .map((name) =>
      parseNote(`${NOTES_DIR}/${name}`, readFileSync(join(root, NOTES_DIR, name), "utf8"), {
        packages,
        root,
      }),
    );
}

/** One line per problem in `notes`. */
export function noteErrors(notes) {
  return notes.flatMap((note) => note.errors.map((error) => `${note.file}: ${error}`));
}
