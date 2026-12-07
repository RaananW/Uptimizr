---
"@uptimizr/react": patch
"@uptimizr/dashboard": patch
---

The session replay panel follows a live session with `ReplayPlayer` and the live source of `@uptimizr/replay` instead of its own copies, which fixes several gaps:

- Events are no longer lost when more than 200 arrive before the live connection opens or while it is down, or when SDK batches arrive out of order.
- "Resume live" returns to the newest event. It used to return to where you had left it.
- The scrubber and the event timeline keep the same scale while you review a live session, and the timeline shows every event of a batch at once.
- The playhead no longer runs ahead after the dashboard was in a background tab.

`CollectorApi.liveSession` and `useSessionTail` work as before, with three additions. When a reconnection would leave a gap, they deliver the whole session after `onReset`. They close the connection and report `idle` when the session has ended. Events that don't match the schema are skipped.
