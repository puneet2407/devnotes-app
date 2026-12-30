---
description: Turn Devnotes session summaries on or off, or show the setting
argument-hint: "[on|off]"
disable-model-invocation: true
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/launch.mjs" hook summaries:*)
---

The user ran this command to see or change their own setting. Result:

!`node "${CLAUDE_PLUGIN_ROOT}/launch.mjs" hook summaries "$ARGUMENTS"`

Repeat that result to the user word for word. Do nothing else.
