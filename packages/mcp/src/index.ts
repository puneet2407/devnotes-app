#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// devnotes-mcp: stdio MCP server over ~/devnotes (or $DEVNOTES_HOME).
import { runStdio } from './stdio.js';

await runStdio();
