---
description: Add a todo to this project's Devnotes checklist
argument-hint: "<todo>"
---

Add a todo to Devnotes for the user.

Todo: $ARGUMENTS

1. Find the project with the devnotes `find_project_for_path` tool (current working directory). If none, ask which project (`list_projects`).
2. If the todo above is empty, ask what to add. Otherwise keep the user's wording, trimmed to one short imperative line.
3. Call `add_todo`. Reply with one line.
