import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";

const CONTENT_DIR = fileURLToPath(new URL("./src/content/blog/", import.meta.url));
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/;

const dateField = (frontmatter, name) =>
  new RegExp(`^${name}:\\s*["']?(\\d{4}-\\d{2}-\\d{2})`, "m").exec(frontmatter)?.[1];

/**
 * Map each published post's path, and `/blog/` itself, to the day its content last changed, for the
 * sitemap's `lastmod`. A post's day is `updated`, or `date` until it has one; the index takes the
 * newest of them. Drafts are left out, so with no published posts the map is empty.
 *
 * The sitemap is configured before Astro loads its content collections, so this reads the
 * frontmatter itself, as `oss/apps/docs/lastmod.mjs` does for the docs.
 */
export function readBlogDates(contentDir = CONTENT_DIR) {
  const dates = new Map();
  for (const entry of readdirSync(contentDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const text = readFileSync(join(contentDir, entry.name, "index.md"), "utf8");
    const frontmatter = FRONTMATTER.exec(text)?.[1] ?? "";
    if (/^draft:\s*true\b/m.test(frontmatter)) continue;
    const date = dateField(frontmatter, "updated") ?? dateField(frontmatter, "date");
    if (date) dates.set(`/blog/${entry.name}/`, date);
  }
  if (dates.size > 0) dates.set("/blog/", [...dates.values()].sort().at(-1));
  return dates;
}
