import { useEffect, useState } from 'react';
import { api } from '../api';

/** The switch for session summaries, with what turning them on sends. Off until the user clicks. */
export function SummariesSetting() {
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api.settings().then((s) => setOn(s.sessionSummaries), (e: Error) => setError(e.message)); }, []);

  const toggle = async () => {
    try { setOn((await api.setSummaries(!on)).sessionSummaries); setError(''); } catch (e) { setError((e as Error).message); }
  };

  return (
    <section className="card" aria-labelledby="summaries-h">
      <div className="card-head">
        <h2 id="summaries-h">Session summaries</h2>
        {on !== null && <span className={`badge ${on ? 'badge-session' : 'badge-you'}`}>{on ? 'On' : 'Off'}</span>}
      </div>
      <p className="small muted">
        {on ? 'When' : 'If you turn this on, when'} a Claude Code session in a project folder ends, the plugin sends a digest of it (your messages,
        Claude's replies and the names of edited files), with the project's “Where you left off” and open todos, to Claude Haiku on your
        Claude account, which counts towards your usage. Passwords and keys it recognizes are removed
        first, but it can miss some. The result is saved to this journal, “Where you left off” and the Backlog.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {on !== null && <button type="button" className="btn" onClick={() => void toggle()}>{on ? 'Turn off' : 'Turn on'}</button>}
    </section>
  );
}
