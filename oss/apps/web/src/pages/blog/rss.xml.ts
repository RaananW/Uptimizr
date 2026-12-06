import rss from "@astrojs/rss";
import type { APIContext } from "astro";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { render } from "astro:content";
import { BLOG_DESCRIPTION, BLOG_TITLE, getPosts, postPath } from "../../blog";

/** Feed readers show a post away from its page, so every URL in it has to be absolute. */
function absoluteUrls(html: string, page: URL): string {
  const absolute = (url: string) =>
    new URL(url.replaceAll("&amp;", "&"), page).href.replaceAll("&", "&amp;");
  // Only inside tags: a code sample can contain `href="…"` as text.
  return html.replace(/<[a-z][^>]*>/gi, (tag) =>
    tag
      .replace(
        /\s(href|src)="([^"]*)"/g,
        (_, name: string, url: string) => ` ${name}="${absolute(url)}"`,
      )
      .replace(/\ssrcset="[^"]*"/g, ""),
  );
}

export async function GET(context: APIContext): Promise<Response> {
  const site = context.site!;
  const container = await AstroContainer.create();
  const items = [];
  for (const post of await getPosts()) {
    const { Content } = await render(post);
    const html = await container.renderToString(Content);
    items.push({
      title: post.data.title,
      description: post.data.description,
      link: postPath(post),
      pubDate: post.data.date,
      categories: post.data.tags,
      content: absoluteUrls(html.replace(/^<!DOCTYPE html>/i, ""), new URL(postPath(post), site)),
    });
  }
  return rss({
    title: BLOG_TITLE,
    description: BLOG_DESCRIPTION,
    site: new URL("/blog/", site).href,
    items,
    customData: "<language>en</language>",
  });
}
