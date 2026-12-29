import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, ConflictError } from '../api';
import { TYPE_LABEL, expiryNote, logSentence, rotationDue } from '../credentials';
import { useFileEvents } from '../events';
import { projectColor, shortDate } from '../format';
import { go, href } from '../router';
import { useToast } from '../toast';
import type { Credential, CredentialLogEntry, CredentialType, ProjectSummary } from '../types';
import { Icon } from './Icon';

const HIDE_AFTER = 30_000;

/** Touch ID was refused or cancelled: say so plainly. */
const why = (e: unknown) => (e instanceof ApiError && e.status === 403 ? 'Not approved.' : (e as Error).message);

export function Credentials({ projects, id, project }: { projects: ProjectSummary[]; id?: string | undefined; project?: string | undefined }) {
  const [list, setList] = useState<Credential[] | null>(null);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const names = new Map(projects.map((p) => [p.slug, p.name]));

  const load = useCallback(async () => {
    try { setList(await api.credentials()); setError(''); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useFileEvents((e) => { if (e.rel === '.vault.json') void load(); });

  const shown = (list ?? []).filter((c) => !project || c.project === project);
  const selected = list?.find((c) => c.id === id) ?? null;
  const projectCount = new Set(shown.map((c) => c.project)).size;

  return (
    <div className="page creds-page">
      <header className="page-head">
        <div>
          <h1>Credentials</h1>
          <p className="muted">Values live in your macOS Keychain. Only names and env variable names are kept in your notes folder.</p>
        </div>
        <button type="button" className="btn btn-primary" disabled={!projects.length} onClick={() => setCreating(true)}>New credential</button>
      </header>

      <section className="section-dark how" aria-labelledby="how-h">
        <h2 id="how-h">How Claude uses a credential without seeing it</h2>
        <ol className="steps">
          <li><span className="step-n">1</span><span>Claude asks to run a command with an env variable like <code>STRIPE_SECRET_KEY</code>, by name only.</span></li>
          <li><span className="step-n">2</span><span>Touch ID shows you the exact command. Nothing runs until you approve, and every run is logged.</span></li>
          <li><span className="step-n">3</span><span>The value goes into that one run's environment, and is replaced with •••• in the output Claude gets back.</span></li>
        </ol>
      </section>

      {error && <p className="error">{error}</p>}

      <div className="creds-layout">
        <section className="card creds-table-card" aria-labelledby="all-h">
          <div className="card-head">
            <h2 id="all-h">All credentials</h2>
            <span className="muted small">{shown.length} across {projectCount} project{projectCount === 1 ? '' : 's'}</span>
            <label className="filter">
              <span>Project</span>
              <select value={project ?? ''} onChange={(e) => go(href.credentials({ ...(id ? { id } : {}), ...(e.target.value ? { project: e.target.value } : {}) }))}>
                <option value="">All</option>
                {projects.map((p) => <option key={p.slug} value={p.slug}>{p.name}</option>)}
              </select>
            </label>
          </div>
          {list && shown.length === 0 ? <p className="muted">No credentials yet. Add one with <strong>New credential</strong>, or Claude can add a placeholder for you to fill in.</p> : (
            <table className="creds-table">
              <thead><tr><th scope="col">Name</th><th scope="col">Project</th><th scope="col">Env variable</th><th scope="col" className="num">Last used</th></tr></thead>
              <tbody>
                {shown.map((c) => {
                  const exp = expiryNote(c);
                  const rot = rotationDue(c);
                  return (
                    <tr key={c.id} className={c.id === id ? 'sel' : ''} onClick={() => go(href.credentials({ id: c.id, ...(project ? { project } : {}) }))}>
                      <th scope="row">
                        <a href={href.credentials({ id: c.id, ...(project ? { project } : {}) })} className="cred-name">{c.name}</a>
                        <span className={`small ${exp?.warn || rot?.overdue || !c.hasValue ? 'warn-text' : 'muted'}`}>
                          {TYPE_LABEL[c.type]}{exp ? ` · ${exp.text}` : ''}{rot?.overdue ? ' · rotation due' : ''}{!c.hasValue ? ' · no value yet' : ''}
                        </span>
                      </th>
                      <td><span className="task-project"><span className="project-dot" style={{ background: projectColor(c.project) }} />{names.get(c.project) ?? c.project}</span></td>
                      <td className="mono small">{c.env ?? <span className="muted">—</span>}</td>
                      <td className="num muted small">{c.lastUsed ? shortDate(c.lastUsed) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>

        {creating ? (
          <CredentialForm projects={projects} project={project} onDone={(c) => { setCreating(false); void load(); if (c) go(href.credentials({ id: c.id })); }} />
        ) : selected ? (
          <Detail key={selected.id} c={selected} projects={projects} reload={load} />
        ) : (
          <section className="card cred-detail muted">Pick a credential to see its details and access log.</section>
        )}
      </div>
    </div>
  );
}

function Detail({ c, projects, reload }: { c: Credential; projects: ProjectSummary[]; reload: () => Promise<void> }) {
  const [revealed, setRevealed] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [log, setLog] = useState<CredentialLogEntry[]>([]);
  const [mode, setMode] = useState<'view' | 'edit' | 'value'>('view');
  const toast = useToast();
  const name = projects.find((p) => p.slug === c.project)?.name ?? c.project;
  const rot = rotationDue(c);
  const exp = expiryNote(c);

  const loadLog = useCallback(() => void api.credentialLog(c.id).then(setLog, () => undefined), [c.id]);
  useEffect(() => { loadLog(); }, [loadLog, c.version, c.lastUsed]);
  // A revealed value stays on screen for 30 seconds at most. Picking another credential remounts
  // this panel (key=id), which drops it too.
  useEffect(() => {
    if (revealed === null) return;
    const t = setTimeout(() => setRevealed(null), HIDE_AFTER);
    return () => clearTimeout(t);
  }, [revealed]);

  const reveal = async () => {
    if (revealed !== null) { setRevealed(null); return; }
    setBusy('reveal');
    try { setRevealed((await api.revealCredential(c.id)).value); loadLog(); } catch (e) { toast({ text: why(e) }); } finally { setBusy(''); }
  };
  const copy = async () => {
    setBusy('copy');
    try { const r = await api.copyCredential(c.id); toast({ text: `Copied. The clipboard clears in ${r.clearsIn} seconds.` }); loadLog(); }
    catch (e) { toast({ text: why(e) }); } finally { setBusy(''); }
  };
  const remove = async () => {
    try {
      const rec = await api.trashCredential(c.id);
      go(href.credentials(), true);
      void reload();
      toast({ text: 'Credential moved to the trash. Its value stays in the Keychain until the trash is emptied.', action: { label: 'Undo', run: () => void api.restore(rec.trashId).then(reload) } });
    } catch (e) { toast({ text: (e as Error).message }); }
  };

  if (mode === 'edit') return <CredentialForm projects={projects} editing={c} onDone={() => { setMode('view'); void reload(); }} />;

  return (
    <section className="card cred-detail" aria-label="Selected credential">
      <div className="cred-title">
        <div className="small muted task-project"><span className="project-dot" style={{ background: projectColor(c.project) }} />{name} · {TYPE_LABEL[c.type]}</div>
        <h2>{c.name}</h2>
      </div>

      {c.username && (
        <div className="field">
          <span className="field-label">Username</span>
          <div className="secret-box">
            <code>{c.username}</code>
            <button type="button" className="icon-btn" aria-label="Copy username"
              onClick={() => void navigator.clipboard.writeText(c.username!).then(() => toast({ text: 'Username copied' }))}><Icon name="copy" /></button>
          </div>
        </div>
      )}

      <div className="field">
        <span className="field-label">Secret</span>
        {c.hasValue && mode !== 'value' ? (
          <>
            <div className="secret-box">
              <code className={revealed === null ? 'dots' : ''} aria-live="polite">{revealed ?? '•••• •••• •••• ••••'}</code>
              <button type="button" className="btn btn-soft" disabled={busy !== ''} onClick={() => void reveal()}>
                {busy === 'reveal' ? 'Waiting for Touch ID…' : revealed === null ? 'Reveal' : 'Hide'}
              </button>
              <button type="button" className="icon-btn" aria-label="Copy secret" disabled={busy !== ''} onClick={() => void copy()}><Icon name="copy" /></button>
            </div>
            <span className="small muted">Reveal and copy need Touch ID. The clipboard clears after 30 seconds.</span>
            <button type="button" className="link-btn" onClick={() => { setRevealed(null); setMode('value'); }}>Replace value</button>
          </>
        ) : (
          <ValueForm c={c} onDone={(saved) => { setMode('view'); if (saved) void reload(); }} canCancel={c.hasValue} />
        )}
      </div>

      <div className="field-grid">
        <div className="field"><span className="field-label">Env variable</span>{c.env ? <code>{c.env}</code> : <span className="muted small">None: Claude can't use it in a run</span>}</div>
        <div className="field">
          <span className="field-label">Rotate</span>
          {rot ? <span className={rot.overdue ? 'warn-text small' : 'small'}>Every {c.rotateDays} days · {rot.overdue ? 'overdue since' : 'due'} {shortDate(rot.due)}</span> : <span className="muted small">No schedule</span>}
        </div>
        {c.expires && <div className="field"><span className="field-label">Expires</span><span className={exp?.warn ? 'warn-text small' : 'small'}>{shortDate(c.expires)} · {exp?.text}</span></div>}
      </div>

      {c.usedBy && <div className="field"><span className="field-label">Used by</span><code className="cmd-line">{c.usedBy}</code></div>}

      <div className="field">
        <span className="field-label">Access log</span>
        {log.length === 0 ? <span className="muted small">Nothing yet.</span> : (
          <ul className="access-log">
            {log.slice(0, 12).map((e, i) => <li key={i}><span className="muted">{shortDate(e.at)}</span><span>{logSentence(e)}</span></li>)}
          </ul>
        )}
      </div>

      <div className="detail-actions">
        <button type="button" className="btn" onClick={() => setMode('edit')}>Edit</button>
        <button type="button" className="btn btn-danger-outline" onClick={() => void remove()}>Move to trash</button>
      </div>
    </section>
  );
}

function ValueForm({ c, onDone, canCancel }: { c: Credential; onDone: (saved: boolean) => void; canCancel: boolean }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const save = async () => {
    try { await api.setCredentialValue(c.id, value); setValue(''); onDone(true); } catch (e) { setError((e as Error).message); }
  };
  return (
    <form className="inline-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      {!canCancel && <span className="small warn-text">No value yet. Paste it here; it goes straight into your Keychain.</span>}
      <input type="password" aria-label="Value" autoComplete="new-password" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)} placeholder="Paste the value" />
      {error && <p className="error">{error}</p>}
      <div className="row-actions">
        {canCancel && <button type="button" className="btn" onClick={() => onDone(false)}>Cancel</button>}
        <button type="submit" className="btn btn-primary" disabled={!value}>Save to Keychain</button>
      </div>
    </form>
  );
}

/** New credential, or edit an existing one's details (never its value: that's "Replace value"). */
function CredentialForm({ projects, project, editing, onDone }: {
  projects: ProjectSummary[]; project?: string | undefined; editing?: Credential; onDone: (c?: Credential) => void;
}) {
  const [f, setF] = useState({
    name: editing?.name ?? '', project: editing?.project ?? project ?? projects.find((p) => p.status !== 'done')?.slug ?? '',
    type: (editing?.type ?? 'api-key') as CredentialType, env: editing?.env ?? '', username: editing?.username ?? '',
    rotateDays: editing?.rotateDays ? String(editing.rotateDays) : '', expires: editing?.expires ?? '', usedBy: editing?.usedBy ?? '', value: '',
  });
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: k === 'env' ? e.target.value.toUpperCase() : e.target.value });

  const submit = async () => {
    try {
      if (editing) {
        const patch = { name: f.name, project: f.project, type: f.type, env: f.env || null, username: f.username || null, rotateDays: f.rotateDays ? Number(f.rotateDays) : null, expires: f.expires || null, usedBy: f.usedBy || null };
        onDone(await api.updateCredential(editing.id, patch, editing.version));
      } else {
        const c = await api.addCredential({
          name: f.name, project: f.project, type: f.type,
          ...(f.env ? { env: f.env } : {}), ...(f.username ? { username: f.username } : {}), ...(f.rotateDays ? { rotateDays: Number(f.rotateDays) } : {}),
          ...(f.expires ? { expires: f.expires } : {}), ...(f.usedBy ? { usedBy: f.usedBy } : {}), ...(f.value ? { value: f.value } : {}),
        });
        setF({ ...f, value: '' });
        onDone(c);
      }
    } catch (e) {
      setError(e instanceof ConflictError ? 'This credential changed since you opened it. Cancel and open it again.' : (e as Error).message);
    }
  };

  return (
    <form className="card cred-detail inline-form" aria-label={editing ? 'Edit credential' : 'New credential'} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <h2>{editing ? 'Edit details' : 'New credential'}</h2>
      <label>Name<input value={f.name} onChange={set('name')} required autoFocus placeholder="Stripe secret key" /></label>
      <div className="form-row">
        <label>Project<select value={f.project} onChange={set('project')}>{projects.map((p) => <option key={p.slug} value={p.slug}>{p.name}</option>)}</select></label>
        <label>Type<select value={f.type} onChange={set('type')}>{Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      </div>
      <label>Env variable <span className="muted">(what Claude asks for)</span><input className="mono" value={f.env} onChange={set('env')} placeholder="STRIPE_SECRET_KEY" pattern="[A-Z_][A-Z0-9_]*" /></label>
      <label>Username <span className="muted">(optional)</span><input value={f.username} onChange={set('username')} autoComplete="off" /></label>
      {!editing && (
        <label>Value <span className="muted">(goes straight into your Keychain)</span>
          <input type="password" value={f.value} onChange={set('value')} autoComplete="new-password" spellCheck={false} placeholder="Leave empty to add it later" />
        </label>
      )}
      <div className="form-row">
        <label>Rotate every (days)<input type="number" min={1} value={f.rotateDays} onChange={set('rotateDays')} /></label>
        <label>Expires<input type="date" value={f.expires} onChange={set('expires')} /></label>
      </div>
      <label>Used by <span className="muted">(optional)</span><input className="mono" value={f.usedBy} onChange={set('usedBy')} placeholder="npm run sync" /></label>
      {error && <p className="error">{error}</p>}
      <div className="row-actions">
        <button type="button" className="btn" onClick={() => onDone()}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={!f.name.trim() || !f.project}>{editing ? 'Save' : 'Add credential'}</button>
      </div>
    </form>
  );
}
