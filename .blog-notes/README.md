# Blog notes

This folder holds short notes about changes worth announcing on the Uptimizr blog. Each note is one
small file, added by the pull request that makes the change. The maintainer collects the notes into
the "Shipped since last time" section of the next blog post
([ADR 0059](../docs/adr/0059-blog-and-blog-notes.md)).

A blog note doesn't replace a changeset. The changeset sets the version and becomes the changelog
entry; the note tells blog readers what they can do now.

## When to add one

| Change                                                                      | Note? |
| --------------------------------------------------------------------------- | ----- |
| New feature, option, event or endpoint, or another user-visible improvement | Yes   |
| Breaking change or deprecation                                              | Yes   |
| Fix for a bug users could have noticed, such as wrong data in a heatmap     | Yes   |
| Refactor, CI, tests, dependency updates, docs-only changes                  | No    |

## Format

Add `.blog-notes/<short-slug>.md`. Any unique name works; one file per pull request means parallel
pull requests never conflict.

```md
---
kind: feature
packages: ["@uptimizr/replay"]
docs:
  - /docs/guides/replay/
---

You can now load a `.glb` model behind a Babylon Lite replay with `loadSceneBackdrop`, so a session
plays back inside the scene it was recorded in.
```

- **`kind`**: `feature`, `improvement`, `fix`, `breaking` or `deprecation`.
- **`packages`**: every package users must update to get the change, including
  `@uptimizr/collector-server` and `@uptimizr/dashboard`. The note is held back until all of them
  are released. Use `[]` only for something that goes live without a release, such as the demo.
- **`docs`**: at least one page that explains the change, as a path on the site (`/docs/…/`). The
  page must exist in `oss/apps/docs/src/content/docs`. For a fix, link the page of the feature it
  fixes. For a breaking change or deprecation, also link the upgrade steps.
- **Body**: one or two sentences for someone who uses Uptimizr: what they can do now, and why it
  matters. Leave out implementation detail, and don't paste the commit message.

## Check it

```bash
pnpm blog:notes:check                     # the format, the package names and the docs pages
pnpm blog:notes:check --base origin/main  # also warns if your branch looks like it needs a note
```

CI runs both on every pull request. A malformed note fails; a missing one is only a warning, because
whether a change is worth announcing is your call.

## What happens to the notes

The maintainer drafts the "Shipped since last time" section with:

```bash
git fetch --tags
pnpm blog:digest --since 2026-12-01 --out draft.md   # the date of the last post
```

The draft has every released note, grouped by `kind`, and the package versions released since that
date. The command also prints changelog entries that have no note, and notes whose packages aren't
released yet. `create-uptimizr` is published by hand, so a note that lists it waits until someone
pushes its release tag (`create-uptimizr@<version>`).

The pull request that publishes a blog post deletes the notes it used. Notes for changes that aren't
released yet stay here for a later post.
