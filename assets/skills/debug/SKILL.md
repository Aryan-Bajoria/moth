---
name: debug
description: Find the root cause of a bug, failing test or crash.
---

# Debug

1. Reproduce it with the smallest command you can. If you cannot reproduce it, say what you tried and what you need.
2. Read the whole error. Find the first point where the real state differs from what the code expects.
3. Write down one guess that explains every symptom. Test it with a log line, a narrower input or `git bisect`. If it is wrong, drop it and use what you learned.
4. Fix the cause, not the place where it showed up. Look for the same mistake nearby.
5. Add a test that fails without the fix. Remove any logging you added.

Report the cause in one or two sentences, then the fix, then how you confirmed it.
