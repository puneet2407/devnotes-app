# Devnotes

A notebook for your coding projects that Claude Code can read and write: how to run each project, links,
decisions, todos, a board, a journal, and where you left off. Open a project folder in Claude Code and
Claude already knows its card.

Your notes are plain markdown files in `~/devnotes` on your Mac. Edit them in any editor, in the Devnotes
dashboard, or by asking Claude. No account, no sync, no telemetry.

**Status:** early (0.x), and Mac only.

## Install

You need a Mac, [Claude Code](https://claude.com/claude-code), and Node 22.16 or newer, but not 23
([Which Node](#which-node)).

```bash
claude plugin marketplace add puneet2407/devnotes-app#release
claude plugin install devnotes@devnotes
```

Restart Claude Code in a project folder and say "create a Devnotes project for this folder". From then on,
sessions in that folder start with its card. `/devnotes:recall how do I run this?` asks your notes a question.

To update: `claude plugin marketplace update devnotes && claude plugin update devnotes@devnotes`, then restart
Claude Code. To remove it: `claude plugin uninstall devnotes@devnotes`; your notes stay.

The plugin is enough to use Devnotes from Claude. The [dashboard](#dashboard) is a separate, optional install.

## Privacy

- **The dashboard** talks only to its own server on `127.0.0.1`. Fonts ship with it, and an image on
  the web that a note points to is shown as a link, not loaded.
- **Claude** sees what it reads: when you use Devnotes from Claude, the notes it opens go to Anthropic
  as part of your conversation. With the plugin, that includes the project card at the start of each
  session in a project folder.
- **Session summaries** are off until you turn them on. When on, each finished session in a project
  folder sends a digest (your messages, Claude's replies, the names of edited files; at most 24,000
  characters, no tool output) with the project's name, "Where you left off" and open todos and cards
  to Claude Haiku on your own Claude account. Before it is sent, secrets are
  replaced with `••••`: known key formats, private keys, passwords in URLs, long random strings, anything
  written like `password: …` or `TOKEN=…`, and those same values wherever else they appear. The reply is
  filtered the same way before it is saved. This can't catch everything: a password that looks like an
  ordinary word, with nothing around it saying what it is, gets through. Now and then it hides something harmless.
- **Credentials** are off. Devnotes can also keep passwords and API keys in the macOS Keychain; that part is
  not ready for everyone yet: [docs/CREDENTIALS.md](docs/CREDENTIALS.md). Don't put secrets in your notes: they are plain text.

## What the plugin does

- **Session start**: in a folder that belongs to a project (its card's `path`), Claude gets the card:
  where you left off, how to run it, open todos, board cards in progress, the last journal entry.
  Outside a project it adds nothing.
- **Session end** (optional, off until you run `/devnotes:summaries on` or turn it on in the dashboard's
  Journal page; see Privacy above): in the background, a short `claude -p --model haiku` call (no tools, nothing saved)
  turns the session into a 2-4 line journal entry, refreshes "Where you left off" and adds new
  follow-ups to the Backlog. Chats that changed nothing are skipped without a model call, a
  resumed session is only summarized from where it stopped, and a hand edit to the card made
  meanwhile is never overwritten. It never delays the session from closing.
  `DEVNOTES_SUMMARY=off` keeps it off whatever the setting; outcomes (no transcript text) go to `~/devnotes/.devnotes/hooks.log`.
- **Commands**: `/devnotes:note`, `/devnotes:link`, `/devnotes:todo`, `/devnotes:journal`,
  `/devnotes:recall <question>`, `/devnotes:devnotes [open]`, `/devnotes:summaries [on|off]` (short forms like `/note` work when
  no other plugin uses the name).
- **Tools**: Claude can read, search and write your notes ([the list](docs/MCP.md)). What Claude deletes goes to
  the trash; these tools can't delete anything for good.

## Dashboard

A web page on your own Mac with every project, the board, the journal, search and the trash. For now it is
installed from source, with [pnpm](https://pnpm.io):

```bash
git clone https://github.com/puneet2407/devnotes-app.git && cd devnotes-app
pnpm install && pnpm build
npm install -g ./packages/cli   # the `devnotes` command (one bundled file, no dependencies)
devnotes init                   # notes folder + always-on dashboard, then prints how to connect Claude
devnotes open                   # the dashboard, at this folder's project if it has one
```

`devnotes init` creates `~/devnotes` (or `DEVNOTES_HOME`), copies the app to
`~/Library/Application Support/devnotes/app` and installs a launchd agent,
`~/Library/LaunchAgents/dev.devnotes.plist`, that runs the dashboard on http://127.0.0.1:7337 at
login and restarts it if it crashes. It runs the Node you ran `init` with, so run `devnotes init`
again after switching Node versions or updating Devnotes. `--no-service` skips the agent.

Port 7337 in use? `init` tells you what has it. Pick another with `DEVNOTES_PORT=7400 devnotes init`; Devnotes
remembers it, also after updates. Claude doesn't use the port, so it works either way.

| Command | What it does |
|---|---|
| `devnotes status` | notes folder, whether the dashboard answers, the service and the Node it uses, versions that don't match |
| `devnotes restart` | restart the service |
| `devnotes uninstall` | remove the service; your notes stay |
| `devnotes serve` | the dashboard in this terminal (what the service runs) |
| `devnotes mcp` | the MCP server on stdio, for Claude Desktop or `claude mcp add` |

`--help` after any command only prints help, and an option a command doesn't know stops it before it does anything.

Logs: `~/Library/Logs/devnotes/dashboard.log`. Claude does not go through the service: Claude
Code and the desktop app each start their own `devnotes mcp` (or the plugin's copy), which works
on the same files, so Claude keeps working when the dashboard is off.

It reads the same folder as everything else (`~/devnotes` or `DEVNOTES_HOME`) and works with
Claude off. Edit a file in VS Code and the open page updates. If you and another editor (or Claude)
change the same note or card section, saving shows a banner with **Reload theirs** / **Keep mine**
instead of overwriting. Delete moves things to the trash, with Undo.

- **Board** (`#/board`): one column per `## ` heading in each project's `tasks.md`, so a column you
  type by hand shows up too. Drag cards between columns or use a card's **Move to…** menu. Filter by
  project with the chips.
- **Journal** (`#/journal`): a week at a time, with a month calendar (dots mark days with entries).
  In today's box, lines starting with `- [ ]` become todos in the project you pick; the rest is the entry.
- **Trash** (`#/trash`): restore anything you or Claude deleted. **Empty items older than 30 days**
  asks once more before deleting for good. It is the only way anything is ever deleted for good,
  and Claude can't reach it.

The server only answers requests addressed to localhost and only accepts writes that carry its
`x-devnotes` header, so other websites open in your browser can't read or change your notes.

## Claude without the plugin

The plugin brings its own copy of the MCP server. Without it, use the one in the `devnotes` command;
`devnotes init` prints both of these with your paths filled in. Don't add it to Claude Code next to the
plugin: Claude would get every tool twice.

**Claude Code**

```bash
claude mcp add -s user devnotes -- devnotes mcp
```

**Claude desktop app**: add this to `~/Library/Application Support/Claude/claude_desktop_config.json`
and restart the app:

```json
{
  "mcpServers": {
    "devnotes": {
      "command": "/abs/path/to/node",
      "args": ["/Users/you/Library/Application Support/devnotes/app/devnotes.js", "mcp"],
      "env": { "DEVNOTES_HOME": "/Users/you/devnotes" }
    }
  }
}
```

Use the full path to a suitable Node (next section). The desktop app doesn't load your shell's PATH, so a
bare `node` may be an older one.

## Which Node

Search uses the SQLite built into Node, with its FTS5 extension. Official builds have it from 22.16 on and
from 24 on; 23 does not. Homebrew's Node uses Homebrew's own SQLite: its 23.7 lacks FTS5, newer ones are
untested. The `devnotes` command and the plugin check this at start and say so if your Node won't do.
To check one yourself, this should print nothing:

```bash
/path/to/node -e "new (require('node:sqlite').DatabaseSync)(':memory:').exec('CREATE VIRTUAL TABLE t USING fts5(x)')"
```

## Develop

```bash
pnpm install
pnpm build
pnpm test               # every package
pnpm typecheck
pnpm dashboard          # builds, then serves http://127.0.0.1:7337 (DEVNOTES_PORT to change)
pnpm seed:example       # rewrites the sample notes in examples/devnotes
```

Set `DEVNOTES_HOME=$PWD/examples/devnotes` to work on sample notes instead of your own.
Working on the UI: `pnpm dev:server` in one terminal, `pnpm dev:web` in another (Vite on
http://127.0.0.1:5173, proxying `/api` to the server).
Node 22 prints an `ExperimentalWarning` for `node:sqlite`; it's harmless.

To run the plugin from your checkout, `pnpm build` first, then `claude --plugin-dir /path/to/devnotes-app/plugin`.

**Making a release:** `pnpm set-version <x.y.z>` (one version for everything; Claude Code only updates people
when it changes), commit, then `pnpm release:plugin`. It builds, puts the result on your local `release` branch
and prints the push command; it pushes nothing.

## Layout

```
packages/
  core/        file store, markdown parsers, search index, watcher
  mcp/         stdio MCP server (bin: devnotes-mcp)
  server/      dashboard API (Fastify, 127.0.0.1 only) + live-refresh events
  web/         dashboard UI (React + Vite)
  keychain/    Swift Keychain helper (Touch ID) + masked command runner, for credentials
  cli/         the `devnotes` command, bundled with the web app and the helper
plugin/        Claude Code plugin: hooks, slash commands, bundled MCP server
docs/
  FORMATS.md       the on-disk format: read this first
  MCP.md           the tools Claude gets
  CREDENTIALS.md   the credentials feature, off by default
scripts/
  seed-example.mjs
examples/devnotes/   sample notes folder (regenerate with pnpm seed:example)
```

## Help and licence

Something broken or missing? Open an [issue](https://github.com/puneet2407/devnotes-app/issues) (leave your own notes
out of it). A security problem? See [SECURITY.md](SECURITY.md).

[MIT](LICENSE). The packages Devnotes bundles keep their own licences, listed in `THIRD_PARTY_NOTICES.txt`
in each build.
