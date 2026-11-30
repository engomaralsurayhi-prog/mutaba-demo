import { useQueryClient } from '@tanstack/react-query';
import { CircleCheck, FileUp, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { ATT_STATUS_LABELS, type AttStatus } from '@shared/domain';
import { useToast } from '../../components/Toast';
import { Button, FormError, Modal, cx } from '../../components/ui';
import { apiSend } from '../../lib/api';
import { fileSize } from '../../lib/format';

interface PreviewRow {
  line: number;
  code: string;
  employee_name: string | null;
  date: string;
  status: AttStatus | null;
  check_in: string | null;
  check_out: string | null;
  errors: string[];
}

const TEMPLATE = 'رقم الموظف,التاريخ,الحالة,وقت الدخول,وقت الخروج\nE-1001,2026-11-28,حاضر,07:32,15:30\nE-1002,2026-11-28,غائب,,\n';

/** CSV import wizard: choose file → server-side validation preview → commit valid rows (batch retained). */
export function ImportDialog({ onClose }: { onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [csv, setCsv] = useState<string>('');
  const [preview, setPreview] = useState<{ rows: PreviewRow[]; valid: number; invalid: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();

  const onFile = async (f: File | null) => {
    setFile(f);
    setPreview(null);
    setError(null);
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) {
      setError(new Error('حجم الملف يتجاوز 5 ميجابايت'));
      return;
    }
    const text = await f.text();
    setCsv(text);
    setBusy(true);
    try {
      setPreview(await apiSend<{ rows: PreviewRow[]; valid: number; invalid: number }>('POST', '/attendance/import/preview', { csv: text }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await apiSend<{ inserted: number; skipped: number }>('POST', '/attendance/import/commit', { csv, filename: file?.name ?? 'attendance.csv' });
      await qc.invalidateQueries();
      toast('success', `تم استيراد ${r.inserted} سجلاً (المصدر: استيراد)${r.skipped ? ` واستبعاد ${r.skipped} صفاً غير صالح` : ''}`);
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title="استيراد الحضور من ملف CSV"
      onClose={onClose}
      width="max-w-3xl"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            إلغاء
          </Button>
          <Button variant="primary" disabled={!preview || preview.valid === 0} loading={busy && !!preview} onClick={commit}>
            {preview ? `استيراد ${preview.valid} صفاً صالحاً` : 'استيراد'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted">
          الأعمدة المطلوبة: رقم الموظف، التاريخ (yyyy-mm-dd)، الحالة (حاضر/غائب/متأخر/انصراف مبكر)، وقت الدخول، وقت الخروج. يتحقق الخادم من كل صف قبل الحفظ، ويُحفظ الملف كدفعة استيراد باسمك. الغياب المستورد يبقى «بانتظار المراجعة».
        </p>
        <a className="text-sm font-medium text-primary hover:underline" href={`data:text/csv;charset=utf-8,${encodeURIComponent('﻿' + TEMPLATE)}`} download="قالب-الحضور.csv">
          تنزيل قالب CSV
        </a>
        <label className="flex cursor-pointer flex-col items-center gap-2 rounded-md border border-dashed border-border-strong px-4 py-6 text-center hover:bg-surface-subtle">
          <FileUp className="size-6 text-muted" aria-hidden />
          <span className="text-sm font-medium">{file ? file.name : 'اختر ملف CSV'}</span>
          {file && <span className="num text-xs text-muted">{fileSize(file.size)}</span>}
          <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => onFile(e.target.files?.[0] ?? null)} />
        </label>
        <FormError error={error} />
        {busy && !preview && (
          <p role="status" className="text-sm text-muted">
            جارٍ التحقق من الصفوف…
          </p>
        )}
        {preview && (
          <div>
            <div className="mb-2 flex flex-wrap gap-3 text-sm" role="status">
              <span className="flex items-center gap-1 text-success">
                <CircleCheck className="size-4" aria-hidden /> <span className="num">{preview.valid}</span> صف صالح
              </span>
              <span className={cx('flex items-center gap-1', preview.invalid ? 'text-danger' : 'text-muted')}>
                <TriangleAlert className="size-4" aria-hidden /> <span className="num">{preview.invalid}</span> صف به أخطاء (لن يُستورد)
              </span>
            </div>
            <div className="max-h-80 overflow-auto rounded-sm border border-border">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-surface-subtle">
                  <tr>
                    {['السطر', 'رقم الموظف', 'الموظف', 'التاريخ', 'الحالة', 'الدخول', 'الخروج', 'التحقق'].map((h) => (
                      <th key={h} scope="col" className="px-2 py-2 text-right font-semibold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((r) => (
                    <tr key={r.line} className={cx('border-t border-border', r.errors.length > 0 && 'bg-danger-soft')}>
                      <td className="num px-2 py-1">{r.line}</td>
                      <td className="ref px-2 py-1">{r.code}</td>
                      <td className="px-2 py-1">{r.employee_name ?? '—'}</td>
                      <td className="num px-2 py-1">{r.date}</td>
                      <td className="px-2 py-1">{r.status ? ATT_STATUS_LABELS[r.status] : '—'}</td>
                      <td className="num px-2 py-1">{r.check_in ?? '—'}</td>
                      <td className="num px-2 py-1">{r.check_out ?? '—'}</td>
                      <td className="px-2 py-1">{r.errors.length ? <span className="text-danger">{r.errors.join('؛ ')}</span> : <span className="text-success">صالح</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
