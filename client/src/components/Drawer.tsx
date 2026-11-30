import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { IconButton, trapFocus } from './ui';

/**
 * Record detail side drawer — opens from the right, 560px (max 48vw) on desktop,
 * min(100vw, 640px) on tablet. Traps focus, closes with Escape, and restores focus
 * to the initiating row (DESIGN.md §4).
 */
export function Drawer({
  open,
  onClose,
  typeLabel,
  reference,
  title,
  status,
  actions,
  children,
}: {
  open: boolean;
  onClose: () => void;
  typeLabel: string;
  reference?: ReactNode;
  title: ReactNode;
  status?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      // Let open modals handle their own Escape first.
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab' && ref.current) trapFocus(ref.current, e);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      const o = opener.current;
      if (o && document.contains(o)) o.focus();
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40">
      <div className="absolute inset-0 bg-text/20 anim-fade" onClick={onClose} aria-hidden />
      <aside
        ref={ref}
        tabIndex={-1}
        role="complementary"
        aria-label={`${typeLabel}${typeof reference === 'string' ? ` ${reference}` : ''}`}
        className="anim-drawer absolute top-0 right-0 flex h-full w-[min(100vw,640px)] flex-col rounded-l-lg bg-surface shadow-[var(--shadow-drawer)] outline-none lg:w-[min(560px,48vw)] lg:min-w-[480px]"
      >
        <header className="border-b border-border px-5 pt-4 pb-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <span>{typeLabel}</span>
                {reference && <span className="ref text-muted">{reference}</span>}
              </p>
              <h2 className="mt-1 text-lg font-semibold break-words">{title}</h2>
            </div>
            <IconButton label="إغلاق التفاصيل" onClick={onClose}>
              <X className="size-5" aria-hidden />
            </IconButton>
          </div>
          {status && <div className="mt-2 flex flex-wrap items-center gap-2">{status}</div>}
        </header>
        {actions && <div className="sticky top-0 z-[1] flex flex-wrap items-center gap-2 border-b border-border bg-surface px-5 py-3">{actions}</div>}
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </aside>
    </div>
  );
}

export function DrawerSection({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="border-b border-border py-4 first:pt-0 last:border-b-0">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {actions}
      </div>
      {children}
    </section>
  );
}
