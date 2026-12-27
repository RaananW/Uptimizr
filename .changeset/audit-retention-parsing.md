---
"@uptimizr/collector-server": patch
---

`AUDIT_RETENTION_DAYS` no longer reads a typo as "keep forever". A value that is not a number, or is negative, now stops the collector at startup with a message that names the setting, as `EVENT_RETENTION_DAYS` already does. A blank value now means the default of 30 days instead of forever. Set `0` to keep audit rows forever.
