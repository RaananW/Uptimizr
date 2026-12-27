---
"@uptimizr/db": patch
---

Fix the DuckDB audit-log cleanup (`AUDIT_RETENTION_DAYS`), which could leave a collector refusing every API key and failing ingest after every restart, while `/health` still answered `ok`. After an unclean exit, opening the database file in another tool, such as the DuckDB CLI, could leave rows out of an index, and the cleanup's next delete then invalidated the whole database. The cleanup now drops and rebuilds the index around the delete, as the event cleanup already does, which also repairs an affected file.
