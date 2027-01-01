---
"@uptimizr/db-clickhouse": patch
---

Store the right dates in the agent audit log on ClickHouse 26.8 and later.

ClickHouse 26.8 changed how it reads a number sent for a date column: as seconds, no longer as milliseconds. The audit log was the only place that sent one. On these servers, every audit row written since the server was upgraded has a date about 57,000 years ahead:

- `GET /api/v1/audit` shows years such as 58972, and lists these rows before all others.
- `since` never leaves such a row out, and `until` always does.
- `AUDIT_RETENTION_DAYS` never removes them, so the log keeps growing.

ClickHouse 26.7 and earlier are not affected, and neither are events or any other dates.

**Rows that are already stored are fixed too.** Their date is exactly 1000 times the right one, to the millisecond, so the store now recognises them and reads the right date. They are listed and filtered like any other row, and the first cleanup after the upgrade removes those older than `AUDIT_RETENTION_DAYS`. The rows themselves aren't rewritten, so other tools that read `agent_audit` see the wrong dates until `AUDIT_RETENTION_DAYS` removes the rows. For SQL of your own, see [ClickHouse versions](https://www.uptimizr.com/docs/deploy/collector/#clickhouse-versions).

Listing the audit log reads all rows of the project now: with a million of them, it took 100 to 170 ms instead of 30 ms in our test.
