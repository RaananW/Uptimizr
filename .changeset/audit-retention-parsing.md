---
"@uptimizr/collector-server": minor
---

`AUDIT_RETENTION_DAYS` no longer reads a typo such as `30d` as "keep forever". A value that is not a number, or is negative, now stops the collector at startup with a message that names the setting, as `EVENT_RETENTION_DAYS` already does.

**Action required** if you set `AUDIT_RETENTION_DAYS` to a negative number or a word to keep audit rows forever: `-1` and words such as `forever` used to do that, and now stop the collector. Set `0` instead. Replace a value with a unit, such as `30 days`, with the number alone (`30`). Audit rows older than that are then deleted. Deployments that leave it unset, blank or at a number of 0 or more are unaffected.
