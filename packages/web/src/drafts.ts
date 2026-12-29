// Unsaved text, kept per browser tab (sessionStorage) so that leaving a view, a refresh or a failed
// load never drops it. Used by the note editor, card sections and the journal box; never for credentials.
import { useEffect, useRef } from 'react';
import { go } from './router';
import { useToast } from './toast';

const PREFIX = 'devnotes:draft:';

export function readDraft<T>(key: string): T | null {
  try { return JSON.parse(sessionStorage.getItem(PREFIX + key) ?? 'null') as T | null; } catch { return null; }
}
export function writeDraft(key: string, value: unknown) {
  try {
    if (value === null) sessionStorage.removeItem(PREFIX + key);
    else sessionStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch { /* storage full or blocked: the text is still in the page */ }
}
/** Keys of the drafts that start with `prefix`, without it. */
export function draftKeys(prefix = ''): string[] {
  try { return Object.keys(sessionStorage).filter((k) => k.startsWith(PREFIX + prefix)).map((k) => k.slice(PREFIX.length + prefix.length)); } catch { return []; }
}

/**
 * Keeps `value` as the draft for `key` while a view is open: null means nothing is unsaved,
 * undefined means not loaded yet (the stored draft is left alone). Leaving with unsaved text says so.
 */
export function useDraft(key: string, value: unknown, what: string, back: string) {
  const toast = useToast();
  const json = value === undefined ? undefined : JSON.stringify(value);
  useEffect(() => { if (json !== undefined) writeDraft(key, JSON.parse(json)); }, [key, json]);
  const live = useRef({ value, what, back });
  live.current = { value, what, back };
  useEffect(() => () => {
    const { value: v, what: w, back: b } = live.current;
    if (v !== undefined && v !== null) toast({ text: `${w} has unsaved changes. They are kept in this tab.`, action: { label: 'Go back', run: () => go(b) } });
  }, [toast]);
}

/** The browser asks before a tab with unsaved text (in any view) is closed. */
export function useWarnBeforeClosing() {
  useEffect(() => {
    const on = (e: BeforeUnloadEvent) => { if (draftKeys().length) { e.preventDefault(); e.returnValue = true; } };
    window.addEventListener('beforeunload', on);
    return () => window.removeEventListener('beforeunload', on);
  }, []);
}
