---
name: new-skill
description: Create or improve a reusable skill.
---

# New skill

1. Ask what the skill should do and when it should apply, unless the user already said. If the work was just done in this chat, take the steps from there.
2. Choose the place: `.moth/skills/<name>/SKILL.md` to share it with the project, or `~/.moth/skills/<name>/SKILL.md` to keep it for this user.
3. Write front matter with `name` (lowercase words joined by hyphens) and `description`. The description decides when the skill loads, so say what it does and what requests it fits, in one or two sentences.
4. Write the body as short steps. Include the commands, formats and traps that are specific to this task. Leave out what a good engineer already knows. Put long reference material in separate files beside SKILL.md and say when to read each one.

Tell the user they can run it with `/<name>`. A new skill is available from the next chat on.
