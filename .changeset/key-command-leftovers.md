---
"@uptimizr/collector-server": patch
---

Keep pasted secrets out of the CLI's output in two more cases. `uptimizr <key>` without a command no longer repeats the key. `list-keys` and `revoke-key` no longer print part of a database password that holds an unescaped `/`, `?` or `#`. They also run on Node 22.0 now.
