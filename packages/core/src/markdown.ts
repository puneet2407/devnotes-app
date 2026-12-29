/**
 * Parsers for the human-editable markdown files. They keep every line they don't
 * understand, so a hand edit (a comment, a blank line, prose under a heading) survives
 * a round trip through Devnotes.
 */

const FENCE = /^\s*(```|~~~)/;

// ---------- Sections (project.md body) ----------

export interface Section { heading: string; text: string }

/** Splits on `## ` headings, ignoring any inside code fences. Text before the first heading has heading ''. */
export function splitSections(body: string): Section[] {
  const out: Section[] = [{ heading: '', text: '' }];
  let inFence = false;
  const lines: string[][] = [[]];
  for (const line of body.split('\n')) {
    if (FENCE.test(line)) inFence = !inFence;
    const m = !inFence && /^## (.+?)\s*$/.exec(line);
    if (m) { out.push({ heading: m[1]!, text: '' }); lines.push([]); continue; }
    lines[lines.length - 1]!.push(line);
  }
  out.forEach((s, i) => { s.text = lines[i]!.join('\n').trim(); });
  if (!out[0]!.text) out.shift();
  return out;
}

export function joinSections(sections: Section[]): string {
  return sections
    .map((s) => (s.heading ? `## ${s.heading}\n${s.text ? s.text + '\n' : ''}` : `${s.text}\n`))
    .join('\n')
    .trimEnd() + '\n';
}

// ---------- List files (links.md, todos.md, tasks.md) ----------

export interface RawItem { id: string; content: string; attrs: Record<string, string> }
export type ListLine = { kind: 'item'; item: RawItem } | { kind: 'text'; raw: string };
export interface ListSection { heading: string | null; lines: ListLine[] }
export interface ListDoc { title: string | null; sections: ListSection[]; missingIds: number }

const ITEM = /^- (.*?)\s*<!--\s*id:(\S+)((?:\s+[\w-]+:\S+)*)\s*-->\s*$/;
const BARE_ITEM = /^- (.+)$/;

export function parseList(text: string, newId: () => string): ListDoc {
  const doc: ListDoc = { title: null, sections: [{ heading: null, lines: [] }], missingIds: 0 };
  let inFence = false;
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const cur = doc.sections[doc.sections.length - 1]!;
    if (FENCE.test(line)) inFence = !inFence;
    if (!inFence) {
      const h1 = /^# (.+?)\s*$/.exec(line);
      if (h1 && doc.title === null && doc.sections.length === 1 && !cur.lines.some((l) => l.kind === 'item')) { doc.title = h1[1]!; continue; }
      const h2 = /^## (.+?)\s*$/.exec(line);
      if (h2) { doc.sections.push({ heading: h2[1]!, lines: [] }); continue; }
      const m = ITEM.exec(line);
      if (m) {
        const attrs: Record<string, string> = {};
        for (const pair of (m[3] ?? '').trim().split(/\s+/).filter(Boolean)) {
          const i = pair.indexOf(':');
          attrs[pair.slice(0, i)] = pair.slice(i + 1);
        }
        cur.lines.push({ kind: 'item', item: { id: m[2]!, content: m[1]!, attrs } });
        continue;
      }
      const b = BARE_ITEM.exec(line);
      if (b && b[1]!.trim()) {
        // A line typed by hand in an editor: adopt it with a fresh id.
        cur.lines.push({ kind: 'item', item: { id: newId(), content: b[1]!.trim(), attrs: {} } });
        doc.missingIds++;
        continue;
      }
    }
    cur.lines.push({ kind: 'text', raw: line });
  }
  // Trim trailing blank text lines in each section; serialisation re-adds spacing.
  for (const s of doc.sections) while (s.lines.length && s.lines.at(-1)!.kind === 'text' && !(s.lines.at(-1) as any).raw.trim()) s.lines.pop();
  return doc;
}

export function itemLine(item: RawItem): string {
  const attrs = Object.entries(item.attrs).map(([k, v]) => ` ${k}:${v}`).join('');
  return `- ${item.content} <!-- id:${item.id}${attrs} -->`;
}

export function serializeList(doc: ListDoc): string {
  const parts: string[] = [];
  if (doc.title) parts.push(`# ${doc.title}`);
  for (const s of doc.sections) {
    if (s.heading === null && !s.lines.length) continue;
    // Drop leading blank lines; we add one blank line between blocks.
    const lines = [...s.lines];
    while (lines.length && lines[0]!.kind === 'text' && !(lines[0] as any).raw.trim()) lines.shift();
    const body = lines.map((l) => (l.kind === 'item' ? itemLine(l.item) : l.raw)).join('\n');
    parts.push(s.heading === null ? body : body ? `## ${s.heading}\n${body}` : `## ${s.heading}`);
  }
  return parts.filter((p) => p !== '').join('\n\n') + '\n';
}

export function* listItems(doc: ListDoc): Generator<{ section: ListSection; item: RawItem; index: number }> {
  for (const section of doc.sections)
    for (let i = 0; i < section.lines.length; i++) {
      const l = section.lines[i]!;
      if (l.kind === 'item') yield { section, item: l.item, index: i };
    }
}

export function findItem(doc: ListDoc, id: string) {
  for (const hit of listItems(doc)) if (hit.item.id === id) return hit;
  return null;
}

export function sectionByHeading(doc: ListDoc, heading: string, create = true): ListSection | null {
  const want = heading.trim().toLowerCase();
  let s = doc.sections.find((x) => x.heading?.toLowerCase() === want) ?? null;
  if (!s && create) { s = { heading: heading.trim(), lines: [] }; doc.sections.push(s); }
  return s;
}

// ---------- Item content formats ----------

export interface LinkFields { title: string; url: string; why?: string }
export function parseLinkContent(c: string): LinkFields {
  const m = /^\[(.*?)\]\((\S+?)\)(?:\s+—\s+(.*))?$/.exec(c);
  if (m) return { title: m[1]!, url: m[2]!, ...(m[3] ? { why: m[3] } : {}) };
  const url = /(https?:\/\/\S+)/.exec(c)?.[1] ?? '';
  return { title: c.replace(url, '').trim() || url, url };
}
export const linkContent = (l: LinkFields) => `[${l.title.replace(/[\[\]]/g, '')}](${l.url})${l.why ? ` — ${l.why}` : ''}`;

export function parseTodoContent(c: string): { text: string; done: boolean } {
  const m = /^\[( |x|X)\]\s*(.*)$/.exec(c);
  return m ? { text: m[2]!, done: m[1] !== ' ' } : { text: c, done: false };
}
export const todoContent = (t: { text: string; done: boolean }) => `[${t.done ? 'x' : ' '}] ${t.text}`;

// ---------- Journal (journal/YYYY-MM-DD.md) ----------

export interface RawEntry { id: string; time: string; project: string; source: string; text: string }
export interface JournalDoc { title: string | null; preamble: string; entries: RawEntry[]; missingIds: number }

const ENTRY = /^## (\d{1,2}:\d{2})\s*·\s*(.+?)\s*·\s*(.+?)(?:\s*<!--\s*id:(\S+)\s*-->)?\s*$/;

export function parseJournal(text: string, newId: () => string): JournalDoc {
  const doc: JournalDoc = { title: null, preamble: '', entries: [], missingIds: 0 };
  const pre: string[] = [];
  let cur: { e: RawEntry; lines: string[] } | null = null;
  const flush = () => { if (cur) { cur.e.text = cur.lines.join('\n').trim(); doc.entries.push(cur.e); } };
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const h1 = /^# (.+?)\s*$/.exec(line);
    if (h1 && doc.title === null && !cur) { doc.title = h1[1]!; continue; }
    const m = ENTRY.exec(line);
    if (m) {
      flush();
      let id = m[4];
      if (!id) { id = newId(); doc.missingIds++; }
      cur = { e: { id, time: m[1]!, project: m[2]!, source: m[3]!, text: '' }, lines: [] };
      continue;
    }
    if (cur) cur.lines.push(line); else pre.push(line);
  }
  flush();
  doc.preamble = pre.join('\n').trim();
  return doc;
}

export const entryBlock = (e: RawEntry) => `## ${e.time} · ${e.project} · ${e.source} <!-- id:${e.id} -->\n${e.text.trim()}`;

export function serializeJournal(doc: JournalDoc): string {
  const parts = [doc.title ? `# ${doc.title}` : '', doc.preamble, ...doc.entries.map(entryBlock)].filter(Boolean);
  return parts.join('\n\n') + '\n';
}
