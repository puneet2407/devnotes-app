// Bundles the hooks and the MCP server into plugin/dist so the plugin runs on its own,
// including from Claude Code's plugin cache (where ../packages paths would not exist).
import { build } from 'esbuild';
import { copyFileSync, existsSync, writeFileSync } from 'node:fs';
import { notices } from '../scripts/notices.mjs';

const common = {
  metafile: true, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning',
  // Some bundled dependencies are CommonJS and call require().
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
};

const hook = await build({ ...common, entryPoints: ['src/hook.ts'], outfile: 'dist/hook.js' });
const mcp = await build({ ...common, entryPoints: ['../packages/mcp/src/index.ts'], outfile: 'dist/mcp.js' });
writeFileSync('dist/THIRD_PARTY_NOTICES.txt', notices([hook, mcp].flatMap((r) => Object.keys(r.metafile.inputs))));
// The credential tools need the Swift Keychain helper next to mcp.js (see defaultHelperPath).
const helper = '../packages/keychain/bin/devnotes-keychain';
if (existsSync(helper)) copyFileSync(helper, 'dist/devnotes-keychain');
else console.warn('plugin: no Keychain helper (build @devnotes/keychain on macOS); credential tools will say it is missing');
console.log('plugin: built dist/hook.js and dist/mcp.js');
