---
description: Answer a question from your Devnotes (notes, cards, links, journal)
argument-hint: "<question>"
---

Answer this from the user's Devnotes notebook: $ARGUMENTS

1. Find the current project with the devnotes `find_project_for_path` tool (current working directory); it may be null.
2. Call `search` with the key words of the question (first within the project if there is one, then across all projects if that finds nothing). Try a second wording if the first finds nothing useful.
3. Read what the hits point to: `get_note` for notes, `get_project` for card sections, `get_journal` for journal hits.
4. Answer briefly from what you found and name the note or card section each fact came from. If the notebook doesn't say, say so plainly and don't fill the gap from memory. Offer to save the answer with /note once it's found out.
