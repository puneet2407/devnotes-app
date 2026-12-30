---
description: Show this folder's Devnotes card, or `open` it in the dashboard
argument-hint: "[open]"
allowed-tools: Bash(curl -s -o /dev/null -w %{http_code} http://127.0.0.1:*), Bash(open http://127.0.0.1:*)
---

Arguments: $ARGUMENTS

Find the project for the current working directory with the devnotes `find_project_for_path` tool.

If the arguments are `open`:
- Check the dashboard is running: `curl -s -o /dev/null -w %{http_code} http://127.0.0.1:${DEVNOTES_PORT:-7337}/api/health` (use 7337 unless DEVNOTES_PORT is set).
- If it answers 200, run `open http://127.0.0.1:<port>/#/p/<slug>` (or `/#/` when there's no project) and reply with one line.
- If not, tell the user the dashboard isn't running: `devnotes init` keeps it running (it is a separate install from this plugin, see https://github.com/puneet2407/devnotes-app), and give the URL to open afterwards.

Otherwise (no arguments):
- No project: say this folder isn't linked to a Devnotes project, list the projects (`list_projects`), and offer to create one for this folder (`create_project` with `path` set to the current folder).
- A project: call `get_project` and show a compact view: name and status, "Where you left off", "How to run", open todos (`list_todos`) and in-progress board cards (`list_tasks` with column "In progress"). Keep it short.
