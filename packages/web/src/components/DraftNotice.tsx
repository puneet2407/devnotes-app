/** Shown when an editor opens with text that was typed earlier in this tab and never saved. */
export function DraftNotice({ onDiscard }: { onDiscard: () => void }) {
  return (
    <p className="draft-notice small" role="status">
      Restored your unsaved changes. <button type="button" className="link-btn" onClick={onDiscard}>Discard them</button>
    </p>
  );
}
