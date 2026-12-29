// Compiles helper/main.swift to bin/devnotes-keychain (macOS only).
// Skips the compile when the binary is newer than the source: a rebuilt binary has a new code
// signature, and the Keychain then asks once more before trusting it with existing items.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, statSync } from 'node:fs';

const src = 'helper/main.swift';
const out = 'bin/devnotes-keychain';
if (process.platform !== 'darwin') {
  console.warn('keychain: not macOS, skipping the Swift helper');
  process.exit(0);
}
if (existsSync(out) && statSync(out).mtimeMs >= statSync(src).mtimeMs && !process.argv.includes('--force')) process.exit(0);
// The helper is only for credentials, which are off by default: building Devnotes must not need Apple's tools.
try { execFileSync('xcode-select', ['-p'], { stdio: 'ignore' }); } catch {
  console.warn('keychain: no Xcode command line tools, so no Keychain helper (only credentials need it; they are off by default)');
  process.exit(0);
}
mkdirSync('bin', { recursive: true });
const tmp = `${out}.${process.pid}`; // pnpm can build this package twice at once: neither may see the other's half-made file
execFileSync('swiftc', ['-O', '-o', tmp, src], { stdio: 'inherit' });
execFileSync('codesign', ['--force', '--sign', '-', '--identifier', 'dev.devnotes.keychain', tmp], { stdio: 'inherit' });
renameSync(tmp, out);
console.log(`keychain: built ${out}`);
