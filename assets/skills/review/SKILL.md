---
name: review
description: Review uncommitted changes, a branch or a pull request for bugs.
---

# Review

1. Get the change. With no target, use `git diff HEAD` plus untracked files. If that is empty, compare the branch with the default branch. For a pull request number, use `gh pr diff`.
2. Read each changed function in full, then its callers and tests.
3. Look for: wrong results at the edges, missed error paths, broken callers, race conditions, leaked resources, lost data, security holes, and behavior that changed without a test.
4. Try to disprove each finding by reading more code or running it. Keep the ones that survive.

Report findings from most to least harmful. Each one gets `path:line`, what goes wrong, and the input or state that causes it. Mark a finding you could not confirm as unconfirmed. Leave out style. If nothing survives, say so in one line. Do not edit unless asked.
