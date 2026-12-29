// `pnpm set-version 0.5.0`: one version for everything that has one. packages/core/test/version.test.ts
// fails if they ever differ.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
  console.error('Usage: pnpm set-version <x.y.z>');
  process.exit(1);
}
const packages = readdirSync(path.join(root, 'packages')).map((p) => `packages/${p}/package.json`);
for (const f of ['package.json', ...packages, 'plugin/package.json', 'plugin/.claude-plugin/plugin.json', 'packages/core/src/version.ts']) {
  const file = path.join(root, f);
  const text = readFileSync(file, 'utf8');
  const next = text.replace(/("version": "|VERSION = ')\d+\.\d+\.\d+/, `$1${version}`);
  if (!next.includes(version)) throw new Error(`No version found in ${f}`);
  writeFileSync(file, next);
}
console.log(`Everything is now ${version}.`);
