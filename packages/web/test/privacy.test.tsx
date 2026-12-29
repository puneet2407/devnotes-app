// The dashboard contacts nothing but its own server, and summaries wait for a click.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import page from '../index.html?raw';
import main from '../src/main.tsx?raw';
import styles from '../src/styles.css?raw';
import { SummariesSetting } from '../src/components/SummariesSetting';
import { renderMarkdown } from '../src/markdown';
import { mockFetch } from './fetchMock';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const dom = (md: string) => { const d = document.createElement('div'); d.innerHTML = renderMarkdown(md); return d; };

describe('nothing is loaded from outside', () => {
  it('not by the page or its styles', () => {
    for (const text of [page, main, styles]) {
      expect(text.length).toBeGreaterThan(100); // really read
      expect(text).not.toMatch(/(https?:)?\/\/[\w-]+\.\w/);
    }
  });

  it('not by images in a note, however the address is written', () => {
    for (const src of ['https://x.example/a.png', 'http://x.example/a.png', '//x.example/a.png', 'HTTPS://x.example/a.png', '<https://x.example/a b.png>', '/api/x.png']) {
      const d = dom(`before ![my *chart*](${src} "t") after`);
      expect(d.querySelector('img'), src).toBeNull();
      expect(d.querySelector('a')!.textContent).toBe('Image: my chart');
      expect(d.querySelector('a')!.rel).toContain('noreferrer');
    }
    expect(dom('![][r]\n\n[r]: https://x.example/b.png').querySelector('img')).toBeNull();
  });

  it('while links around images still work, embedded images still show, and nothing can break out of the label', () => {
    const badge = dom('[![build](https://x.example/b.svg)](https://ci.example/run)');
    expect(badge.querySelectorAll('a')).toHaveLength(1);
    expect(badge.querySelector('a')!.getAttribute('href')).toBe('https://ci.example/run');
    expect(badge.textContent).toContain('Image: build');
    expect(dom('![dot](data:image/png;base64,AAAA)').querySelector('img')!.alt).toBe('dot');
    const evil = dom('![<b onclick=x>"](https://x.example/?a="onmouseover="x)');
    expect(evil.querySelector('b')).toBeNull();
    expect([...evil.querySelectorAll('*')].flatMap((e) => e.getAttributeNames()).filter((n) => n.startsWith('on'))).toEqual([]);
  });
});

it('session summaries: off, says what is sent, and changes only on a click', async () => {
  let on = false;
  const calls = mockFetch((c) => { if (c.method === 'PUT') on = c.body.sessionSummaries; return { body: { sessionSummaries: on } }; });
  render(<SummariesSetting />);
  await screen.findByText('Off');
  expect(screen.getByText(/to Claude Haiku on your\s+Claude account/)).toBeTruthy();
  expect(calls.map((c) => c.method)).toEqual(['GET']);
  fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
  await screen.findByRole('button', { name: 'Turn off' });
  expect(calls.at(-1)).toMatchObject({ method: 'PUT', url: '/api/settings', body: { sessionSummaries: true } });
});
