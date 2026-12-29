import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const json = (rel: string) => JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
/** "${CLAUDE_PLUGIN_ROOT}/launch.mjs" → files the plugin must have, built or not. */
const pluginPaths = (s: string) => [...s.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([\w./-]+)/g)].map((m) => m[1]!);

describe('plugin manifests', () => {
  it('has a valid plugin.json', () => {
    const p = json('.claude-plugin/plugin.json');
    expect(p.name).toBe('devnotes');
    expect(p.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(p.description).toBeTruthy();
  });

  it('wires SessionStart and SessionEnd to the launcher, with short timeouts', () => {
    const h = json('hooks/hooks.json').hooks;
    expect(Object.keys(h).sort()).toEqual(['SessionEnd', 'SessionStart']);
    for (const [event, mode] of [['SessionStart', 'session-start'], ['SessionEnd', 'session-end']] as const) {
      const cmd = h[event][0].hooks[0];
      expect(cmd.type).toBe('command');
      expect(cmd.command).toMatch(new RegExp(`^node ".*launch\\.mjs" hook ${mode}$`));
      expect(cmd.timeout).toBeLessThanOrEqual(10);
      expect(pluginPaths(cmd.command)).toEqual(['launch.mjs']);
    }
  });

  it('runs the MCP server through the launcher', () => {
    const s = json('.mcp.json').mcpServers.devnotes;
    expect(s.command).toBe('node');
    expect(pluginPaths(s.args.join(' '))).toEqual(['launch.mjs']);
    expect(s.args.at(-1)).toBe('mcp');
  });

  it('has the seven commands, each with a description, and none can hard-delete', () => {
    const files = readdirSync(path.join(root, 'commands')).sort();
    expect(files).toEqual(['devnotes.md', 'journal.md', 'link.md', 'note.md', 'recall.md', 'summaries.md', 'todo.md']);
    for (const f of files) {
      const text = readFileSync(path.join(root, 'commands', f), 'utf8');
      expect(text, f).toMatch(/^---\ndescription: .+\n[\s\S]*?---\n/);
      expect(text, f).not.toMatch(/purge|rm -rf/i);
    }
  });

  it('leaves turning summaries on to the user: Claude cannot run that command itself', () => {
    const text = readFileSync(path.join(root, 'commands/summaries.md'), 'utf8');
    expect(text).toMatch(/^disable-model-invocation: true$/m);
    expect(text).toContain('summaries "$ARGUMENTS"`'); // "$1" is not filled in, and Claude Code then refuses to run the line
  });

  it('is listed in the repo marketplace', () => {
    const m = JSON.parse(readFileSync(path.join(root, '../.claude-plugin/marketplace.json'), 'utf8'));
    expect(m.plugins).toEqual([expect.objectContaining({ name: 'devnotes', source: './plugin' })]);
  });

  it('build output exists after `pnpm build` (skipped before a build)', () => {
    if (!existsSync(path.join(root, 'dist'))) return;
    expect(existsSync(path.join(root, 'dist/hook.js'))).toBe(true);
    expect(existsSync(path.join(root, 'dist/mcp.js'))).toBe(true);
  });
});
