---
"@uptimizr/babylon": patch
---

Fix the timing of `hover_dwell` episodes on Babylon.js. A hover that began between two hover picks was timed from the later pick, so one just over `minDwellMs` could be dropped, and time in a hidden tab could count as dwell. Pressing or clicking a mesh right after moving onto it now also counts as acting on it, so it is no longer reported as hesitation.
