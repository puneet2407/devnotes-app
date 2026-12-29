/** Shown when a save would overwrite a newer version of the file. The user's text is never discarded without asking. */
export function ConflictBanner({ what, onReload, onKeepMine, busy }: {
  what: string; onReload: () => void; onKeepMine: () => void; busy?: boolean;
}) {
  return (
    <div className="conflict" role="alert">
      <div>
        <strong>{what} changed since you opened it.</strong>{' '}
        Someone (another editor, or Claude) saved a newer version. Your text is still here. Keep mine moves their version to the trash.
      </div>
      <div className="conflict-actions">
        <button type="button" className="btn" onClick={onReload} disabled={busy}>Reload theirs</button>
        <button type="button" className="btn btn-primary" onClick={onKeepMine} disabled={busy}>Keep mine</button>
      </div>
    </div>
  );
}
