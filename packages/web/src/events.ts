import { useEffect, useRef } from 'react';
import type { ChangeEvent } from './types';

// One EventSource per page, shared by every view that wants to hear about file changes.
type Listener = (e: ChangeEvent) => void;
const listeners = new Set<Listener>();
let source: EventSource | null = null;

/** Deliver an event to every listener (the SSE stream calls this; tests can too). */
export function emitFileEvent(e: ChangeEvent) { for (const l of listeners) l(e); }

/** Call `fn` whenever a file under the notes folder changes (dashboard, editor, or Claude). */
export function useFileEvents(fn: Listener) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const l: Listener = (e) => ref.current(e);
    listeners.add(l);
    if (!source && typeof EventSource !== 'undefined') {
      source = new EventSource('/api/events');
      source.onmessage = (m) => emitFileEvent(JSON.parse(m.data) as ChangeEvent);
    }
    return () => { listeners.delete(l); };
  }, []);
}
