---
description: Add an entry to today's Devnotes journal
argument-hint: "[entry; empty = summarise this session so far]"
---

Add a journal entry to Devnotes.

Entry: $ARGUMENTS

1. Find the project with the devnotes `find_project_for_path` tool (current working directory). If none, write a general entry (no project).
2. If the entry above has text, save exactly those words with `add_journal_entry` and `source: "you"`.
3. If it's empty, write 2-4 short lines on what was done in this session so far (concrete: what changed, what was decided, what's next) and save them with `source: "session"`.
4. Reply with one line.
