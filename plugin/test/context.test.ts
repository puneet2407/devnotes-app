import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Devnotes } from '@devnotes/core';
import { contextForCwd, renderContext } from '../src/context.js';
import { tempNotebook } from './helpers.js';

let dn: Devnotes;
let cleanup: () => Promise<void>;
beforeEach(async () => { ({ dn, cleanup } = await tempNotebook()); });
afterEach(() => cleanup());

describe('session context', () => {
  it('is null outside a project and the card inside one (deepest folder match)', async () => {
    await dn.createProject({ name: 'Trails', path: '/code/trails', what: 'Polls listings.' });
    await dn.updateProjectSection('trails', 'Where you left off', 'Next: launchd.');
    await dn.addTodo('trails', 'Write README');
    const done = await dn.addTodo('trails', 'Old thing');
    await dn.setTodoDone(done.id);
    await dn.addTask('trails', { title: 'Dedupe alerts', column: 'In progress' });
    await dn.addTask('trails', { title: 'Someday', column: 'Backlog' });
    await dn.addJournalEntry({ project: 'trails', source: 'session', text: 'Polling works.' });

    expect(await contextForCwd(dn, '/elsewhere')).toBeNull();
    const ctx = (await contextForCwd(dn, '/code/trails/src'))!;
    expect(ctx).toMatch(/^# Devnotes: Trails\nThis folder is the Devnotes project "trails"/);
    expect(ctx).toContain('## Where you left off\nNext: launchd.');
    expect(ctx).toContain('## Open todos\n- Write README');
    expect(ctx).not.toContain('Old thing');
    expect(ctx).toContain('- [In progress] Dedupe alerts');
    expect(ctx).not.toContain('Someday');
    expect(ctx).toContain('2026-12-16 21:40 (session): Polling works.');
    expect(ctx.indexOf('Where you left off')).toBeLessThan(ctx.indexOf('What it is'));
  });

  it('stays under the limit, dropping the lowest-priority sections first', async () => {
    const p = await dn.createProject({ name: 'Big', what: 'w'.repeat(400) });
    await dn.updateProjectSection('big', 'Where you left off', 'L'.repeat(5000));
    await dn.updateProjectSection('big', 'Decisions and gotchas', 'D'.repeat(900));
    const card = await dn.getProject(p.slug);
    const ctx = renderContext(card, { todos: [], tasks: [], journal: [] }, 2000);
    expect(ctx.length).toBeLessThanOrEqual(2000);
    expect(ctx).toContain('## Where you left off\n' + 'L'.repeat(1199) + '…');
    expect(ctx).toContain('## What it is');
    expect(ctx).not.toContain('## Decisions and gotchas');
  });
});
