---
title: "Which came first? When events share a millisecond"
description: "A click and the event it triggers often share a millisecond, and your database may return them swapped. Why that happens, how we fixed it, and how to check."
date: 2027-01-18
tags: [engineering, databases, release]
---

A visitor clicks a door in your 3D scene. Your app opens it and sends an event of its own, `door_opened`. Both
events carry the same millisecond. Later you read the session back, and the list says: `door_opened`, then the
click.

No event is missing, and both times are correct. Only the order is wrong, and the order is all that tells you
which event caused the other.

Before collector 2.7.2, this could happen on three of the four databases Uptimizr can store events in. If you
keep events in a table of your own, you may have the same mistake. It has little to do with 3D, and [you can
check for it](#check-your-own-table) in a few minutes.

## How wrong it was

We stored sessions with the packages of collector 2.7.1, read them back, and compared the order with the one
they were sent in. In each session, some events share one millisecond. This is how many of 180 sessions came
back in the wrong order, on ClickHouse 24.8, SQL Server 2022, Postgres 16 and DuckDB:

| In one millisecond                    | ClickHouse | SQL Server | Postgres | DuckDB |
| ------------------------------------- | ---------- | ---------- | -------- | ------ |
| A click, then a custom event          | 180        | 10         | 10       | 0      |
| Session start, then a camera sample   | 180        | 2          | 2        | 0      |
| Three custom events, then session end | 0          | 18         | 23       | 0      |
| Three batches of three events         | 180        | 106        | 39       | 0      |
| 200 custom events                     | 180        | 180        | 180      | 0      |

DuckDB, the default, was always right. ClickHouse was wrong every time in four of the five cases. With a few
events in one batch, Postgres and SQL Server were wrong only now and then. In one way that's worse: you can
look at ten sessions and see nothing.

Don't read the small numbers as rates. They depend on the size of the events and on what was stored just
before. The measurements in the [decision
record](https://github.com/RaananW/Uptimizr/blob/main/docs/adr/0065-event-order-within-a-millisecond.md) of
the fix found the click swapped in only 1 of 60 sessions on Postgres and on SQL Server. No event was lost or stored
twice.

## Nobody promised you an order

We read a session with `ORDER BY ts`, where `ts` is the time of the event. That tells the database to sort by
time. It says nothing about two rows with the _same_ time, so the database may return those in any order it
likes. That's not a bug in the database. What you get is a side effect of how it stores and reads rows.

You can see it on an empty Postgres, without Uptimizr. This stores 200 rows with one and the same time,
numbered from 1 to 200, with texts of different lengths:

```sql
CREATE TABLE demo (session text, ts timestamptz, n int, note text);

INSERT INTO demo
SELECT 's1', '2027-01-18 10:00:00.123Z', n, repeat('x', n * 7919 % 900)
FROM generate_series(1, 200) AS n;

SELECT n FROM demo WHERE session = 's1' ORDER BY ts;
```

One client, one insert, and still the answer goes 12, 13, 14, **138**, 15, 16. Postgres keeps rows in pages of 8 kB:

![Diagram of two Postgres pages. The first page ends with rows 10 to 14, followed by row 138. The second page starts with rows 15 to 19.](./pages.png)

Our events have different sizes too, and several sessions are stored at the same time, so they compete for the
same gaps. SQL Server does something similar. Which of the same 200 rows were swapped changed with the types
of the columns, and even between two tests of the same tables.

ClickHouse is different. It sorts the rows of a table when it writes them, by the columns you choose. Our
table is sorted by project, then type of event, then time. So events of one millisecond came back in the
alphabet's order: `custom` before `pointer_click`, and `camera_sample` before `session_start`. That explains
the zero in the table above as well. `custom` comes before `session_end` in the alphabet, and that happens to
be right.

With 200 events of one type, the alphabet doesn't matter. In our test, those were stored in the right order,
and only got mixed up when the read sorted them by time. The answer can even change: with three batches,
reading the same session twice in a row gave two different orders in 5 of 180 cases.

## How we found it

Nobody had reported it to us. Our browser tests record sessions in sample apps and read them back. They only
ran on DuckDB. In December we made them [run on the other
databases](https://github.com/RaananW/Uptimizr/pull/558) too, and on Postgres one of them failed. It expected
a session to end with `session_end`, and got a mesh interaction. The last four events all had the same time.

That test failed in about one run out of ten. A test like that is easy to call flaky and run again, but this
one was right. On ClickHouse, where the order was the most wrong of all, the same test passed, thanks to the
alphabet.

We even had it in writing. A [decision
record](https://github.com/RaananW/Uptimizr/blob/main/docs/adr/0063-paged-session-reads.md) from two days
earlier says that outside DuckDB the order within a millisecond "is not defined". It was listed there as a
limitation, and it was a bug.

## Why the obvious fixes don't work

**Sort by the time of arrival as well.** The SDK sends events in batches, and a batch arrives as a whole. All
its events have the same arrival time.

**Use a finer clock.** That makes equal times rarer, but doesn't rule them out, and browsers round their finer
clock on purpose. In Chromium we called `performance.now()` twice in a row, 100,000 times. In more than 99% of
the cases, both calls returned the same number.

**Let the SDK number its events.** That would be the most exact answer. But every SDK would have to do it, and
so would every client that people wrote themselves. Until the last old one is gone, you need another solution
next to it. We can still add this later.

**Let the database number its rows.** For a new table in a single Postgres, that's the simplest way: with an
identity column as a second sort key, the 200 rows above come back in order. (Only sort by it. Asking for
"everything after number 500" can miss rows of a transaction that isn't finished yet.)

But the tables of a running collector exist already, and can be huge. Adding such a column makes Postgres and
SQL Server write every row again. ClickHouse has no identity column. It can generate ascending ids, and they
kept the order in our test, but we would have needed one design for ClickHouse and another for the other two.

## What we do now

The order was there all along: a batch is a list. We just never stored the position. Now the collector gives
each event a number, in the order of the list, and goes on counting in the next batch. A session is sorted by
three things:

```sql
ORDER BY ts, inserted_at, event_order
```

`ts` is the time of the event. `inserted_at` is the time the batch was stored, by the database's own clock. It
puts the batches in order, even if they went through two collectors whose clocks disagree. `event_order` is
the new number, and settles the order inside a batch. DuckDB doesn't need it, because it has a hidden row
number that we already sorted by.

With that, every number in the table above is 0. The [decision record for the
fix](https://github.com/RaananW/Uptimizr/blob/main/docs/adr/0065-event-order-within-a-millisecond.md) has the
details and the alternatives.

### What it costs

- **Space:** 8 bytes per event on Postgres and SQL Server, about 1% of an event, and about 4 bytes on ClickHouse.
- **Reading on SQL Server:** about 6 ms more for each 1,000 events of a replay. A session of 20,000 events
  took 280 ms instead of 152. On Postgres and ClickHouse, replays took about as long as before.
- **Camera paths:** the path of one session with 5,000 points took 47 ms instead of 30 on ClickHouse, and 34
  instead of 27 on SQL Server. The [paths through a whole project](/docs/api/query/) took 14% longer on
  Postgres, 22% on ClickHouse and 59% on SQL Server.

Storing events didn't get measurably slower. These figures are from the decision record, not from the
experiment above.

### What we can't repair

**Old events.** The order inside a batch was never stored, so nobody can bring it back. Sessions stored before
the upgrade now start with `session_start` and end with `session_end`, their batches are in order, and every
replay gives the same answer. The rest is a guess. We read the 180 clicks from the first row of the table with
the new version: on Postgres, 10 were still swapped, and on ClickHouse all 180.

**Batches that overtake each other.** When a page closes, the last batch can arrive before the one that was
sent just before it. If both have events of the same millisecond, they're ordered by arrival.

**Analyses that look for the nearest event.** Some match a click with the closest camera sample in time. If
two samples are equally close, either can be picked. The decision record for the fix lists them.

## Check your own table

You need a table of events and a column that says which belong together, such as a session, an order or a device.

**1. Count the events that share a time.** Replace the names with yours. On a large table, add a time range,
because this reads all of it:

```sql
SELECT count(*) AS moments, sum(n) AS events, max(n) AS largest
FROM (
  SELECT count(*) AS n FROM events
  GROUP BY session_id, ts
  HAVING count(*) > 1
) AS shared;
```

`moments` says how often it happens, and `largest` how many events share a single time. If you get 0 moments,
you're safe for now.

**2. Look at every `ORDER BY` that ends with a time.** Unless something unique comes after it, the order of
those events is undefined. A random id is unique, but it only makes the answer repeatable, not right.

**3. Be extra careful if you read in pages.** This is where a wrong order turns into wrong data. We read the
200 rows of the demo in pages of 20, with `LIMIT 20 OFFSET 0`, then `OFFSET 20`, and so on. Row 1 came back
four times, and rows 20, 39 and 58 never. Each page is a query of its own, and nothing makes them agree.
(Uptimizr splits its pages by time, so it didn't lose events this way.)

The fix is the same everywhere: store the position while you still know it, and sort by it after the time. If
your events come in batches, don't start at 0 in each one, or the batches get mixed up. Go on counting, or
store the order of the batches too. And don't put it off: the order of what you store until then is gone.

## Shipped since last time

### Before you upgrade to collector 2.7.2

This only concerns you if you store events in Postgres, SQL Server or ClickHouse. See [upgrades that add a
column](/docs/deploy/collector/#upgrades-that-add-a-column).

- **The first start adds a column** to two tables. It writes no stored row again, so it takes a moment,
  whatever the size of the table.
- **Long queries can get in the way.** On Postgres and SQL Server, the collector needs each table to itself
  for that moment. While a long query or a `pg_dump` is running, it says that it's waiting, and gives up with
  an error after two minutes. Collectors that are already running keep storing events, with a pause of a few
  seconds at most. To choose the moment yourself, run `uptimizr migrate` first.
- **You can upgrade several collectors one by one.** The previous version works on the upgraded database, but
  still stores its events without the number.
- **If you use our query builders on tables of your own,** they now expect the columns `inserted_at` and
  `event_order`. The [changelog](https://github.com/RaananW/Uptimizr/blob/main/oss/packages/db/CHANGELOG.md)
  says how to leave them out. (`@uptimizr/db` 2.6.0)

### Fixed

- **Replays keep the order of events within a millisecond,** as described above. The docs list [the
  exceptions](/docs/api/query/#replay-raw-events). (`@uptimizr/collector-server` 2.7.2, `@uptimizr/db` 2.6.0,
  `@uptimizr/db-postgres`, `@uptimizr/db-mssql` and `@uptimizr/db-clickhouse` 2.4.0)
- **Starting a collector on Postgres no longer stops the others.** If one started during a `pg_dump`, no
  collector could store events until the dump was done. Now a collector that is up to date starts at once. The
  first start of the new version is the [exception described
  above](/docs/deploy/collector/#upgrades-that-add-a-column). (`@uptimizr/collector-server` 2.7.2,
  `@uptimizr/db-postgres` 2.4.0)
- **Every row of a summary has a name of its own.** Ask an agent which input sources your meshes are used
  with, and it now reads `door · mouse` and `door · touch` instead of `door` twice. If your own code takes the
  mesh out of `label`, use `format=table` instead, which has a column for each. See [the query
  endpoint](/docs/api/query/#one-query-endpoint-the-query-dsl). (`@uptimizr/collector-server` 2.7.1)

Did you find swapped events in a table of your own? Tell us in [GitHub
Discussions](https://github.com/RaananW/Uptimizr/discussions). New posts are in the [RSS feed](/blog/rss.xml).
