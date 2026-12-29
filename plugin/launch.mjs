// Starts the bundled code: `node launch.mjs hook <mode>` or `node launch.mjs mcp`. Not compiled, so it is
// there in any copy of the plugin and runs on any Node: a copy that can't work says why, instead of nothing.
import { existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { hasFts5, nodeProblem, quietSqliteWarning } from './node-check.mjs';

const NOT_BUILT = 'This copy of the Devnotes plugin has no built files, so it can\'t run. Install it from the release branch' +
  ' (see the README), or run `pnpm build` if this is your own checkout.';

async function start() {
  const what = process.argv[2];
  const bundle = join(dirname(fileURLToPath(import.meta.url)), 'dist', what === 'mcp' ? 'mcp.js' : 'hook.js');
  quietSqliteWarning();
  const problem = existsSync(bundle) ? nodeProblem(process.version, await hasFts5(), process.execPath) : NOT_BUILT;
  if (!problem) {
    process.argv.splice(1, 2, bundle); // as if it had been started directly
    await import(pathToFileURL(bundle).href);
    return;
  }
  if (what === 'mcp') { console.error(problem); process.exitCode = 1; return; }
  // Hooks never fail. Tell the user once per session, at the start, and when they typed a command.
  if (process.argv[3] === 'session-start') console.log(JSON.stringify({ systemMessage: `Devnotes is off: ${problem}` }));
  if (process.argv[3] === 'summaries') console.log(problem);
}

start();
