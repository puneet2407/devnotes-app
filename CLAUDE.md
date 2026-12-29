# Devnotes: context for Claude Code

Devnotes is a local, Obsidian-style dev notebook: notes, links, todos, a kanban board, a daily
journal and a trash, per project (and credentials, off by default). The user edits it through a dashboard
or any text editor, and Claude reads and writes it through an MCP server. The point: never forget a
project's details again (how to run it, links, accounts, decisions, where you left off).

## Decisions already made (don't revisit without asking)

- **Mac only for v1. Local only. No sharing, no sync, no accounts.**
- Storage is plain markdown in `~/devnotes` (override: `DEVNOTES_HOME`). The format is in
  `docs/FORMATS.md`. Files are the source of truth; the SQLite index is a disposable cache.
- TypeScript, pnpm monorepo, ESM (`"type": "module"`, NodeNext resolution).
- **Node >= 22.16, not 23.** Search uses the built-in `node:sqlite` (FTS5, missing before 22.16 and in 23). Do not add `better-sqlite3`
  or any other native dependency.
- Credentials live in the macOS Keychain, never in `~/devnotes`, never in logs, never sent to Claude.
- The user can do everything without Claude. Claude is one of three ways in (dashboard, editor, MCP).

## Repo map

```
packages/core/     @devnotes/core: store, markdown parsers, search index, watcher
  src/store.ts     Devnotes class: projects, notes, links, todos, tasks, journal, trash
  src/markdown.ts  parsers that keep hand-written lines intact
  src/search.ts    SearchIndex over node:sqlite FTS5, in memory, one per process
  src/version.ts   VERSION, the one version of everything (`pnpm set-version`)
  src/lock.ts      FolderLock: one writer at a time across processes (.devnotes/write.lock)
  src/watcher.ts   chokidar watcher, reports relative .md paths
  test/            vitest, temp folders, injected clock + ids
packages/keychain/ @devnotes/keychain: credential values; the only code that touches one
  helper/main.swift  Swift Keychain helper (Touch ID via LocalAuthentication), JSON over stdin/stdout
  src/keychain.ts    Keychain interface, helperKeychain(), fakeKeychain() for tests
  src/run.ts         runMasked: run a command with values in its env, mask them in the output
packages/mcp/      @devnotes/mcp: stdio MCP server, bin devnotes-mcp
  src/credentials.ts list_credentials, add_credential_placeholder, run_with_credentials
  src/server.ts    createServer({ dn, index }): every tool + the devnotes://project/{slug} resource
  src/stdio.ts     runStdio(): DEVNOTES_HOME, index rebuild, watcher, stdio transport
  src/index.ts     entry (bin devnotes-mcp); the plugin and `devnotes mcp` run the same runStdio
  test/            in-memory MCP client against a temp folder
packages/server/   @devnotes/server: Fastify API for the dashboard + SSE live refresh
  src/app.ts       createApp({ dn, index }): routes, localhost/Host + x-devnotes write guards
  src/dashboard.ts startDashboard(): index + watcher + listen; used by index.ts and `devnotes serve`
  src/index.ts     entry: 127.0.0.1:$DEVNOTES_PORT (7337), watcher -> reindex + broadcast
packages/web/      @devnotes/web: React + Vite dashboard, hash router, no UI framework
  src/components/  ProjectHome, NoteEditor, EditableSection, ConflictBanner, Sidebar, SearchPalette,
                   Board, Journal, Trash, Credentials
packages/cli/      devnotes (bin): init / open / status / restart / uninstall / serve / mcp
  src/main.ts      commands; launchctl, `open` and HTTP come in through Deps (tests inject fakes)
  src/service.ts   launchd agent dev.devnotes: plist, bootstrap / bootout / kickstart / print
  src/launch.mjs   becomes dist/devnotes.js: checks Node, then loads dist/main.js
  build.mjs        esbuild bundle -> dist/main.js + dist/web + the signed Keychain helper
plugin/            @devnotes/plugin: Claude Code plugin; `node build.mjs` bundles to dist/
  src/hook.ts      SessionStart (card as additionalContext) / SessionEnd (spawns detached summarizer)
  src/summarize.ts transcript digest -> `claude -p --model haiku` -> journal, left off, Backlog
  launch.mjs       what the hooks, /summaries and .mcp.json run: checks Node and dist/, then loads the bundle
  node-check.mjs   can this Node run Devnotes (FTS5)? also used by packages/cli/src/launch.mjs
  src/redact.ts    createRedactor(): hides secrets in what a summary sends and in what it saves
  commands/        /note /link /todo /journal /recall /devnotes /summaries (namespaced /devnotes:*)
.claude-plugin/marketplace.json   local marketplace for `claude plugin install devnotes@devnotes`
docs/FORMATS.md    on-disk format: read before touching storage
docs/MCP.md        the tools Claude gets
docs/CREDENTIALS.md  what the credentials feature does, why it is off, how to turn it on
ROADMAP.md         what's next
scripts/notices.mjs  licences of bundled packages -> THIRD_PARTY_NOTICES.txt, used by the three builds
scripts/seed-example.mjs
scripts/release-plugin.mjs  built plugin -> local `release` branch (what people install); never pushes
```

## Commands

```bash
pnpm install
pnpm test            # all packages
pnpm typecheck
pnpm seed:example    # sample data in examples/devnotes
pnpm set-version 0.5.0   # CLI, plugin, MCP server, every package.json
pnpm release:plugin  # needs a clean tree and a raised version
```

## Rules for every change

1. **All reads and writes of notes go through `@devnotes/core`.** Other packages never touch
   `~/devnotes` files directly.
2. **No silent overwrites.** Pass `expectedVersion` from the UI; surface `ConflictError` to the
   user ("changed since you opened it") instead of retrying blindly.
3. **Hand edits survive.** Any parser change needs a round-trip test with hand-typed lines and prose.
4. **Nothing Claude-facing can hard-delete.** The MCP server exposes `trash` / `restore` only.
   `purgeTrash` is dashboard-only.
5. **Secrets never leave the Keychain helper**: not in MCP results, errors, logs, test fixtures
   or the index. MCP only ever returns credential names and env variable names.
6. Paths from user or tool input are slugs or ids, never raw paths (core enforces this; keep it that way).
7. Every package has tests; keep `pnpm test` and `pnpm typecheck` green.
8. Small, readable code. No framework where a function will do.

## Design

Look: Inter + JetBrains Mono, near-white `#F6F7F9` ground, white cards with `#E5E7EB` borders,
12px radius, indigo `#4F46E5` accent, dark `#111827` callout cards. Project colours are dots.

## Rules by area

Format rules: `devnotes.json` holds the folder's format number (`FORMAT` in store.ts); every write goes through
`exclusive`, which refuses if it is newer. When to raise it is in docs/FORMATS.md. Do anything outside the folder that a
write must follow (Keychain, running a command) after `dn.assertWritable()`.

Packaging rules: Claude stays on stdio (no MCP over HTTP); `init` copies the bundle to
`~/Library/Application Support/devnotes/app` and the agent and the printed Claude configs run that
copy (never the repo: a launchd job reading ~/Downloads can wait on a privacy prompt, which looks
like a hang; npx caches get cleared);
the launchd agent runs only the dashboard,
with an absolute node path checked for FTS5 at `init`, `KeepAlive` on crash only (a clean exit, e.g.
another copy holds the port, stays down), logs in `~/Library/Logs/devnotes/`. `uninstall` never
touches notes. `DEVNOTES_SERVICE_LABEL` / `DEVNOTES_LAUNCH_AGENTS` / `DEVNOTES_LOG_DIR` / `DEVNOTES_APP_DIR` exist so a
check can run a second copy without touching the real agent: use them for any by-hand test.

Credentials are off unless `getSettings().credentials === true`, which only a hand edit of settings.json sets: no page,
404 from every `/api/credentials` route, no MCP tools, no helper in the release branch. Keep every new entry point behind it.

Credential rules: core and `.vault.json` hold metadata only (`CredentialMeta` is `.strict()`, no value
field). Values go only through `@devnotes/keychain`: into the Keychain on add/replace, out to the
page on Reveal (after Touch ID), clipboard on Copy (helper writes it directly), and into one
command's env on `run_with_credentials` (Touch ID prompt shows the exact command; output masked).
The generic `trash` can't reach credentials (`trashCredential` is dashboard-only); emptying the trash
deletes the Keychain item. Tests use `fakeKeychain()` and scan every result and file for the value.

Privacy rules: session summaries are off unless `getSettings().sessionSummaries === true`, which only the
user sets (dashboard Journal page or `/devnotes:summaries`; never an MCP tool). The dashboard loads nothing
from outside: fonts are bundled, remote images render as links, and the server sends a CSP.

Summary secrets: everything that goes into the prompt (digest, card, todos, file names) and everything saved
or logged from the reply passes through the session's one `Redactor`, before any clipping. When unsure it hides.
New patterns need a case in both lists in `plugin/test/redact.test.ts` (must hide / must stay).

`launch.mjs`, `node-check.mjs` and `packages/cli/src/launch.mjs` must load on very old Node (12+): no new syntax, no
static `node:sqlite`, no Node flags in the commands that start them. `dist/` stays out of `main`.

Plugin rules: hooks always exit 0 and never block; the summarizing `claude -p` runs with
`DEVNOTES_HOOK_CHILD=1` so its own hooks do nothing (no loops); plugin state and logs go through
core (`readState` / `updateState` / `appendLog`, in `.devnotes/`), never raw file writes; logs never
contain transcript text.

Dashboard rules: every save sends the version the item was opened at (not the latest one a
live reload brought in); "Keep mine" is the only path that overwrites, and only after a click.
Core gained `updateLink`, `updateTodo` and `moveNote` for it.
Board columns come from `listColumns` (tasks.md headings, empty ones included). `POST /api/trash/purge`
is the only caller of `purgeTrash`: fixed at 30 days, needs `{"confirm":"purge"}`, and the UI asks first.

`update_project` can also set `status` (active | paused | done); projects are marked done,
never deleted. `update_project` and `update_note` take an optional `expectedVersion`.
