---
name: simplify
description: Clean up recently changed code without changing what it does.
---

# Simplify

1. Take the uncommitted diff, or the files the user names. Confirm the tests pass first.
2. Look for: logic that repeats something the project already has, abstractions with one user, options nobody sets, checks for states that cannot happen, needless state, deep nesting, names that mislead, comments that restate code, and work repeated inside a loop.
3. Make each cleanup a small edit. Do not change public behavior. Stay inside the scope.
4. Run the tests again.

Report what you removed and why in a few lines. If the code is already simple, say so and change nothing.
