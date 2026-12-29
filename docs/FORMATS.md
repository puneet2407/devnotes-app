# Devnotes file formats (v1)

Everything lives in one folder, `~/devnotes` by default (override with `DEVNOTES_HOME`).
Every file is plain markdown you can open in any editor. The SQLite index is a cache
and can always be rebuilt from the files.

```
~/devnotes/
  devnotes.json         the format number of this folder: {"format": 1}
  projects/
    <project-slug>/
      project.md        the project card
      notes/            one file per note
        2026-10-28-why-polling.md
      links.md          list of links
      todos.md          checklist
      tasks.md          kanban board, one section per column
  journal/
    2026-12-17.md       one file per day, all projects
  .vault.json           credential details (never values; those are in the Keychain)
  .trash/               deleted files and items, kept 30 days
    manifest.json
  .devnotes/
    settings.json       your choices, e.g. session summaries on or off (off if missing)
    write.lock          empty file; whoever is writing holds a lock on it
    credentials.log     credential access log (no values)
```

Credential **values** are not in this folder. They live in the macOS Keychain; `.vault.json`
holds only their details (see the end of this file).

## The format number (devnotes.json)

`{"format": 1}`, written when the folder is first used; a folder without the file is format 1. Every write
checks it under the lock. If the number is higher than this Devnotes knows, or the file is damaged, that
Devnotes only reads: every write fails with a `FormatError` that says to update. The first public version
sets what all later ones must be able to read, and it can't be changed on other people's Macs. So:

- **Doesn't raise the number:** what older versions already keep. New front-matter keys, new `## ` sections,
  new keys in `.devnotes/*.json`, new files.
- **Raises it:** what an older version would misread, reject or drop. Any new field in `.vault.json` (unknown keys
  are refused there), a new `status`, `source`, credential `type` or trash `kind`, and any change to how ids
  and comments in lists or the journal are written.
- **When it is raised:** convert in `Devnotes.init()`, under the lock, after copying the folder aside, and write the
  new number last. Keep a test that opens a folder of every earlier format.

## IDs and versions

- Every file and every list item has a **ULID** id (`01JF…`, sortable by time).
- Files carry their id in front-matter. List items carry it in a trailing HTML comment,
  `<!-- id:01JF… -->`, which markdown viewers hide.
- A file's **version** is the SHA-256 of its bytes. Every write can pass the version it
  started from; if the file changed in between (you edited it in VS Code, or Claude wrote
  to it), the write fails with a `ConflictError` instead of overwriting.

## project.md

~~~markdown
---
id: 01JF2Y5N8A3Q0P6V7X9Z1B2C3D
type: project
name: Trail Monitor
status: active          # active | paused | done
path: ~/trail-monitor   # optional: lets hooks detect the project from the working folder
tags: [python, scraper]
created: 2026-10-21T19:02:00.000Z
updated: 2026-10-28T23:15:00.000Z
---

## What it is
Python script that polls a park's trail status page every 60 seconds and alerts me when a closed trail reopens.

## Where it lives
- Repo: ~/trail-monitor

## How to run
```bash
cd ~/trail-monitor
source venv/bin/activate
python trail_monitor.py
```

## Services and accounts

## Decisions and gotchas

## Where you left off
Polling works locally. Next: run it as a background job.
~~~

Sections are `## ` headings. The six above are created by default; you can add more.

## notes/&lt;date&gt;-&lt;slug&gt;.md

```markdown
---
id: 01JF2Z…
type: note
project: trail-monitor
title: Why polling and not a scraper service
tags: [decision]        # decision | gotcha | how-to | anything
source: you             # you | claude
created: 2026-10-28T23:10:00.000Z
updated: 2026-10-28T23:10:00.000Z
---
Kept it a local script: free, and fast enough at 60 seconds.
```

## links.md

```markdown
# Links

- [Park trail status](https://trails.example.com) — where the status comes from <!-- id:01JF30… -->
- [GitHub repo](https://github.com/you/trail-monitor) <!-- id:01JF31… -->
```

`— why` is optional.

## todos.md

```markdown
# Todos

- [x] Move secrets out of the script into Keychain <!-- id:01JF32… -->
- [ ] Run the monitor as a launchd job <!-- id:01JF33… -->
```

## tasks.md (kanban)

```markdown
# Tasks

## Backlog
- Write a README for future me <!-- id:01JF34… -->

## This week
- Skip alerts for trails already seen <!-- id:01JF35… due:2026-12-18 -->

## In progress
- Run the monitor as a launchd job <!-- id:01JF36… -->

## Done
- Move secrets into Keychain <!-- id:01JF37… -->
```

Columns are the `## ` headings, in order. Moving a card moves its line.

## journal/YYYY-MM-DD.md

```markdown
# 2026-12-16

## 21:40 · booknook · session <!-- id:01JF38… -->
Added retry handling for failed Stripe webhooks.

## 22:05 · booknook · you <!-- id:01JF39… -->
Check the Stripe dashboard tomorrow.
```

Heading is `time · project-slug (or "general") · source`, then the entry text until the next heading.

## .trash/

Deleting a file moves it to `.trash/<trashId>.md`. Deleting a list item or journal entry
stores the line(s) in `manifest.json` with where it came from. `restore(trashId)` puts it
back. When Claude, the session summary or "Keep mine" replaces text in a note or card section,
the old text is stored there too (`kind: version`); restoring it swaps it with what is there now.
Only the dashboard empties the trash (anything older than 30 days); the MCP server has no
permanent delete.

## .vault.json (credential details)

Only there once credentials are used; they are off by default ([CREDENTIALS.md](CREDENTIALS.md)).

~~~json
{
  "version": 1,
  "credentials": [
    {
      "id": "01JF3A…",
      "name": "Alert email · app password",
      "project": "trail-monitor",
      "type": "password",
      "env": "ALERT_SMTP_PASS",
      "username": "alerts@example.test",
      "rotateDays": 90,
      "usedBy": "python trail_monitor.py",
      "created": "2026-10-28T14:02:00.000Z",
      "updated": "2026-10-28T14:02:00.000Z",
      "valueSetAt": "2026-10-28T14:02:00.000Z",
      "lastUsed": "2026-12-15T09:12:00.000Z"
    }
  ]
}
~~~

- `version` is not read: the folder's format number covers this file too.
- `type` is one of `password`, `login`, `api-key`, `token`, `connection-string`, `other`.
- `env` is the variable a command gets the value in (`[A-Z_][A-Z0-9_]*`), unique within a project.
  Optional: `username`, `rotateDays`, `expires` (YYYY-MM-DD), `usedBy`.
- There is no `value` field, and an unknown key makes the file invalid rather than being kept.
  No `valueSetAt` means a placeholder: nothing is stored yet.
- The value is a generic password in the login keychain: service `dev.devnotes.credential`,
  account = the credential's `id`. Only `packages/keychain`'s Swift helper reads or writes it.
- Trashing a credential moves its details to the trash; its Keychain value is deleted only when
  the trash is emptied.
- `.devnotes/credentials.log` has one JSON line per event (created, value set, revealed, copied,
  ran, denied, edited, trashed), with the command for runs, never a value.
