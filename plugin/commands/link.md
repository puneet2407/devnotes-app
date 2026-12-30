---
description: Save a link to this project's Devnotes notebook
argument-hint: "<url> [why it matters]"
---

Save a link to Devnotes for the user.

Input: $ARGUMENTS

1. Find the project with the devnotes `find_project_for_path` tool (current working directory). If none, ask which project (`list_projects`).
2. Take the URL from the input. If there's no URL, ask for it. Use the rest of the input as `why`; give the link a short, recognisable title (from the input or what the page clearly is; don't fetch it just for a title).
3. Call `save_link`. Reply with one line.
