---
"@uptimizr/db": patch
---

Fix DuckDB deletes that could leave a collector refusing every API key and failing ingest. A restart helped only until the next such delete. After an unclean exit, opening the database file in another tool, such as the DuckDB CLI, could leave rows out of an index. Deleting an annotation, a saved analysis, a saved panel or a subscription, or recording a subscription firing, then invalidated the whole database. The collector now rebuilds those tables' indexes at every start, which also repairs an affected file.
