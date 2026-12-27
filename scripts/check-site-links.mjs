#!/usr/bin/env node
/**
 * Check the internal links and heading anchors of the built public site: the marketing
 * site and blog (`oss/apps/web/dist`, served at `/`) and the docs
 * (`oss/apps/docs/dist`, served at `/docs`). It fails on a link to a page or file that
 * wasn't built, and on a `#fragment` with no matching `id` on the target page.
 *
 * Links to other sites are left alone, so the result depends only on the build. The two
 * sites are checked together because they link to each other and share one host.
 *
 * Run `pnpm build` (or build both sites) first, then `pnpm site:links:check`.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Hosts the site answers on; an absolute URL to one of them is an internal link. */
const SITE_HOSTS = new Set(["www.uptimizr.com", "uptimizr.com"]);
const BASE = "https://www.uptimizr.com";

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(text) {
  return text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    if (dec) return String.fromCodePoint(Number(dec));
    return ENTITIES[name.toLowerCase()] ?? all;
  });
}

function decodePercent(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** An opening tag: its name, then its attributes, in which a quoted `>` doesn't end the tag. */
const OPENING_TAG = /<([a-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/iy;

/** Where the text of a `<script>` or `<style>` ends: its closing tag, or the end of the page. */
function endOfRawText(html, tag, from) {
  for (let at = html.indexOf("</", from); at !== -1; at = html.indexOf("</", at + 2)) {
    const nameEnd = at + 2 + tag.length;
    // `</scripty>` doesn't close a script.
    if (html.slice(at + 2, nameEnd).toLowerCase() === tag && /[\s/>]/.test(html[nameEnd] ?? "")) {
      return at;
    }
  }
  return html.length;
}

/** Where the comment starting at `at` ends, or -1 when it is never closed. */
function endOfComment(html, at) {
  // `<!-->` and `<!--->` are complete comments, so the dashes may overlap the start.
  const plain = html.indexOf("-->", at + 2);
  const bang = html.indexOf("--!>", at + 4);
  if (bang !== -1 && (plain === -1 || bang < plain)) return bang + 4;
  return plain === -1 ? -1 : plain + 3;
}

/**
 * The URLs of a `srcset`, read as a browser does: a URL runs to the next whitespace, so
 * it may contain commas, and its descriptor runs to the next comma.
 */
function srcsetUrls(srcset) {
  const urls = [];
  let rest = srcset;
  while ((rest = rest.replace(/^[\s,]+/, "")) !== "") {
    let [url] = /^\S+/.exec(rest);
    rest = rest.slice(url.length);
    if (url.endsWith(",")) {
      while (url.endsWith(",")) url = url.slice(0, -1);
    } else {
      const comma = rest.indexOf(",");
      rest = comma === -1 ? "" : rest.slice(comma + 1);
    }
    urls.push(url);
  }
  return urls;
}

/**
 * The opening tags of a page, in one pass from start to end. It steps over comments and
 * over the text of scripts and styles, where something that looks like a tag isn't one.
 */
function* openingTags(html) {
  for (let at = html.indexOf("<"); at !== -1; at = html.indexOf("<", at)) {
    if (html.startsWith("<!--", at)) {
      at = endOfComment(html, at);
      if (at === -1) return;
      continue;
    }
    OPENING_TAG.lastIndex = at;
    const match = OPENING_TAG.exec(html);
    if (!match) {
      at += 1;
      continue;
    }
    at += match[0].length;
    const tag = match[1].toLowerCase();
    if (tag === "script" || tag === "style") at = endOfRawText(html, tag, at);
    yield { tag, rest: match[2] };
  }
}

/** The ids a page defines and the URLs it links to or loads. */
export function parsePage(html) {
  const ids = new Set();
  const links = [];
  for (const { tag, rest } of openingTags(html)) {
    const attrs = {};
    for (const m of rest.matchAll(/([^\s"'=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g)) {
      attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
    }
    if (attrs.id) ids.add(attrs.id);
    if (attrs.name && tag === "a") ids.add(attrs.name);
    // A canonical URL names the page itself, and Starlight's 404 page names one that
    // doesn't exist.
    if (attrs.rel === "canonical") continue;
    for (const name of ["href", "src", "poster"]) if (attrs[name]) links.push(attrs[name]);
    links.push(...srcsetUrls(attrs.srcset ?? ""));
    // Social-card images are absolute URLs in <meta content>.
    if (/^(og|twitter):image$/.test(attrs.property ?? attrs.name ?? "") && attrs.content) {
      links.push(attrs.content);
    }
  }
  return { ids, links };
}

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

/** `/docs/quickstart/` for `<docs dist>/quickstart/index.html`. */
function urlPathOf(site, file) {
  const path = relative(site.dir, file).split(sep).join("/");
  return `${site.base}/${path.replace(/(^|\/)index\.html$/, "$1")}`;
}

/**
 * Check built sites that share one host.
 *
 * @param {{ dir: string, base: string }[]} sites Each build directory and the path it is
 *   served under (`""` for the root).
 * @returns {{ pages: number, links: number, problems: { page: string, link: string, reason: string }[] }}
 */
export function checkSites(sites) {
  // The most specific mount wins: `/docs/x` belongs to the docs, not the root site.
  const mounts = [...sites].sort((a, b) => b.base.length - a.base.length);
  const mountOf = (pathname) =>
    mounts.find((s) => pathname === s.base || pathname.startsWith(`${s.base}/`));
  const parsed = new Map();
  const pageAt = (file) => {
    if (!parsed.has(file)) parsed.set(file, parsePage(readFileSync(file, "utf8")));
    return parsed.get(file);
  };

  const fileFor = (pathname) => {
    const site = mountOf(pathname);
    if (!site) return null;
    const path = join(site.dir, decodePercent(pathname.slice(site.base.length)));
    return (
      [path, join(path, "index.html"), `${path}.html`].find(
        (file) => existsSync(file) && statSync(file).isFile(),
      ) ?? null
    );
  };

  const problems = [];
  let pages = 0;
  let links = 0;
  for (const site of sites) {
    for (const file of walk(site.dir)) {
      if (extname(file) !== ".html") continue;
      const page = urlPathOf(site, file);
      // `pnpm build:site` leaves a copy of the docs in the web build. The docs build itself
      // is what gets checked; the copy may be from an older one.
      if (mountOf(page) !== site) continue;
      pages += 1;
      for (const link of new Set(pageAt(file).links)) {
        if (!URL.canParse(link, BASE + page)) {
          problems.push({ page, link, reason: "not a valid URL" });
          continue;
        }
        const url = new URL(link, BASE + page);
        if (!/^https?:$/.test(url.protocol) || !SITE_HOSTS.has(url.host)) continue;
        links += 1;
        const target = fileFor(url.pathname);
        if (!target) {
          problems.push({ page, link, reason: "no such page or file" });
          continue;
        }
        // `:~:` starts a text fragment, which names words on the page and not an element.
        const fragment = decodePercent(url.hash.slice(1).split(":~:")[0]);
        // `#` and `#top` scroll to the top of any page.
        if (fragment === "" || fragment === "top" || extname(target) !== ".html") continue;
        if (!pageAt(target).ids.has(fragment)) {
          problems.push({ page, link, reason: `no element with id "${fragment}"` });
        }
      }
    }
  }
  return { pages, links, problems };
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const sites = [
    { dir: join(root, "oss/apps/web/dist"), base: "" },
    { dir: join(root, "oss/apps/docs/dist"), base: "/docs" },
  ];
  const missing = sites.filter((site) => !existsSync(join(site.dir, "index.html")));
  if (missing.length > 0) {
    for (const { dir } of missing) console.error(`Not built: ${relative(root, dir)}`);
    console.error("Run `pnpm build` first.");
    process.exit(1);
  }

  const { pages, links, problems } = checkSites(sites);
  for (const { page, link, reason } of problems) console.error(`${page}\n  ${link}: ${reason}`);
  if (problems.length > 0) {
    console.error(`\n${problems.length} broken internal link(s) in ${pages} pages.`);
    process.exit(1);
  }
  console.log(`${links} internal links in ${pages} pages, none broken.`);
}

// Node reports the script's real path, but `argv` has it as typed, perhaps through a link.
const invoked = process.argv[1];
if (invoked && existsSync(invoked) && realpathSync(invoked) === fileURLToPath(import.meta.url)) {
  main();
}
