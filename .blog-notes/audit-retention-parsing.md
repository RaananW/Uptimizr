---
kind: fix
packages: ["@uptimizr/collector-server"]
docs:
  - /docs/deploy/collector/
---

A typo in `AUDIT_RETENTION_DAYS`, such as `30d`, used to keep the audit log forever without saying so.
The collector now stops at startup and names the setting. A blank value means the default of 30 days;
set `0` to keep audit rows forever.
