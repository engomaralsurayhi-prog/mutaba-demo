import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError } from '../lib/api';
import { useReference } from '../lib/reference';
import { useToast } from './Toast';
import { Button, Field, FormError, Input, Modal, Select, Textarea } from './ui';

export interface ActionField {
  name: string;
  label: string;
  type: 'text' | 'textarea' | 'date' | 'time' | 'select' | 'user' | 'checkbox' | 'multisite';
  required?: boolean;
  options?: { value: string; label: string }[];
  defaultValue?: string;
  hint?: string;
  /** For type=user: restrict to roles. */
  roles?: string[];
}

export interface ActionSpec {
  title: string;
  confirmLabel: string;
  variant?: 'primary' | 'danger';
  /** Summary shown above the form — consequential decisions name the record and the outcome. */
  summary?: ReactNode;
  fields: ActionField[];
  submit: (values: Record<string, string | boolean | string[]>) => Promise<unknown>;
  successMessage: string;
}

export function ActionDialog({ spec, onClose }: { spec: ActionSpec | null; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string | boolean | string[]>>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const ref = useReference();

  useEffect(() => {
    if (!spec) return;
    const init: Record<string, string | boolean | string[]> = {};
    for (const f of spec.fields) init[f.name] = f.type === 'checkbox' ? f.defaultValue === 'true' : f.type === 'multisite' ? (f.defaultValue ? f.defaultValue.split(',') : []) : (f.defaultValue ?? '');
    setValues(init);
    setError(null);
  }, [spec]);

  if (!spec) return null;

  const fieldErr = (name: string) => {
    if (error instanceof ApiError && error.details?.field === name) return error.message;
    if (error === 'required' && spec.fields.find((f) => f.name === name)?.required && !values[name]) return 'هذا الحقل مطلوب';
    return null;
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const missing = spec.fields.find((f) => f.required && (Array.isArray(values[f.name]) ? !(values[f.name] as string[]).length : !values[f.name]));
    if (missing) {
      setError('required');
      document.getElementById(`af-${missing.name}`)?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await spec.submit(values);
      await qc.invalidateQueries();
      toast('success', spec.successMessage);
      onClose();
    } catch (err) {
      setError(err);
      if (err instanceof ApiError && err.details?.field) document.getElementById(`af-${err.details.field}`)?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={spec.title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            إلغاء
          </Button>
          <Button variant={spec.variant === 'danger' ? 'danger' : 'primary'} type="submit" form="action-form" loading={busy}>
            {spec.confirmLabel}
          </Button>
        </>
      }
    >
      <form id="action-form" onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        {spec.summary && <div className="rounded-sm border border-border bg-surface-subtle px-3 py-2 text-sm">{spec.summary}</div>}
        {error && error !== 'required' && !(error instanceof ApiError && error.details?.field) ? <FormError error={error} /> : null}
        {spec.fields.map((f) => {
          const v = values[f.name];
          if (f.type === 'checkbox') {
            return (
              <label key={f.name} className="flex items-center gap-2 text-sm">
                <input id={`af-${f.name}`} type="checkbox" className="size-4 accent-[var(--color-primary)]" checked={!!v} onChange={(e) => setValues((s) => ({ ...s, [f.name]: e.target.checked }))} />
                {f.label}
              </label>
            );
          }
          if (f.type === 'multisite') {
            const arr = (v as string[]) ?? [];
            return (
              <fieldset key={f.name} className="flex flex-col gap-1.5">
                <legend className="mb-1.5 text-sm font-medium">
                  {f.label}
                  {f.required && <span className="text-danger"> *</span>}
                </legend>
                <div className="flex flex-wrap gap-3">
                  {(ref.data?.sites ?? [])
                    .filter((s) => s.allowed)
                    .map((s, i) => (
                      <label key={s.id} className="flex items-center gap-2 text-sm">
                        <input
                          id={i === 0 ? `af-${f.name}` : undefined}
                          type="checkbox"
                          className="size-4 accent-[var(--color-primary)]"
                          checked={arr.includes(s.id)}
                          onChange={(e) => setValues((st) => ({ ...st, [f.name]: e.target.checked ? [...arr, s.id] : arr.filter((x) => x !== s.id) }))}
                        />
                        {s.name}
                      </label>
                    ))}
                </div>
                {fieldErr(f.name) && <p className="text-xs text-danger">{fieldErr(f.name)}</p>}
              </fieldset>
            );
          }
          return (
            <Field key={f.name} id={`af-${f.name}`} label={f.label} required={f.required} hint={f.hint} error={fieldErr(f.name)}>
              {(_id, describedBy) => {
                const common = {
                  id: `af-${f.name}`,
                  'aria-describedby': describedBy,
                  'aria-invalid': fieldErr(f.name) ? true : undefined,
                  value: (v as string) ?? '',
                };
                const onChange = (e: { target: { value: string } }) => setValues((s) => ({ ...s, [f.name]: e.target.value }));
                if (f.type === 'textarea') return <Textarea {...common} onChange={onChange} />;
                if (f.type === 'select')
                  return (
                    <Select {...common} onChange={onChange}>
                      <option value="">— اختر —</option>
                      {f.options?.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </Select>
                  );
                if (f.type === 'user')
                  return (
                    <Select {...common} onChange={onChange}>
                      <option value="">— اختر —</option>
                      {ref.data?.users
                        .filter((u) => !f.roles || f.roles.includes(u.role))
                        .map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name}
                          </option>
                        ))}
                    </Select>
                  );
                return <Input {...common} type={f.type} onChange={onChange} />;
              }}
            </Field>
          );
        })}
      </form>
    </Modal>
  );
}
