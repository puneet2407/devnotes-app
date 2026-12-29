import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Devnotes } from '@devnotes/core';
import { sessionEnd, sessionStart, summariesCommand } from '../src/hook.js';
import { tempNotebook } from './helpers.js';

let dn: Devnotes;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ dn, cleanup } = await tempNotebook());
  await dn.createProject({ name: 'Trails', path: '/code/trails' });
});
afterEach(async () => { vi.unstubAllEnvs(); await cleanup(); });

const end = { session_id: 's1', transcript_path: '/tmp/t.jsonl', cwd: '/code/trails' };

describe('hooks', () => {
  it('SessionStart prints additionalContext inside a project and nothing elsewhere', async () => {
    const out = JSON.parse((await sessionStart(dn, { cwd: '/code/trails', source: 'startup' }))!);
    expect(out.hookSpecificOutput.hookEventName).toBe('SessionStart');
    expect(out.hookSpecificOutput.additionalContext).toContain('# Devnotes: Trails');
    expect(await sessionStart(dn, { cwd: '/elsewhere' })).toBeNull();
    expect(await sessionStart(dn, {})).toBeNull();
  });

  it('SessionEnd starts the worker only for project folders, and can be turned off', async () => {
    const start = vi.fn();
    await summariesCommand(dn, 'on');
    expect(await sessionEnd(dn, end, start)).toBe(true);
    expect(start).toHaveBeenCalledWith(end);
    expect(await sessionEnd(dn, { ...end, cwd: '/elsewhere' }, start)).toBe(false);
    expect(await sessionEnd(dn, { cwd: '/code/trails' }, start)).toBe(false);
    vi.stubEnv('DEVNOTES_SUMMARY', 'off');
    expect(await sessionEnd(dn, end, start)).toBe(false);
    vi.unstubAllEnvs();
    await summariesCommand(dn, 'off');
    expect(await sessionEnd(dn, end, start)).toBe(false);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('never summarizes until the user says yes: not by default, not after the offer, not from a damaged setting', async () => {
    const start = vi.fn();
    expect(await sessionEnd(dn, end, start)).toBe(false);
    const first = JSON.parse((await sessionStart(dn, { cwd: '/code/trails' }))!);
    expect(first.systemMessage).toMatch(/This is off\..*Claude Haiku on your Claude account.*\/devnotes:summaries on/);
    expect(first.hookSpecificOutput.additionalContext).not.toMatch(/summar/i); // the offer is for the user, not Claude
    expect(JSON.parse((await sessionStart(dn, { cwd: '/code/trails' }))!).systemMessage).toBeUndefined(); // once
    expect(await sessionEnd(dn, end, start)).toBe(false);
    await dn.updateSettings({ sessionSummaries: 'true' } as any);
    expect(await sessionEnd(dn, end, start)).toBe(false);
    await writeFile(path.join(dn.root, '.devnotes/settings.json'), '{ "sessionSummaries": tr');
    expect(await sessionEnd(dn, end, start)).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });

  it('in a folder from a newer Devnotes: still shows the card, says why nothing is saved, and sends no summary', async () => {
    await summariesCommand(dn, 'on');
    await writeFile(path.join(dn.root, 'devnotes.json'), '{"format": 2}');
    const out = JSON.parse((await sessionStart(dn, { cwd: '/code/trails' }))!);
    expect(out.systemMessage).toMatch(/newer Devnotes.*Update Devnotes/);
    expect(out.hookSpecificOutput.additionalContext).toContain('Trails');
    const start = vi.fn();
    expect(await sessionEnd(dn, end, start)).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });

  it('/devnotes:summaries shows and changes the setting, and ignores anything but on and off', async () => {
    expect(await summariesCommand(dn)).toMatch(/are off/);
    expect(await summariesCommand(dn, 'ON')).toMatch(/are on.*Claude Haiku/);
    expect(await summariesCommand(dn, 'maybe')).toMatch(/Nothing changed/);
    expect((await dn.getSettings()).sessionSummaries).toBe(true);
    expect(JSON.parse((await sessionStart(dn, { cwd: '/code/trails' }))!).systemMessage).toBeUndefined(); // already decided
    expect(await summariesCommand(dn, 'off')).toMatch(/are off/);
  });

  it('does nothing at all inside the summarizing claude -p (no loops)', async () => {
    vi.stubEnv('DEVNOTES_HOOK_CHILD', '1');
    const start = vi.fn();
    expect(await sessionStart(dn, { cwd: '/code/trails' })).toBeNull();
    expect(await sessionEnd(dn, end, start)).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });
});
