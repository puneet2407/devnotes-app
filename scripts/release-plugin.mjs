// Puts the built Claude Code plugin on the local `release` branch, which people install from. Claude Code
// copies a plugin as it is in git and never builds it, and `main` has no built files. Your checkout is not
// touched, and nothing is pushed: the command for that is printed at the end.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const branch = 'release';
// Not the Keychain helper: credentials are off by default, and it isn't signed for other people's Macs yet.
const FILES = [
  '.claude-plugin/marketplace.json', 'plugin/.claude-plugin/plugin.json', 'plugin/.mcp.json', 'plugin/hooks', 'plugin/commands',
  'plugin/launch.mjs', 'plugin/node-check.mjs', 'plugin/dist/hook.js', 'plugin/dist/mcp.js',
  'plugin/dist/THIRD_PARTY_NOTICES.txt', 'LICENSE',
];

const tmp = mkdtempSync(path.join(tmpdir(), 'devnotes-release-'));
const tree = path.join(tmp, 'tree');
const git = (args, env = {}) => execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'] }).trim();

try {
  if (git(['status', '--porcelain'])) throw new Error('There are uncommitted changes; commit them first, so the release matches a commit.');
  const from = git(['rev-parse', 'HEAD']);
  if (!process.argv.includes('--no-build')) execFileSync('pnpm', ['build'], { cwd: root, stdio: 'inherit' });

  mkdirSync(tree);
  for (const f of FILES) cpSync(path.join(root, f), path.join(tree, f), { recursive: true }); // a missing file throws
  cpSync(path.join(root, 'LICENSE'), path.join(tree, 'plugin/LICENSE')); // Claude Code installs only plugin/
  writeFileSync(path.join(tree, 'plugin/package.json'), `${JSON.stringify({ name: '@devnotes/plugin', private: true, type: 'module' }, null, 2)}\n`);
  writeFileSync(path.join(tree, 'README.md'), `# Devnotes plugin, ready to install

Made by \`scripts/release-plugin.mjs\` (each commit says what it was built from); don't edit this branch by hand.
How to install and use it: see the README on the main branch.
`);

  const { version } = JSON.parse(readFileSync(path.join(root, 'plugin/.claude-plugin/plugin.json'), 'utf8'));
  const env = { GIT_INDEX_FILE: path.join(tmp, 'index') }; // our own index, so yours stays as it is
  git(['--work-tree', tree, 'add', '--all', '--force', '.'], env);
  const id = git(['write-tree'], env);
  let parent = '';
  try { parent = execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: root, encoding: 'utf8' }).trim(); } catch { /* first release */ }
  if (parent && git(['rev-parse', `${parent}^{tree}`]) === id) {
    console.log(`\n${branch} is already up to date.`);
  } else {
    const last = parent && JSON.parse(git(['show', `${parent}:plugin/.claude-plugin/plugin.json`])).version;
    if (last === version) throw new Error(`The plugin changed but is still version ${version}, so Claude Code would not update anyone. Raise it (pnpm set-version <x.y.z>) and commit.`);
    const commit = git(['commit-tree', id, ...(parent ? ['-p', parent] : []), '-m', `Devnotes plugin ${version}, built from ${from.slice(0, 7)}`]);
    git(['update-ref', `refs/heads/${branch}`, commit, ...(parent ? [parent] : [])]);
    console.log(`\n${branch} is now ${commit.slice(0, 7)} (plugin ${version}, built from ${from.slice(0, 7)}).`);
  }
  console.log(`Nothing was pushed. To publish it: git push origin ${branch}`);
} catch (e) {
  console.error(`release-plugin: ${e.message}`);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
