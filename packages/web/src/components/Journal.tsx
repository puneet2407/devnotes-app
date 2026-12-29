import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { addDays, addMonths, dayTitle, monthGrid, monthTitle, shortDay, today, weekDays, weekStart, weekTitle } from '../dates';
import { readDraft, useDraft } from '../drafts';
import { useFileEvents } from '../events';
import { projectColor } from '../format';
import { renderMarkdown } from '../markdown';
import { go, href } from '../router';
import { useToast } from '../toast';
import type { JournalEntry, ProjectSummary } from '../types';
import { Icon } from './Icon';
import { ProjectChips } from './ProjectChips';
import { SummariesSetting } from './SummariesSetting';

const SOURCE: Record<string, { label: string; cls: string }> = {
  session: { label: 'Session summary', cls: 'badge-session' },
  you: { label: 'You', cls: 'badge-you' },
};

export function Journal({ projects, date, project }: { projects: ProjectSummary[]; date?: string | undefined; project?: string | undefined }) {
  const day = date ?? today();
  const [month, setMonth] = useState(day);
  const [entries, setEntries] = useState<JournalEntry[] | null>(null);
  const [error, setError] = useState('');
  const toast = useToast();
  const names = new Map(projects.map((p) => [p.slug, p.name]));
  const week = weekDays(day);
  const grid = monthGrid(month);

  useEffect(() => setMonth(day), [day]);

  // One read covers the week shown and the calendar month, so the dots and the timeline agree.
  const from = [week[0]!, grid[0]![0]!].sort()[0]!;
  const to = [week[6]!, grid.at(-1)![6]!].sort()[1]!;
  const load = useCallback(async () => {
    try { setEntries(await api.journal({ from, to, ...(project ? { project } : {}) })); setError(''); } catch (e) { setError((e as Error).message); }
  }, [from, to, project]);
  useEffect(() => { void load(); }, [load]);
  useFileEvents((e) => { if (e.rel.startsWith('journal/')) void load(); });

  const open = (o: { date?: string; project?: string | undefined }) => go(href.journal({ date: o.date ?? date, project: 'project' in o ? o.project : project }));
  const remove = async (e: JournalEntry) => {
    try {
      const rec = await api.trash(e.id);
      void load();
      toast({ text: 'Entry moved to the trash', action: { label: 'Undo', run: () => void api.restore(rec.trashId).then(load) } });
    } catch (err) { toast({ text: (err as Error).message }); }
  };

  const withEntries = new Set((entries ?? []).map((e) => e.date));
  const days = [...week].reverse().map((d) => ({ d, list: (entries ?? []).filter((e) => e.date === d) })).filter((x) => x.list.length);
  const isThisWeek = weekStart(day) === weekStart(today());

  return (
    <div className="page journal-page">
      <header className="page-head">
        <div>
          <h1>Journal</h1>
          <p className="muted">{project ? names.get(project) ?? project : 'All projects'} · {isThisWeek ? 'this week' : `week of ${weekTitle(day)}`}</p>
        </div>
        <div className="week-nav">
          <button type="button" className="icon-btn" aria-label="Previous week" onClick={() => open({ date: addDays(day, -7) })}>‹</button>
          <span className="strong">{weekTitle(day)}</span>
          <button type="button" className="icon-btn" aria-label="Next week" onClick={() => open({ date: addDays(day, 7) })}>›</button>
          {!isThisWeek && <button type="button" className="btn" onClick={() => go(href.journal({ project }))}>This week</button>}
        </div>
      </header>
      <ProjectChips projects={projects} current={project} link={(p) => href.journal({ date, project: p })} />

      <div className="journal-layout">
        <div className="journal-main">
          <TodayBox projects={projects} project={project} onSaved={() => void load()} />
          {error && <p className="error">{error}</p>}
          {entries && days.length === 0 && <p className="muted">No entries this week.</p>}
          {days.map(({ d, list }) => (
            <section key={d} className="day" aria-label={dayTitle(d)}>
              <h2 className="day-title">{dayTitle(d)}</h2>
              {list.map((e) => {
                const src = SOURCE[e.source] ?? { label: e.source, cls: 'badge-you' };
                return (
                  <article key={e.id} className="entry">
                    <div className="entry-head">
                      {e.project === 'general' ? <span className="muted">General</span> : (
                        <a href={href.project(e.project)} className="task-project">
                          <span className="project-dot" style={{ background: projectColor(e.project) }} />{names.get(e.project) ?? e.project}
                        </a>
                      )}
                      <span className={`badge ${src.cls}`}>{src.label}</span>
                      <span className="entry-time muted">{e.time}</span>
                      <button type="button" className="icon-btn" aria-label={`Delete entry from ${e.time}`} onClick={() => void remove(e)}><Icon name="trash" /></button>
                    </div>
                    <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(e.text) }} />
                  </article>
                );
              })}
            </section>
          ))}
        </div>

        <aside className="journal-aside">
          <section className="card calendar" aria-label="Calendar">
            <div className="card-head">
              <button type="button" className="icon-btn" aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))}>‹</button>
              <h2>{monthTitle(month)}</h2>
              <button type="button" className="icon-btn" aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))}>›</button>
            </div>
            <div className="cal-grid" role="grid">
              {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((w, i) => <span key={i} className="cal-wd" aria-hidden="true">{w}</span>)}
              {grid.flat().map((d) => {
                const cls = ['cal-day', d.slice(0, 7) !== month.slice(0, 7) && 'out', d === today() && 'today',
                  weekStart(d) === weekStart(day) && 'in-week', withEntries.has(d) && 'has'].filter(Boolean).join(' ');
                return (
                  <button key={d} type="button" className={cls} onClick={() => open({ date: d })}
                    aria-label={`${shortDay(d)}${withEntries.has(d) ? ', has entries' : ''}`}>
                    {Number(d.slice(8))}
                  </button>
                );
              })}
            </div>
            <p className="muted small">Dots mark days with entries</p>
          </section>
          <section className="card">
            <h2>Where entries come from</h2>
            <ul className="sources small">
              <li><span className="badge badge-session">Session summary</span> written by the Claude Code plugin when a session ends, if you turned summaries on</li>
              <li><span className="badge badge-you">You</span> the box on this page, <code>/devnotes:journal</code>, or any editor: <code>journal/YYYY-MM-DD.md</code></li>
            </ul>
          </section>
          <SummariesSetting />
        </aside>
      </div>
    </div>
  );
}

function TodayBox({ projects, project, onSaved }: { projects: ProjectSummary[]; project?: string | undefined; onSaved: () => void }) {
  const [kept] = useState(() => readDraft<{ text: string; slug: string }>('journal'));
  const [text, setText] = useState(kept?.text ?? '');
  const [slug, setSlug] = useState(kept?.slug ?? project ?? '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const shown = useRef(project);
  useEffect(() => { if (shown.current !== project) { shown.current = project; setSlug(project ?? ''); } }, [project]);
  useDraft('journal', text.trim() ? { text, slug } : null, 'Your journal entry', href.journal({ project }));
  const hasTodos = /^\s*[-*] \[ \]\s+\S/m.test(text);

  const save = async () => {
    setSaving(true);
    try {
      const r = await api.addEntry(text, slug || undefined);
      setText((t) => (t.startsWith(text) ? t.slice(text.length).trimStart() : t)); // keep anything typed while it was saving
      setError('');
      const n = r.todos.length;
      toast({ text: `Saved${n ? ` · ${n} todo${n > 1 ? 's' : ''} added to ${projects.find((p) => p.slug === slug)?.name ?? slug}` : ''}` });
      onSaved();
    } catch (e) { setError((e as Error).message); } finally { setSaving(false); }
  };

  return (
    <form className="card today" aria-label="Today's entry" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="card-head"><h2>Today · {shortDay(today())}</h2></div>
      <textarea aria-label="Entry" rows={4} value={text} onChange={(e) => setText(e.target.value)}
        placeholder="What did you do, decide or get stuck on?" />
      <div className="today-row">
        <label>Project
          <select value={slug} onChange={(e) => setSlug(e.target.value)}>
            <option value="">None</option>
            {projects.filter((p) => p.status !== 'done' || p.slug === slug).map((p) => <option key={p.slug} value={p.slug}>{p.name}</option>)}
          </select>
        </label>
        <span className={`small ${hasTodos && !slug ? 'warn-text' : 'muted'}`}>
          {hasTodos && !slug ? 'Pick a project for the todos' : 'Lines starting with “- [ ]” become todos'}
        </span>
        <button type="submit" className="btn btn-primary" disabled={saving || !text.trim() || (hasTodos && !slug)}>Save entry</button>
      </div>
      {error && <p className="error">{error}</p>}
    </form>
  );
}
