import { describe, it, expect } from 'vitest';
import { quickStart } from '../src/quickstart';
import { parseHash } from '../src/router';

describe('quickStart', () => {
  it('takes code-block lines, # comments as labels, and Label: `cmd` lines', () => {
    const text = [
      '```bash',
      '# Open the project',
      'cd ~/trail-monitor',
      'source venv/bin/activate',
      '',
      '$ python trail_monitor.py',
      '```',
      'Fresh setup: `pip install -r requirements.txt`',
      '- `make test`',
      'Some prose with `inline code` in the middle is not a command.',
    ].join('\n');
    expect(quickStart(text)).toEqual([
      { label: 'Open the project', cmd: 'cd ~/trail-monitor' },
      { label: '', cmd: 'source venv/bin/activate' },
      { label: '', cmd: 'python trail_monitor.py' },
      { label: 'Fresh setup', cmd: 'pip install -r requirements.txt' },
      { label: '', cmd: 'make test' },
    ]);
  });

  it('returns nothing for plain prose', () => {
    expect(quickStart('Just open the app.')).toEqual([]);
  });
});

describe('parseHash', () => {
  it('reads every route', () => {
    expect(parseHash('')).toEqual({ name: 'home' });
    expect(parseHash('#/p/trail-monitor')).toEqual({ name: 'project', slug: 'trail-monitor' });
    expect(parseHash('#/note/01ABC')).toEqual({ name: 'note', id: '01ABC' });
    expect(parseHash('#/new?project=booknook')).toEqual({ name: 'newNote', project: 'booknook' });
    expect(parseHash('#/new')).toEqual({ name: 'newNote' });
  });
});
