---
kind: feature
packages:
  [
    "@uptimizr/collector-server",
    "@uptimizr/db",
    "@uptimizr/db-postgres",
    "@uptimizr/db-mssql",
    "@uptimizr/db-clickhouse",
  ]
docs:
  - /docs/deploy/collector/
---

You can now see which API keys a collector has with `uptimizr list-keys`, and shut one off with
`uptimizr revoke-key <keyId>`, for example when an agent no longer needs access. Both work on every
store, and neither ever prints a key.
