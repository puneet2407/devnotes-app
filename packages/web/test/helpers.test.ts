import { describe, it, expect } from 'vitest';
import { dropPosition, moveLocally } from '../src/board';
import { addMonths, dayTitle, monthGrid, weekDays, weekStart, weekTitle, daysAgo } from '../src/dates';
import { parseHash, href } from '../src/router';
import type { Task } from '../src/types';

const t = (id: string, project: string, column = 'Backlog'): Task => ({ id, project, title: id, column });

describe('board drops', () => {
  const col = [t('a1', 'a'), t('a2', 'a'), t('b1', 'b'), t('a3', 'a')];
  it('counts only the dragged card\'s own project before the drop target, skipping the card itself', () => {
    expect(dropPosition(col, t('x', 'a'), 'a1')).toBe(0);
    expect(dropPosition(col, t('x', 'a'), 'b1')).toBe(2);
    expect(dropPosition(col, t('x', 'a'), 'a3')).toBe(2);
    expect(dropPosition(col, col[0]!, 'a3')).toBe(1); // moving a1 down within the column
    expect(dropPosition(col, t('x', 'a'), null)).toBeUndefined();
  });
  it('moves a card locally before a target or to the end of a column', () => {
    const all = [...col, t('d1', 'a', 'Done')];
    expect(moveLocally(all, all[0]!, 'Backlog', 'a3').map((x) => x.id)).toEqual(['a2', 'b1', 'a1', 'a3', 'd1']);
    expect(moveLocally(all, all[1]!, 'Done', null).map((x) => `${x.id}:${x.column}`)).toEqual(['a1:Backlog', 'b1:Backlog', 'a3:Backlog', 'd1:Done', 'a2:Done']);
    expect(moveLocally(all, all[1]!, 'Review', null).at(-1)).toMatchObject({ id: 'a2', column: 'Review' });
  });
});

describe('dates', () => {
  it('starts weeks on Monday and titles them', () => {
    expect(weekStart('2026-12-17')).toBe('2026-12-14');
    expect(weekStart('2026-12-14')).toBe('2026-12-14');
    expect(weekStart('2026-12-20')).toBe('2026-12-14');
    expect(weekDays('2026-12-17')).toHaveLength(7);
    expect(weekTitle('2026-12-17')).toBe('Dec 14 – 20');
    expect(weekTitle('2026-12-30')).toBe('Dec 28 – Jan 3');
    expect(dayTitle('2026-12-16')).toBe('Wednesday · Dec 16');
  });
  it('lays out a month as whole Monday-first weeks', () => {
    const g = monthGrid('2026-12-17');
    expect(g[0]![0]).toBe('2026-11-30');
    expect(g.at(-1)!.at(-1)).toBe('2027-01-03');
    expect(g.every((w) => w.length === 7)).toBe(true);
    expect(addMonths('2026-12-31', 2)).toBe('2027-02-01');
  });
  it('counts whole days ago', () => {
    expect(daysAgo('2026-12-16T21:40:00Z', Date.parse('2026-12-17T21:39:00Z'))).toBe(0);
    expect(daysAgo('2026-11-01T00:00:00Z', Date.parse('2026-12-17T00:00:00Z'))).toBe(46);
  });
});

describe('routes', () => {
  it('parses and builds the board, journal and trash routes', () => {
    expect(parseHash(href.board())).toEqual({ name: 'board' });
    expect(parseHash(href.board('trails'))).toEqual({ name: 'board', project: 'trails' });
    expect(parseHash(href.journal({ date: '2026-12-16', project: 'trails' }))).toEqual({ name: 'journal', date: '2026-12-16', project: 'trails' });
    expect(parseHash('#/journal?date=nope')).toEqual({ name: 'journal' });
    expect(parseHash(href.trash())).toEqual({ name: 'trash' });
    expect(parseHash(href.newNote('a b'))).toEqual({ name: 'newNote', project: 'a b' });
  });
});
