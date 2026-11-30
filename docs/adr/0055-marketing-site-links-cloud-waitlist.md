# ADR 0055: The marketing site links to the Uptimizr Cloud waitlist

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Project owner

## Context

[Phase 1.5](../phases/phase-1.5-public-web.md) set a strict rule for `uptimizr.com`: the site
presents the open-source collector only, with no hosting, SaaS, pricing or cloud messaging. The
scrub gate (`scripts/scrub-gate.sh`) backs this up by forbidding the hosted app's host anywhere in
the repository.

A hosted version, Uptimizr Cloud, is now planned, and a waitlist page is live on the hosted app's
host (the URL is in `oss/apps/web/src/cloud.ts`). The site's own comparison pages name "you want a hosted service" as a reason
to choose another tool. Visitors who would rather not run a server have no way to say they're
interested.

## Decision

- The marketing site (`oss/apps/web`) links to the Cloud waitlist. It has a "Cloud" link in the
  top navigation, one line under the footer call to action, and an entry in the footer.
- The site says only that a waitlist exists. It makes no claims about pricing, features or dates.
- The URL lives in one file, `oss/apps/web/src/cloud.ts`. The scrub gate exempts that file for the
  host, and only when the host is the line's only forbidden token. Every other file in the
  repository is still checked.
- The docs site (`oss/apps/docs`), `llms.txt`, the packages and the comparison pages stay about the
  open-source collector. Comparison pages keep saying "self-hosted only" while that is true.
- The open-source collector stays fully featured. This ADR doesn't change
  [ADR 0020](./0020-open-core-storage-boundary.md)'s open-core boundary.

## Consequences

### Positive

- Visitors who don't want to self-host have somewhere to go, and the waitlist measures demand.
- The change is small, and the gate still guards the rest of the repository.

### Negative / trade-offs

- The site is no longer purely open-source messaging. Some open-source readers may worry about an
  open-core shift. Keeping claims out of the site, and keeping the collector fully featured, limits
  that.
- Phase 1.5's acceptance check for "zero hosting references" no longer holds for this link. The
  phase doc carries a note pointing here.

## Alternatives considered

- **Mention the hosted version only in community posts.** That was the first plan. It was rejected
  because the site is where most visitors arrive, and they would never see the waitlist.
- **Mention it in the docs and `llms.txt` too.** Rejected for now. Crawlers and AI assistants
  would repeat "hosted version coming" long after plans change, and the docs describe what the
  open-source collector does today.
- **Remove the host from the scrub gate entirely.** Rejected. No hosted code belongs in this
  repository apart from this one link, and the check still catches a package or config that
  points at the hosted service by default, which would send self-hosters' data there. A
  single-file exemption keeps the check useful everywhere else.
