---
"@uptimizr/collector-server": patch
"@uptimizr/db": patch
---

Store creation and update dates in UTC on the DuckDB store. On a host in another time zone, the dates of projects, API keys, annotations, saved analyses, glossary terms, panels, scenes and subscriptions were off by the host's UTC offset, so a new annotation could be dated an hour in the future. Event times, retention, key revocation, the audit log and subscription firings were not affected. Dates that are already stored stay as they are, because the zone they were written in isn't recorded. On a host ahead of UTC, this shows for as long as the offset after the upgrade: items created shortly before it can sort as newer than new ones, a new item can be missing from a limited "newest first" list, and a panel's updated date can be earlier than its created date.
