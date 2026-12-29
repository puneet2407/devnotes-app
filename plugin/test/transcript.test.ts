import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { digestTranscript } from '../src/transcript.js';
import { t, writeTranscript } from './helpers.js';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'devnotes-transcript-')); });
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('digestTranscript', () => {
  it('keeps prompts and replies, lists edited files, and leaves out tool output, thinking, sidechains and noise', async () => {
    const file = await writeTranscript(dir, [
      t.meta('session-owner'),
      t.user('<system-reminder>harness stuff</system-reminder>Add retry handling to the webhook'),
      t.claude(t.thinking('private reasoning'), t.text('I will add retries.'), t.edit('/code/app/src/webhook.ts'), t.bash('npm test')),
      t.toolResult('SECRET_TOOL_OUTPUT 1234'),
      t.user('subagent prompt', { isSidechain: true }),
      t.userBlocks([{ type: 'text', text: '<command-name>/note</command-name><command-args>remember backoff</command-args>' }]),
      t.claude(t.text('Saved.'), t.edit('/elsewhere/notes.md')),
      'not json' as unknown as object,
    ]);
    const d = await digestTranscript(file, { cwd: '/code/app' });
    expect(d.prompts).toBe(2);
    expect(d.text).toBe([
      'User: Add retry handling to the webhook',
      'Claude: I will add retries.',
      'User: /note remember backoff',
      'Claude: Saved.',
    ].join('\n'));
    expect(d.files).toEqual(['src/webhook.ts', '/elsewhere/notes.md']);
    expect(d.text).not.toMatch(/SECRET_TOOL_OUTPUT|private reasoning|subagent|harness/);
    expect(d.lines).toBe(8);
  });

  it('starts from a line offset, for resumed sessions', async () => {
    const file = await writeTranscript(dir, [t.user('first'), t.claude(t.text('one')), t.user('second'), t.claude(t.text('two'))]);
    const d = await digestTranscript(file, { fromLine: 2 });
    expect(d.text).toBe('User: second\nClaude: two');
    expect(d.prompts).toBe(1);
  });

  it('keeps the opening prompt and the latest turns when too long', async () => {
    const lines: object[] = [t.user('GOAL: build the dashboard')];
    for (let i = 0; i < 50; i++) lines.push(t.claude(t.text(`step ${i} ${'x'.repeat(100)}`)));
    const d = await digestTranscript(await writeTranscript(dir, lines), { max: 1000 });
    expect(d.text.length).toBeLessThanOrEqual(1000);
    expect(d.text.startsWith('User: GOAL: build the dashboard\n[…]\n')).toBe(true);
    expect(d.text).toContain('step 49');
    expect(d.text).not.toContain('step 0 ');
  });
});
