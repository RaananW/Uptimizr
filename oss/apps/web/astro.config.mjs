// @ts-check
import { URL } from "node:url";
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import { readBlogDates } from "./blog-dates.mjs";

/**
 * The date each page's content last changed, keyed by pathname, for the sitemap's `lastmod`.
 * Bump a date when you change what that page says, not for formatting or typo fixes. It is set by
 * hand rather than taken from the build time or `git log`: a date that moves on every deploy, or a
 * shallow clone's boundary commit, would claim changes that didn't happen, and search engines stop
 * trusting `lastmod` on sites where it doesn't match the content.
 *
 * Blog pages take theirs from each post's frontmatter, so don't add them here.
 */
const LAST_UPDATED_BY_PATH = new Map([["/", "2026-12-02"], ...readBlogDates()]);

// Marketing site served at the uptimizr.com apex. It presents the OSS project; the only hosted
// mention is a link to the Uptimizr Cloud waitlist (ADR 0055), with no pricing or feature claims.
// Static output; the interactive hero is a client-side Babylon island.
export default defineConfig({
  site: "https://www.uptimizr.com",
  output: "static",
  devToolbar: { enabled: false },
  build: { assets: "_assets" },
  markdown: { shikiConfig: { theme: "night-owl" } },
  integrations: [
    sitemap({
      // The blog index has no date until the first post is out. It's an empty page, marked noindex.
      filter: (page) => new URL(page).pathname !== "/blog/" || LAST_UPDATED_BY_PATH.has("/blog/"),
      serialize(item) {
        const lastmod = LAST_UPDATED_BY_PATH.get(new URL(item.url).pathname);
        return lastmod ? { ...item, lastmod } : item;
      },
    }),
  ],
});
