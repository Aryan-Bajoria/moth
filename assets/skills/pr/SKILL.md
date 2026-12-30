---
name: pr
description: Push the branch and open a pull request.
---

# Pull request

1. If you are on the default branch, create a branch named after the work. Commit pending changes as the commit skill describes.
2. Read every commit and the full diff against the default branch.
3. Push with `git push -u origin <branch>`.
4. Open it with `gh pr create`. Follow the repository's template if it has one. Otherwise write what changed and why, how it was tested, and anything a reviewer should look at closely.

Finish with the link. If `gh` is missing or signed out, push the branch and give the user the title and body to paste.
