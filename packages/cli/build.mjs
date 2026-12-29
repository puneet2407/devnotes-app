// Bundles the CLI (core, server, MCP and keychain code included) into dist/main.js, started by
// dist/devnotes.js (a small check that runs on any Node), with the
// web app in dist/web and the signed Keychain helper next to it: no runtime dependencies.
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { cpSync, copyFileSync, existsSync, rmSync, chmodSync, writeFileSync } from 'node:fs';
import { notices } from '../../scripts/notices.mjs';

rmSync('dist', { recursive: true, force: true });
const main = await build({
  entryPoints: ['src/cli.ts'], outfile: 'dist/main.js', metafile: true,
  bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning',
  // Some bundled dependencies are CommonJS and call require().
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
await build({
  entryPoints: ['src/launch.mjs'], outfile: 'dist/devnotes.js', external: ['./main.js'],
  bundle: true, platform: 'node', format: 'esm', target: 'esnext', logLevel: 'warning', // left as written: older targets break its import of node:sqlite
});
chmodSync('dist/devnotes.js', 0o755);
writeFileSync('dist/THIRD_PARTY_NOTICES.txt', notices(Object.keys(main.metafile.inputs))); // the web app has its own in dist/web
copyFileSync('../../LICENSE', 'dist/LICENSE');

const web = '../web/dist';
if (!existsSync(`${web}/index.html`)) throw new Error('cli: build @devnotes/web first (pnpm build)');
cpSync(web, 'dist/web', { recursive: true });

const helper = '../keychain/bin/devnotes-keychain';
if (existsSync(helper)) copyFileSync(helper, 'dist/devnotes-keychain');
else console.warn('cli: no Keychain helper (build @devnotes/keychain on macOS); credentials will say it is missing');
execFileSync(process.execPath, ['dist/devnotes.js', '--version'], { stdio: ['ignore', 'ignore', 'inherit'] }); // it starts
console.log('cli: built dist/devnotes.js, dist/web');
