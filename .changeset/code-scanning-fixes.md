---
"@uptimizr/sdk-core": patch
"@uptimizr/db": patch
---

Session IDs on pages served over plain http now come from `crypto.getRandomValues` instead of `Math.random`, because `crypto.randomUUID` exists only in secure contexts. The audit log records a `__proto__` request parameter as an ordinary field, and health-score weight overrides and query segments no longer use request-supplied names as property keys.
