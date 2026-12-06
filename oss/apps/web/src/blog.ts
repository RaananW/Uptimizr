import { getCollection, type CollectionEntry } from "astro:content";

export type Post = CollectionEntry<"blog">;

export const BLOG_TITLE = "Uptimizr blog";
export const BLOG_DESCRIPTION =
  "Progress on Uptimizr, the open-source analytics platform for 3D scenes: what shipped, why, and what's being worked on next.";
export const BLOG_FEED = "/blog/rss.xml";
export const AUTHOR = { name: "Raanan Weber", url: "https://github.com/RaananW" };

const WORDS_PER_MINUTE = 220;

// A preview deploy is where a draft gets reviewed. Vercel sets VERCEL_ENV, and tells search engines
// not to index previews.
const showDrafts = import.meta.env.DEV || process.env.VERCEL_ENV === "preview";

/** Every post to show, newest first. */
export async function getPosts(): Promise<Post[]> {
  const posts = await getCollection("blog", ({ data }) => showDrafts || !data.draft);
  return posts.sort(
    (a, b) => b.data.date.getTime() - a.data.date.getTime() || a.id.localeCompare(b.id),
  );
}

export function postPath(post: Post): string {
  return `/blog/${post.id}/`;
}

/** Frontmatter dates are plain days, parsed as midnight UTC, so format them in UTC too. */
export function formatDate(date: Date): string {
  return date.toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });
}

export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function readingMinutes(post: Post): number {
  const words = (post.body ?? "").split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}
