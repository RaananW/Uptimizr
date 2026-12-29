---
title: "Comparing product variants without falling for false winners"
description: "Test ten identical variants the obvious way, and most look like losers. How our variant leaderboard now compares them, and what it still can't tell you."
date: 2027-01-11
tags: [engineering, configurator, release]
---

You have a 3D configurator: a table in oak, walnut, black or white. People turn it around, try a few
finishes, and some of them put it in the cart. The question is an easy one. Does one finish sell better than
the others?

The answer is easy to get wrong, and we got it wrong three times. Collector 2.7.0 adds a test to the
[variant leaderboard](/docs/api/query/#does-starting-on-a-variant-make-a-difference), and the first three
drafts of it found winners or losers where there were none. None of those drafts was released. This post is
about what went wrong, what the test does now, and what it still can't tell you. You don't need to know any
statistics.

## The top row is always a winner

The obvious comparison is a table: for each variant, how many of the sessions that saw it went on to buy. Sort
it, and the best one is on top.

But something is on top even if the variants are all the same. To see how much that matters, we simulated a
configurator in which nothing makes a difference. It has ten variants. Each visitor plans to look at one to
four of them, picked at random. One visitor in five buys, at a random moment during the visit, and then leaves.
Which variants they see has no influence on whether they buy.

With 1,200 sessions, the best of the ten converted 17.8% of its viewers on average, and the worst 12.0%. That
looks like a clear winner, and it's pure chance. Run it again, and another variant will probably be on top.

So you need a way to tell a real difference from a lucky one. That's what these two numbers are for:

- **The p-value** says how often chance alone would produce a gap at least this big if there were no real
  difference. Below 0.05, less than one time in twenty, people usually stop blaming chance.
- **The 95% interval** is the range of true differences that fit your data. If it contains zero, "no difference"
  is still a possible answer.

Both come from a textbook formula. The formula wasn't our problem. Our problem was which sessions we gave it.

## Three drafts, three kinds of false result

**Draft one counted people several times.** It compared the sessions that saw a variant with the sum of all the
other rows. But somebody who looked at five variants is in five rows, so the test believed it had far more
visitors than it did. We tried it on a simulation where half the visitors see only one variant, and the other
half see all of the other nine. Nothing makes a difference there either, but the draft called that one variant
better or worse in 17% of the runs. It should be about 5%.

**Draft two compared viewers with everybody else.** Now each session was on one side only: it saw oak, or it
didn't. That sounds right, but it fails as soon as buyers leave. In our simulation it called 72% of the variants
worse than the rest, although they're all the same. More data made it worse:

![Bar chart of simulated results. Equal variants called better or worse by the discarded draft: 28.5% with 400 sessions, 72% with 1,200 and 100% with 6,000. By the released test: 4.4%, 4.5% and 5.6%.](./equal-variants.png)

The reason is that people who buy leave. Somebody who buys the first variant they see has seen one variant and
missed nine. That's one purchase in favour of a single variant, and one against each of the nine others. In
this simulation, 15% of the people who saw a given variant buy, but 22% of those who didn't see it. Nothing is
wrong with the variant. Buying is what kept people from seeing it.

**Draft three compared by the first event.** Each session now counted only for the variant it started with. You
have that one before you can buy it, so buying can't change it. That fixed the problem above. But the draft took
every custom event for a variant, and apps send other events too. We simulated a shop that sends a
`purchase_confirmed` event along with each purchase, where some people buy before they look at any variant. The
receipt became a "variant" with a perfect conversion rate, and won in every run. Next to it, 32% of the real,
equal variants looked worse than the rest.

## What the test does now

- **You name the variants.** The data doesn't show which events are variants, so you say it, in `testVariants`.
  A receipt can't get in by accident.
- **Each session counts once, for the first named variant it saw.** Whatever it looks at later plays no part.
- **Each variant is compared with the rest:** the sessions that started with one of the other names.
- **Sessions that had already converted** before their first named variant are left out.
- **It says nothing if it can't tell.** With too little data, `p` is `null`. That means "can't tell", never "no
  difference".

In the same simulation, this calls about 5% of the equal variants better or worse. That's as good as it gets:
0.05 is the line, so chance alone crosses it one time in twenty.

## Try it on your own configurator

You need collector 2.7.0; an older one ignores `testVariants` and sends its rows without a test. Send a
[custom event](/docs/guides/events/) named after the variant when it's shown, and pick the variant a session
starts with at random:

```js
const finishes = ["oak", "walnut", "black", "white"];
const finish = finishes[Math.floor(Math.random() * finishes.length)];

showFinish(finish); // your own function
client.track(finish); // when it's shown, not when it's bought
```

Then ask the collector, with the event that counts as success and the names to compare:

```bash
curl -G "https://collect.example.com/api/v1/variant-leaderboard" -H "x-api-key: $KEY" \
  --data-urlencode 'conversion={"type":"custom","name":"add_to_cart"}' \
  --data-urlencode 'testVariants=["oak","walnut","black","white"]'
```

We ran this against a collector 2.7.0 with 1,200 simulated sessions. Each one got a finish at random and stayed
on it. Walnut is put in the cart in 20% of its sessions, the other three in 10%. The answer has one row per
variant, and one for `add_to_cart` that we leave out here. This is the row for walnut, reformatted:

```json
{
  "variant": "walnut",
  "views": 307,
  "sessions": 307,
  "conversions": 73,
  "avg_dwell_ms": 13570.698630136987,
  "started_sessions": 307,
  "started_conversions": 73,
  "rest_sessions": 893,
  "rest_conversions": 78,
  "p": 0,
  "ci95": [0.10179, 0.203828]
}
```

Of the 307 sessions that started on walnut, 73 converted. Of the 893 that started on another finish, 78 did.
`ci95` is the interval for the difference between the two rates. This is the same for all four rows, as rates and
percentage points:

| Start  | `ci95`        | Converts | The rest | `p`      |
| ------ | ------------- | -------- | -------- | -------- |
| walnut | 10.2 to 20.4  | 23.8%    | 8.7%     | 0        |
| black  | −6.2 to 2.2   | 10.9%    | 13.2%    | 0.293106 |
| oak    | −10.6 to −3.1 | 7.2%     | 14.4%    | 0.001143 |
| white  | −9.5 to −1.6  | 8.1%     | 14.0%    | 0.008518 |

Read the interval first. Sessions that start on walnut convert between 10 and 20 points better than the rest, and
zero is nowhere near. `p` is rounded to six decimals, so 0 stands for a tiny number. For black, the
interval runs from −6 to +2 points. It contains zero, so black can't be told apart from the rest.

Oak and white look bad, and here you have to be careful. They're exactly as good as black. They're compared with
a rest that has walnut in it, and walnut pulls that rest up. The test doesn't say that oak is worse than black.

There's one more lesson in these numbers. We know the true advantage of walnut, because we built it in: 10 points.
The interval starts at 10.2, so it just misses the truth. That isn't a bug. A 95% interval misses about one time
in twenty, and this was one of those times. A single result is never the last word.

## What it can't tell you

**Which variant is better, if people can walk on to the next one.** The test is about where a session _starts_. We
gave the same collector 1,200 visitors who browse freely, with walnut again twice as likely to be bought each
time somebody looks at it. The answer for walnut was `p` = 0.45: can't tell. People who start on oak get to
walnut too, and buy it there. Over 4,000 simulated repeats, the test found walnut in 35% of them. With visitors
who stay on one finish, it found walnut in 99%.

So there are two questions, and two ways to set them up. For "which finish should the table open in?", randomise
the start and let people browse. For "which finish sells better?", keep each session on the finish it got.

**Anything, if everybody starts on the same variant.** If your carousel opens with the same default each
time, there's nobody to compare with, and every `p` is `null`.

**The right winner, in a carousel with a random start.** We simulated one where people move on in a fixed order, and
the last variant they see decides: usually 20% buy, but 60% if they stop at the good one. The test called the good
one better in fewer than 1% of the runs, and worse in 18%. The two variants _before_ it came out better in about
70%. As an answer about the start, that's correct: those starts lead to the good one. As a verdict on the variant,
it's wrong.

**A cause, unless your app picks the start at random.** If people arrive on walnut through an ad for walnut tables,
they may simply be keener to buy. A small `p` says the groups differ, not why. Without a random start, this isn't
an experiment.

**That a variant was reported too late.** If the event for a variant is sent only with the purchase, everyone who
"starts" on it buys. We simulated that for one of ten equal variants, and with 6,000 sessions it came out better
in 83% of the runs. Nothing in the data gives it away, so check where your app sends the event.

**That you looked in too many places.** Each row is a test of its own. With ten equal variants and 1,200 sessions,
about a third of our runs had at least one false result somewhere in the table. Choose the names before you look.
If one of ten comes out ahead, test it again on new data.

As of January 2027, the test is in the API and in the [tools for AI agents](/docs/guides/mcp/) (`@uptimizr/mcp`
1.4.0). The dashboard's variant panel doesn't show it yet. The
[docs](/docs/api/query/#does-starting-on-a-variant-make-a-difference) list every rule, and the
[pull request](https://github.com/RaananW/Uptimizr/pull/544) has many more simulated journeys.

## How the simulations were made

Each run draws its sessions from a random number generator with a fixed seed and loads them into DuckDB. For the
drafts and the released test, we ran the query code from the pull request's own commits, not a
re-implementation. A variant counts as better or worse if `p` is below 0.05. The ten-variant numbers come from 400
runs of 1,200 sessions, with these exceptions: 300 runs for draft one and for 6,000 sessions in the chart, and 260
runs for late events. For the 4,000 repeats, we counted the starts directly and used only the released formula.

## Shipped since last time

This release came out on 29 December, a day after the one in the last round-up. Besides the variant test:

### Check this if you use ClickHouse

- **Missing values are now `null`.** A query grouped by camera mode or by a device property listed sessions
  that don't report it under an empty name. They're now listed under `null`, as on the other stores. If your
  code looks for the empty name, change it. See [the query
  endpoint](/docs/api/query/#one-query-endpoint-the-query-dsl). (`@uptimizr/collector-server` 2.7.0,
  `@uptimizr/db` 2.4.0)

### Fixed

- **A bug in your own raycast no longer costs you the click.** If a custom raycast or predicate throws, the
  event still arrives, without the object it hit, and the first error is logged to the console. The Babylon.js
  docs name one exception: a pointer predicate that throws when Babylon calls it itself. A function
  that finds a scene actor and throws no longer stops the rest of the capture either. See
  [three.js](/docs/connectors/three/#if-a-raycast-throws),
  [PlayCanvas](/docs/connectors/playcanvas/#raycast-probes),
  [Babylon.js](/docs/connectors/babylon/#if-a-pick-throws) and [the other
  engines](/docs/guides/mesh-tracking/#engine-support). (`@uptimizr/three` 1.3.1, `@uptimizr/r3f` 1.0.18,
  `@uptimizr/aframe` 1.0.18, `@uptimizr/playcanvas` 1.3.1, `@uptimizr/babylon` 1.3.3, `@uptimizr/babylon-lite`
  1.2.3)
- **Summaries name their groups.** If you asked an agent which operating systems your visitors click with, the
  summary called every group "(unattributed)". Now it names them. See [the query
  endpoint](/docs/api/query/#one-query-endpoint-the-query-dsl). (`@uptimizr/collector-server` 2.7.0)
- **More answers match between the stores.** AR placements that don't report a surface now show up as `unknown` on
  ClickHouse too. Load and placement times with a fraction of a millisecond, which a client of your own may send,
  now land in the same band on every store. See [query endpoints](/docs/api/query/).
  (`@uptimizr/collector-server` 2.7.0, `@uptimizr/db` 2.4.0)

If you compare variants in a configurator, tell us what you'd want to ask next, in
[GitHub Discussions](https://github.com/RaananW/Uptimizr/discussions). New posts are in the
[RSS feed](/blog/rss.xml).
