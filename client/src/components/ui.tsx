import { AlertCircle, Loader2, Lock, RotateCcw, X } from 'lucide-react';
import {
  forwardRef,
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { ApiError } from '../lib/api';

export function cx(...c: (string | false | null | undefined)[]): string {
  return c.filter(Boolean).join(' ');
}

/* ───────── Buttons ───────── */

type Variant = 'primary' | 'secondary' | 'quiet' | 'danger' | 'danger-outline';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-primary text-white hover:bg-primary-hover border border-primary',
  secondary: 'bg-surface text-text border border-border hover:bg-surface-subtle',
  quiet: 'bg-transparent text-primary hover:bg-primary-soft border border-transparent',
  danger: 'bg-danger text-white border border-danger hover:opacity-90',
  'danger-outline': 'bg-surface text-danger border border-danger hover:bg-danger-soft',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  loading?: boolean;
  icon?: ReactNode;
  size?: 'md' | 'sm';
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', loading, icon, size = 'md', className, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      {...rest}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-md font-medium whitespace-nowrap transition-colors transition-quick select-none',
        'disabled:cursor-not-allowed disabled:opacity-55 active:translate-y-px',
        size === 'md' ? 'h-10 px-4 text-sm' : 'h-8 px-3 text-sm',
        VARIANTS[variant],
        className,
      )}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
});

export function IconButton({ label, children, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={cx('inline-flex size-10 items-center justify-center rounded-md text-muted hover:bg-surface-subtle hover:text-text transition-colors transition-quick', className)}
    >
      {children}
    </button>
  );
}

/* ───────── Card ───────── */

export function Card({ children, className, title, actions }: { children: ReactNode; className?: string; title?: ReactNode; actions?: ReactNode }) {
  return (
    <section className={cx('rounded-md border border-border bg-surface', className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
          {title && <h2 className="text-base font-semibold">{title}</h2>}
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

/* ───────── Page header ───────── */

export function PageHeader({ title, context, actions }: { title: string; context?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold">{title}</h1>
        {context && <div className="mt-1 text-sm text-muted">{context}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/* ───────── Form fields ───────── */

interface FieldProps {
  label: string;
  required?: boolean;
  hint?: ReactNode;
  error?: string | null;
  children: (id: string, describedBy: string | undefined) => ReactNode;
  className?: string;
  id?: string;
}

export function Field({ label, required, hint, error, children, className, id: idProp }: FieldProps) {
  const genId = useId();
  const id = idProp ?? genId;
  const hintId = hint ? `${id}-hint` : undefined;
  const errId = error ? `${id}-err` : undefined;
  const describedBy = [hintId, errId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
        {required && (
          <span className="text-danger">
            {' '}
            * <span className="sr-only">مطلوب</span>
          </span>
        )}
      </label>
      {children(id, describedBy)}
      {hint && (
        <p id={hintId} className="text-xs text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errId} className="flex items-center gap-1 text-xs text-danger" role="alert">
          <AlertCircle className="size-3.5" aria-hidden /> {error}
        </p>
      )}
    </div>
  );
}

const inputBase =
  'h-10 w-full rounded-sm border border-border bg-surface px-3 text-sm text-text placeholder:text-disabled ' +
  'hover:border-border-strong disabled:bg-surface-subtle disabled:text-disabled read-only:bg-surface-subtle aria-[invalid=true]:border-danger';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} {...rest} className={cx(inputBase.replace('w-full ', ''), /(^|\s)w-/.test(className ?? '') ? '' : 'w-full', (rest.type === 'date' || rest.type === 'time') && 'num', className)} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...rest }, ref) {
  return (
    <select ref={ref} {...rest} className={cx(inputBase.replace('w-full ', ''), /(^|\s)w-/.test(className ?? '') ? '' : 'w-full', 'select-rtl', className)}>
      {children}
    </select>
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} {...rest} className={cx(inputBase, 'h-auto min-h-24 py-2 leading-6', className)} />;
});

/* ───────── States ───────── */

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx('skeleton', className)} aria-hidden />;
}

export function LoadingRegion({ children }: { children: ReactNode }) {
  return (
    <div role="status" aria-live="polite">
      <span className="sr-only">جارٍ التحميل</span>
      {children}
    </div>
  );
}

export function EmptyState({ title = 'لا توجد سجلات مطابقة', description, action }: { title?: string; description?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
      <p className="text-base font-semibold">{title}</p>
      {description && <p className="max-w-md text-sm text-muted">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry, compact }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  const isPerm = error instanceof ApiError && (error.status === 403 || error.status === 401);
  const notFound = error instanceof ApiError && error.status === 404;
  const msg = error instanceof Error ? error.message : 'تعذر تحميل البيانات';
  return (
    <div role="alert" className={cx('flex flex-col items-center gap-2 text-center', compact ? 'px-4 py-6' : 'px-6 py-12')}>
      {isPerm ? <Lock className="size-5 text-muted" aria-hidden /> : <AlertCircle className="size-5 text-danger" aria-hidden />}
      <p className="font-semibold">{isPerm ? 'لا تملك صلاحية الاطلاع' : notFound ? 'السجل غير متاح' : 'تعذر تحميل البيانات'}</p>
      <p className="max-w-md text-sm text-muted">{msg}</p>
      {onRetry && !isPerm && !notFound && (
        <Button size="sm" onClick={onRetry} icon={<RotateCcw className="size-4" aria-hidden />}>
          إعادة المحاولة
        </Button>
      )}
    </div>
  );
}

/* ───────── Tabs (URL driven by the caller) ───────── */

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: { key: T; label: string; count?: number }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div role="tablist" aria-label={label} className="flex gap-1 overflow-x-auto border-b border-border">
      {tabs.map((t, i) => {
        const selected = t.key === value;
        return (
          <button
            key={t.key}
            ref={(el) => {
              refs.current[i] = el;
            }}
            role="tab"
            type="button"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(t.key)}
            onKeyDown={(e) => {
              // RTL: ArrowLeft moves to the next tab visually.
              const dir = e.key === 'ArrowLeft' ? 1 : e.key === 'ArrowRight' ? -1 : 0;
              if (!dir) return;
              e.preventDefault();
              const next = (i + dir + tabs.length) % tabs.length;
              refs.current[next]?.focus();
              onChange(tabs[next]!.key);
            }}
            className={cx(
              '-mb-px flex h-10 shrink-0 items-center gap-2 border-b-2 px-3 text-sm font-medium transition-colors transition-quick',
              selected ? 'border-primary text-primary' : 'border-transparent text-muted hover:text-text',
            )}
          >
            {t.label}
            {t.count !== undefined && <span className="num rounded-pill bg-surface-subtle px-2 text-xs text-muted">{t.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/* ───────── Modal & confirmation ───────── */

export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  width = 'max-w-lg',
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    const el = ref.current;
    const first = el?.querySelector<HTMLElement>('input, select, textarea, button:not([data-close])');
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
      if (e.key === 'Tab' && el) trapFocus(el, e);
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      (opener.current as HTMLElement | null)?.focus?.();
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-text/40 p-4 anim-fade" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} className={cx('flex max-h-[90vh] w-full flex-col rounded-lg bg-surface shadow-[var(--shadow-2)]', width)}>
        <header className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <h2 className="text-lg font-semibold">{title}</h2>
          <IconButton label="إغلاق" onClick={onClose} data-close>
            <X className="size-5" aria-hidden />
          </IconButton>
        </header>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && <footer className="flex flex-wrap items-center justify-end gap-3 border-t border-border px-5 py-3">{footer}</footer>}
      </div>
    </div>
  );
}

export function trapFocus(container: HTMLElement, e: KeyboardEvent): void {
  const nodes = Array.from(
    container.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'),
  ).filter((n) => n.offsetParent !== null);
  if (!nodes.length) return;
  const first = nodes[0]!;
  const last = nodes[nodes.length - 1]!;
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

export function FormError({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : 'تعذر حفظ البيانات';
  return (
    <div role="alert" className="flex items-start gap-2 rounded-sm border border-danger bg-danger-soft px-3 py-2 text-sm text-danger">
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{msg}</span>
    </div>
  );
}

export function fieldError(error: unknown, field: string): string | null {
  if (error instanceof ApiError && error.details?.field === field) return error.message;
  return null;
}

export function KeyValue({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cx('min-w-0', className)}>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 text-sm break-words">{children ?? '—'}</dd>
    </div>
  );
}
