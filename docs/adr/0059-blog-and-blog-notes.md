# ADR 0059: A blog on the marketing site, fed by a note in each pull request

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Project owner

## Context

Uptimizr ships often, but there is nowhere to follow its progress. Package `CHANGELOG.md` files are
complete but have no dates, are split across more than twenty packages, and are written for someone
upgrading. The site also has few dated pages that people can link to or share.

A regular post solves this only if it's cheap to write. Working out weeks later what shipped, whether
it reached npm and where it's documented is the slow part. The person or agent who made the change
knows all of that when they open the pull request.

## Decision

**A blog at `www.uptimizr.com/blog/`,** built by the Astro marketing site (`oss/apps/web`) from
Markdown files in this repository.

- Each post has one lead story and a "Shipped since last time" section. The maintainer writes and
  signs it, about every one to two weeks.
- Readers subscribe by RSS. Each post can link to a thread in GitHub Discussions, or elsewhere. The
  site has no comments and no email list, so it collects no reader data for either.
- Posts cover the open-source project only. The rule in
  [ADR 0055](./0055-marketing-site-links-cloud-waitlist.md) applies to them as it does to the rest of
  the site, and the scrub gate checks them.
- A post about future work gives the date it was written, promises no delivery date, and labels code
  for APIs that don't exist yet as planned.

**A blog note in each user-visible pull request.** The pull request adds one file to `.blog-notes/`
with the kind of change, the packages it ships in, a link to its docs page, and one or two sentences
for readers. [`.blog-notes/README.md`](../../.blog-notes/README.md) defines the format and when a note
is needed.

- A docs link is required, so a feature can't be announced before it's documented.
- A change is announced only once it's released: its commit must be in a git tag for every package
  the note lists. Until then, the note waits for a later post.
- The pull request that publishes a post deletes the notes it used.

The build plan is in [`docs/phases/blog-plan.md`](../phases/blog-plan.md).

## Consequences

### Positive

- The "Shipped since last time" section can be drafted by a script from facts recorded with each
  change.
- Because each note is its own file, parallel pull requests don't conflict.
- Posts are reviewed, versioned and checked like the rest of the repository, with no CMS.

### Negative / trade-offs

- User-visible pull requests have one more file to add, next to the changeset. Until a check exists,
  only the instructions and reviewers catch a missing one.
- A note and a changeset can overlap. They have different readers, and the note stays short.
- A blog that stops being updated makes a project look abandoned. A quiet period can have a short post
  with only the "Shipped since last time" section.

## Alternatives considered

- **Build the section from changesets alone.** Changesets have no docs links, often explain the
  implementation, and don't exist for changes that release nothing. They remain the second source, to
  catch changes without a note.
- **Add blog fields to changesets.** Changesets reads the frontmatter as a map of packages to version
  bumps, so extra fields would break it. `changeset version` also deletes the files at release time,
  which can be well before a post is written.
- **Publish on Medium or dev.to only.** Search credit would go to another domain. They're still useful
  for copies that name the original as canonical.
- **Put the blog in the docs site.** The docs describe how things work today. Dated posts would mix
  old statements into the reference, and into the `llms.txt` files generated from it.
