---
"@uptimizr/collector-server": patch
"@uptimizr/dashboard": patch
"@uptimizr/db-mssql": patch
---

Refresh dependencies, which also clears a critical `cross-spawn` advisory (GHSA-ghv9-86vm-4v8m) pulled in through `@modelcontextprotocol/sdk`. The collector now uses `@fastify/static` 11, so in all-in-one mode (`dashboardDir`) it no longer serves files whose names start with a dot; the dashboard build contains none.
