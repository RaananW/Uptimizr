---
"@uptimizr/react": minor
"@uptimizr/dashboard": minor
---

The dashboard loads only the panels you can see. A panel queries the collector when it is about to scroll into view and not while it is collapsed, and a live refetch touches only the panels on screen. An overview used to send about 70 requests on load and 740 or more a minute while live, over the collector's default limit of 600. Live events from visitors in different scenes no longer bypass the 5 second refetch throttle.

A panel that still shows data for the previous filters or session is dimmed and marked "Updating…" until the new data arrives. A new collector URL or API key in the dashboard's form takes effect when you press Load, for every panel at once.

Every `CollectorApi` read method takes `{ signal }` as its last argument and cancels its request when the signal aborts, and the catalog panels pass `ctx.signal`, so queries superseded by a filter change stop. `usePanelData` takes `{ active }` as a fourth argument, for hosts that want to hold back panels that are out of view; without it nothing changes. Its result has a new `outdated` flag, `true` while the data belongs to other filters, another session, other settings or another collector than the context. `useAsync` passes its loader an `AbortSignal`.
