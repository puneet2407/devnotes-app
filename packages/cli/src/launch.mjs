#!/usr/bin/env node
// What `devnotes` runs: checks Node before loading the real thing (main.js), which an unsuitable
// Node could only answer with a stack trace.
import { hasFts5, nodeProblem, quietSqliteWarning } from '../../../plugin/node-check.mjs';

async function start() {
  quietSqliteWarning();
  const problem = nodeProblem(process.version, await hasFts5(), process.execPath);
  if (problem) { console.error(problem); process.exitCode = 1; return; }
  await import('./main.js');
}

start();
