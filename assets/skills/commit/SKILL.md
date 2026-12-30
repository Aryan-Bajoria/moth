---
name: commit
description: Commit the current changes with a clear message.
---

# Commit

1. Read `git status`, `git diff HEAD` and the last ten commit messages.
2. Stage only files that belong to this change, by name. Leave out secrets, build output and unrelated edits, and mention what you left.
3. Match the repository's message style. The subject says what the change does, in under 65 characters. Add a body only when the reason is not obvious.
4. Commit. If a hook fails, fix the cause and commit again. Do not skip hooks, amend or push unless asked.

Finish with the commit's short hash and subject.
