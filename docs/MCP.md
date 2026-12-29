# The tools Claude gets

The MCP server (`packages/mcp`) works on the same files as the dashboard. It speaks MCP over stdio only.

| Tool | Input | Returns | Kind |
|---|---|---|---|
| `list_projects` | — | slug, name, status, updated, leftOff | read |
| `get_project` | `project` | card sections + version | read |
| `create_project` | `name`, `path?`, `what?`, `tags?` | project | write |
| `update_project` | `project`, `section` + `text` (`mode?: replace\|append`), `status?`, `expectedVersion?` | project | write |
| `find_project_for_path` | `cwd` | project or null | read |
| `search` | `query`, `project?`, `types?`, `limit?` | hits with snippets | read |
| `add_note` | `project`, `title`, `body`, `tags?` | note (source = claude) | write |
| `get_note` / `update_note` | `id` (+ `body?`, `title?`, `tags?`, `expectedVersion?`) | note | read / write |
| `list_notes` | `project?` | titles, tags, dates (no bodies) | read |
| `save_link` / `list_links` | `project`, `title`, `url`, `why?` / `project?` | link(s) | write / read |
| `add_todo` / `complete_todo` / `list_todos` | … | todo(s) | write / read |
| `add_task` / `move_task` / `list_tasks` | … | task(s) | write / read |
| `add_journal_entry` | `text`, `project?`, `source: you\|session` | entry | write |
| `get_journal` | `from?`, `to?`, `project?` | entries | read |
| `delete` / `restore` / `list_trash` | `id` / `trashId` | trash record(s) | write / read |

- **No tool deletes for good** and none takes a path to a notes file. `delete` moves to the trash, `restore` brings back.
- **No silent overwrites:** `update_project` and `update_note` accept the `version` from `get_project` /
  `get_note` as `expectedVersion`, and are refused if the file changed since. Text they replace goes to the trash.
- Each project is also a resource, `devnotes://project/<slug>`: its card as markdown.
- `list_credentials`, `add_credential_placeholder` and `run_with_credentials` exist only when credentials are
  turned on ([CREDENTIALS.md](CREDENTIALS.md)). None of them returns a value.
