---
description: Save a note to this project's Devnotes notebook
argument-hint: "[what to remember]"
---

Save a note to Devnotes for the user.

What to save: $ARGUMENTS

1. Find the project: call the devnotes `find_project_for_path` tool with the current working directory. If it returns null, call `list_projects` and ask the user which project the note belongs to (or whether to create one with `create_project`). Don't guess.
2. If the request above is empty, save the most useful thing from this conversation that isn't written down yet (a decision, a gotcha, how to do something), and say what you chose.
3. Write a short, specific title and a markdown body that future-you can act on without this conversation: include commands, paths and the reason behind a decision. Add one or two tags from `decision`, `gotcha`, `how-to`, or another short word that fits. Never put secrets, passwords, tokens or keys in a note.
4. Call `add_note`. Reply with one line: the note's title and project.
