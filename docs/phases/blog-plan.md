# Blog plan

- **Status:** Agreed 2026-12-06
- **Decision record:** [ADR 0059](../adr/0059-blog-and-blog-notes.md)
- **Scope:** `oss/apps/web` (marketing site), `scripts/`, one docs-site header link, agent
  instructions (`AGENTS.md`, `.github/copilot-instructions.md`, skills, PR template)
- **Cadence:** one issue every 1–2 weeks

## 1. Goal

Keep users, contributors and search engines up to date with a regular, dated record of progress:
what changed and why, what shipped in which version, and what's coming. Posts are the human
story; package `CHANGELOG.md` files stay the exhaustive record.

Secondary goal: steady, dated, linkable content on `www.uptimizr.com`. The SEO audit found thin
content and few outside links were the limit, so each post is also something to share in the
three.js / Babylon.js communities.

## 2. Decisions

| Question      | Decision                                                                                                      | Why                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Where         | `www.uptimizr.com/blog/` in the Astro marketing site (`oss/apps/web`)                                         | Own domain builds search authority. The docs site is reference material with a different structure. Medium / dev.to only as cross-posts. |
| Format        | Plain Markdown files in an Astro content collection, one folder per post with its images                      | Same review flow as code (PRs), no CMS, works offline. No MDX: it needs another dependency, and `format:check` doesn't cover `.mdx`.     |
| Issue shape   | Each issue = **one lead story** + **"Shipped since last time"**                                               | One shape every time. Easier to keep the cadence than two separate post types. A quiet week can be digest-only.                          |
| Voice         | First person, the maintainer's byline                                                                         | It's a progress log by the maintainer, who writes the "why" in their own words; AI drafts are a starting point.                          |
| Subscribing   | RSS at `/blog/rss.xml`; announce each issue in GitHub Discussions → Announcements                             | No email provider, so no third-party data and no list to manage. Revisit a newsletter later.                                             |
| Comments      | None on the site; link to the Discussions thread (enabled 2026-12-06), or a forum thread, when a post has one | No moderation burden or third-party embed.                                                                                               |
| Cross-posting | dev.to / Hashnode with `canonical_url` pointing back to uptimizr.com                                          | Reach without splitting search credit.                                                                                                   |

## 3. Content rules

- **OSS-only.** Blog posts are site text, so the ADR 0055 rule applies: no hosted-version claims, no
  pricing, features or dates. The only hosted link is the existing nav/footer one from `cloud.ts`.
  The scrub gate scans post files too, so the hosted host can't appear in a post.
- **Dated roadmap language.** A post about future work says "as of <date>" and "planned", never a
  promised date. Code samples for APIs that don't exist yet are labelled **Planned API — may change**.
  When the work ships, the old post gets a short note at the top linking to the post that covers it.
- **Facts from the record.** Versions, dates and changes come from `CHANGELOG.md`, npm and merged
  PRs, never from memory. Link to the ADR, the docs page and the PR for each item.
- **Every new thing links to its docs.** Each item in "Shipped since last time", and each feature
  the lead story mentions, links to the docs page that explains how to use it. A feature without a
  docs page isn't ready to announce (golden rule 8 already requires the page in the same change).
- **Breaking changes and deprecations** get their own heading in the digest, with the upgrade step.
- **Dates:** frontmatter `date` (published) and optional `updated`. Bump `updated` only when what the
  post says changes, matching the site's `lastmod` rule.

## 4. Post format

```md
---
title: "Session replay: how it was, and how it will be"
description: "…" # 150–160 chars, used for meta description, RSS and social cards
date: 2026-12-14
updated: # optional
tags: [replay, roadmap]
image: ./cover.png # optional; falls back to /og.png
imageAlt: "…" # required with an image
discussion: https://github.com/RaananW/Uptimizr/discussions/… # optional; no link without it
draft: false # drafts show in `astro dev` and preview deploys, never in production
---

Lead story…

## Shipped since last time

| Package | Version | Highlights |
| ------- | ------- | ---------- |

### Breaking changes and deprecations

### Upgrade notes
```

## 5. Blog notes: how each change reaches the blog

[`.blog-notes/README.md`](../../.blog-notes/README.md) is the reference for the format; this section
says why it works this way.

Agents and contributors don't write blog posts, and a post per PR would break the cadence. Instead,
every PR with something worth announcing adds a **blog note**: a small file, one per PR, collected
the same way changesets are. One file per PR means parallel PRs never conflict on it.

For example, `.blog-notes/replay-live-source.md`:

```md
---
kind: feature # feature | improvement | fix | breaking | deprecation
packages: ["@uptimizr/replay"] # what users must update; includes collector-server and dashboard
docs:
  - /docs/guides/replay/live/ # required; site-absolute path to the page that explains it
---

You can now follow a live session in your own scene: `createCollectorSource` backfills the session
and keeps tailing it, with reconnects and typed access errors.
```

- **When a note is required:** any change the golden rule 8 docs requirement covers: a new feature,
  option, event, endpoint or user-visible improvement, plus every breaking change and deprecation, and
  fixes for bugs users could have noticed. Internal refactors, CI, tests and docs-only changes need
  none.
- **What it says:** one or two sentences for a reader of the blog: what they can do now and why
  it matters. Not the commit message, not implementation detail.
- **Docs links are required** and must point to pages that exist in `oss/apps/docs`; breaking
  changes and deprecations also link the upgrade steps.
- **Lifecycle:** `pnpm blog:digest` reads every note, groups them by `kind`, and drafts the
  "Shipped since last time" section with the docs links and PR numbers (found from the commit that
  added each note). The issue's PR deletes the notes it used, like `changeset version` does.
- **Released, not just merged:** the digest uses a note only when the commit that added it is in a
  release tag of every package it lists (`git tag --contains <sha>`). Other notes stay for the next
  issue, so a post never announces something that isn't on npm.

## 6. Work breakdown

Four PRs:

| PR    | Work                               | When                                                                                                       |
| ----- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **1** | B6, ADR 0059 and this plan         | First, before the replay streams branch, because they add notes                                            |
| **2** | B1, B2 and the IndexNow part of B3 | After PR 1. These share `Base.astro` and `astro.config.mjs`, so one PR avoids conflicts                    |
| **3** | B4 and B7                          | Alongside PR 2. Both read notes, so they share one parser                                                  |
| **4** | B5 and the links in B3             | After PRs 2 and 3 and the ADR 0058 PR (session replay). The links wait so they never lead to an empty blog |

| ID     | Work                                 | Owns                                                                                                                                                                                                         | Done when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **B1** | Collection, routes and layout        | `oss/apps/web/src/content.config.ts`, `src/content/blog/`, `src/pages/blog/{index,[slug]}.astro`, `src/layouts/Post.astro`, styles                                                                           | Typed frontmatter (Zod via the content collection); index with newest first, date, tags, description; post page with byline, dates, reading time, previous/next, "Discuss on GitHub"; drafts excluded from production builds; code blocks styled like the docs. The layout works on more than one page: `Nav.astro` and `Footer.astro` section links become `/#features` and so on. With no published posts, `/blog/` stays out of the sitemap.                                                                                                                                                                                                                   |
| **B2** | Feeds, SEO and sitemap               | `src/pages/blog/rss.xml.ts` (`@astrojs/rss`), `Base.astro` head slots, `astro.config.mjs`                                                                                                                    | RSS feed with full content and absolute image URLs. `SoftwareApplication` JSON-LD keeps the product's description instead of taking the page's. `BlogPosting` JSON-LD linked to the existing Organization graph; `og:type=article`, `article:published_time`, per-post image. Sitemap `lastmod` for posts read from frontmatter (`updated ?? date`) at config time, so `LAST_UPDATED_BY_PATH` stays for the hand-set pages only; `/blog/` takes its date from the newest post.                                                                                                                                                                                    |
| **B3** | Links and discovery                  | `Nav.astro`, `Footer.astro`, homepage strip (optional), docs-site header link, `public/llms.txt`, `scripts/indexnow.mjs`                                                                                     | "Blog" in nav and footer, and reachable on mobile, where `Nav.astro` hides its links below 820px. A docs-site header link. `llms.txt` lists the blog index and RSS. IndexNow maps `oss/apps/web/src/content/blog/<slug>/**` to `/blog/<slug>/` and `/blog/` (today every `src/**` change maps only to the home page). Blog link clicks carry `data-track` like the other CTAs.                                                                                                                                                                                                                                                                                    |
| **B4** | Digest helper                        | `scripts/blog-digest.mjs`, root `package.json` script `blog:digest`                                                                                                                                          | `pnpm blog:digest --since 2026-12-01` writes a draft "Shipped since last time" section. Primary input: the `.blog-notes/` files (§5), grouped by `kind`, each with its docs links and PR number. Secondary input: per publishable package, the versions released in the window, dated by their git tags (`CHANGELOG.md` has no dates) with the text from `CHANGELOG.md`, to fill the version table and catch anything that has no note (listed as "no blog note" for the maintainer to decide). Skips notes that aren't released yet and lists them separately. Deterministic, with no network access. The output is a draft to edit; the script doesn't publish. |
| **B5** | First issue                          | `src/content/blog/session-replay-how-it-was-and-is-now/`                                                                                                                                                     | See §7.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **B6** | Blog notes in the agent instructions | `.blog-notes/README.md`, `AGENTS.md`, `.github/copilot-instructions.md`, `.github/skills/work-on-issue/SKILL.md`, `.github/skills/create-pr/SKILL.md`, `.github/PULL_REQUEST_TEMPLATE.md`, `CONTRIBUTING.md` | Golden rule 8 in `AGENTS.md` and its copy in `copilot-instructions.md` extended: a user-visible change also adds a blog note linking its docs page. A "Blog notes" bullet in Conventions with the format and when it's needed. `work-on-issue`: a note in step 8 (definition of done) and its checklist. `create-pr`: part of the docs step, and its checklist. B7 adds the gate table row with the check. PR template: a checklist item "Blog note added (`.blog-notes/`), linking the docs page — or not user-visible". `.blog-notes/README.md` holds the format and an example, like `.changeset/README.md`.                                                   |
| **B7** | Blog-note check                      | `scripts/blog-notes-check.mjs`, root script `blog:notes:check`, `.github/workflows/pr.yml`, `create-pr` gate table                                                                                           | Validates every note: frontmatter shape, `kind`, and that each `docs` path resolves to a page in `oss/apps/docs/src/content/docs`. Also **warns** (doesn't fail) when a PR adds a `minor`/`major` changeset or a new docs page but no blog note. Make the warning a failure later if notes are being missed.                                                                                                                                                                                                                                                                                                                                                      |

Repo housekeeping in B1: add the blog to the `oss/apps/web` line of the root `AGENTS.md` repo map and
note the frontmatter-driven `lastmod` in the "Docs page dates" convention. Every PR uses
`pnpm changeset --empty` (the site is private) and runs the full `create-pr` gate, including the
scrub gate.

## 7. First issue: "Session replay: how it was, and how it will be"

**As published (2026-12-07):** `replaySession` was released before the post, so it became "Session replay:
how it was, and how it is now" and shows the released API instead of a planned one. The outline below is
the original plan.

**When:** after the ADR 0058 PR (session replay) merges, so the ADR is public and linkable. A follow-up
issue covers live in-scene replay once its E2E is green and the packages are on npm.

**Outline:**

1. **Replay without video.** Uptimizr re-drives a session inside _your_ scene from the event stream,
   which is what makes it different from screen-recording replay. One short GIF of the dashboard
   birdview.
2. **How it works today.** Events → `ReplayPlayer` → engine driver, with today's ten-line snippet.
3. **What was hard.** Told honestly: live follow only in the dashboard, bring-your-own cursor and
   controls, replay competing with the host app, Babylon-only quick path, an API key in the browser.
4. **How it will be.** One player for recorded and live; live follow in your own scene; a 2D overlay
   for cursor, clicks and heat on top of your canvas; drop-in controls; backend-minted tokens. The
   target `replaySession` snippet, labelled **Planned API — may change**.
5. **How it's being built.** The contract-first, parallel waves, briefly. Link the ADR.
6. **Follow along.** RSS, the Discussions thread, the replay tracking issue
   ([#464](https://github.com/RaananW/Uptimizr/issues/464)).
7. **Shipped since last time.** From `pnpm blog:digest`. The first window covers the Babylon Lite
   panels migration (#445–#448, #450) and the fixes in #455, #457 and #458, plus whatever is released
   before publishing. These merged before blog notes existed, so they come from the changelogs.

**Assets:** a cover image (birdview screenshot), one GIF of live follow in the dashboard, and the
before/after code snippets.

## 8. Publishing checklist (each issue)

1. `pnpm blog:digest --since <last issue date>`; edit the output. Delete the `.blog-notes/` files
   it used in the same PR.
2. Write the lead story; check every version, link and code sample.
3. Open a Discussions → Announcements thread and put its URL in `discussion`.
4. PR with `draft: false`, `pnpm changeset --empty`, full gate. Preview on the Vercel PR deploy.
5. After merge and deploy, the IndexNow workflow submits the post and `/blog/` automatically. Check
   the RSS feed validates.
6. Cross-post to dev.to / Hashnode with the canonical URL; share in community channels where the
   topic fits.

## 9. Out of scope (for now)

Email newsletter, comments on the site, tag archive pages (add when there are ~10 posts), search,
i18n, auto-generated cover images.
