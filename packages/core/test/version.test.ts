import { expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION } from '../src/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

it('is the same everywhere it is written down (pnpm set-version)', () => {
  const files = ['package.json', ...readdirSync(path.join(root, 'packages')).map((p) => `packages/${p}/package.json`), 'plugin/package.json', 'plugin/.claude-plugin/plugin.json'];
  const versions = Object.fromEntries(files.map((f) => [f, JSON.parse(readFileSync(path.join(root, f), 'utf8')).version]));
  expect(versions).toEqual(Object.fromEntries(files.map((f) => [f, VERSION])));
});
