import { CheckCircle2, Info, TriangleAlert, X } from 'lucide-react';
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { cx } from './ui';

type Kind = 'success' | 'info' | 'error';
interface ToastItem {
  id: number;
  kind: Kind;
  message: string;
}

const ToastContext = createContext<(kind: Kind, message: string) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const push = useCallback(
    (kind: Kind, message: string) => {
      const id = Date.now() + Math.random();
      setItems((xs) => [...xs.slice(-3), { id, kind, message }]);
      // Success/info auto-dismiss after 4s; actionable errors persist.
      if (kind !== 'error') setTimeout(() => dismiss(id), 4000);
    },
    [dismiss],
  );
  return (
    <ToastContext.Provider value={push}>
      {children}
      {/* Bottom-left of the viewport (physical position), Arabic copy. */}
      <div aria-live="polite" className="pointer-events-none fixed bottom-4 left-4 z-[60] flex w-[min(400px,calc(100vw-32px))] flex-col gap-2">
        {items.map((t) => {
          const Icon = t.kind === 'success' ? CheckCircle2 : t.kind === 'error' ? TriangleAlert : Info;
          return (
            <div
              key={t.id}
              role={t.kind === 'error' ? 'alert' : 'status'}
              className={cx(
                'pointer-events-auto flex items-start gap-3 rounded-md border bg-surface px-4 py-3 text-sm shadow-[var(--shadow-2)] anim-toast',
                t.kind === 'success' && 'border-success/40',
                t.kind === 'error' && 'border-danger/50',
                t.kind === 'info' && 'border-info/40',
              )}
            >
              <Icon className={cx('mt-0.5 size-4 shrink-0', t.kind === 'success' ? 'text-success' : t.kind === 'error' ? 'text-danger' : 'text-info')} aria-hidden />
              <span className="flex-1">{t.message}</span>
              <button type="button" aria-label="إغلاق التنبيه" onClick={() => dismiss(t.id)} className="text-muted hover:text-text">
                <X className="size-4" aria-hidden />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
