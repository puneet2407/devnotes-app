import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';

interface Toast { text: string; action?: { label: string; run: () => void } }
const Ctx = createContext<(t: Toast) => void>(() => undefined);

/** One message at a time at the bottom of the page, e.g. "Moved to trash · Undo". */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = useCallback((t: Toast) => {
    clearTimeout(timer.current);
    setToast(t);
    timer.current = setTimeout(() => setToast(null), 10_000);
  }, []);
  return (
    <Ctx.Provider value={show}>
      {children}
      <div className="toast-region" role="status" aria-live="polite">
        {toast && (
          <div className="toast">
            <span>{toast.text}</span>
            {toast.action && (
              <button type="button" onClick={() => { setToast(null); toast.action!.run(); }}>{toast.action.label}</button>
            )}
          </div>
        )}
      </div>
    </Ctx.Provider>
  );
}

export const useToast = () => useContext(Ctx);
