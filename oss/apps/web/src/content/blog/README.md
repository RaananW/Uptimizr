# Writing a post

Each post is a folder here with an `index.md` and its images. The folder name is the URL:
`my-first-post/index.md` becomes `/blog/my-first-post/`. The rules for what a post may say are in
[`docs/phases/blog-plan.md`](../../../../../../docs/phases/blog-plan.md) (ADR 0059).

```md
---
title: "Session replay: how it was, and how it will be"
description: "50 to 170 characters; aim for about 155. Search results, the feed and link previews show it."
date: 2026-12-14
tags: [replay, roadmap]
image: ./cover.png
imageAlt: "A recorded session replayed from above, with its camera path and clicks"
discussion: https://github.com/RaananW/Uptimizr/discussions/1
draft: true
---

The lead story, in plain Markdown. Images are relative: `![What it shows](./live-follow.png)`.

## Shipped since last time
```

- **Required:** `title`, `description` and `date`. The build fails if a field is missing, misspelled
  or out of range.
- **`draft: true`** shows the post in `pnpm --filter @uptimizr/web dev` and in Vercel preview deploys,
  never in production. Remove it to publish.
- **`updated`** is for later: set it only when what the post says changes, not for typo fixes. The
  sitemap takes its date from `updated`, or from `date` without it.
- **Start the text at `##`.** The title is the page's only `#` heading.
- `pnpm blog:digest` drafts the "Shipped since last time" section from the blog notes. See
  [`.blog-notes/README.md`](../../../../../../.blog-notes/README.md).
