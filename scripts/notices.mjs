// The licences of the packages that end up in a bundle, as one text file to ship with it.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/** @param {string[]} files what the bundler read. Our own packages are left out. */
export function notices(files) {
  const found = new Map();
  for (const file of files) {
    if (!file.includes('node_modules/')) continue;
    let dir = path.dirname(path.resolve(file));
    // Up to the package itself: some have nameless package.json files in subfolders.
    while (!isPackage(dir)) {
      if (path.basename(dir) === 'node_modules' || dir === path.dirname(dir)) throw new Error(`notices: no package for ${file}`);
      dir = path.dirname(dir);
    }
    const { name, version, license } = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const texts = readdirSync(dir).filter((f) => /^(licen[cs]e|notice|copying)([.-]|$)/i.test(f)).sort();
    if (!license && !texts.length) throw new Error(`notices: ${name} does not say what its licence is`);
    found.set(`${name} ${version}`, [`${name} ${version}`, `License: ${license ?? 'see below'}`, '', ...texts.map((f) => readFileSync(path.join(dir, f), 'utf8').trim())].join('\n').trim());
  }
  const line = `\n\n${'-'.repeat(80)}\n\n`;
  return `Devnotes includes the packages below, under their own licences.${line}${[...found.keys()].sort().map((k) => found.get(k)).join(line)}\n`;
}

function isPackage(dir) {
  const file = path.join(dir, 'package.json');
  if (!existsSync(file)) return false;
  const { name, version } = JSON.parse(readFileSync(file, 'utf8'));
  return !!name && !!version;
}
