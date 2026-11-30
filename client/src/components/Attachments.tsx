import { useQueryClient } from '@tanstack/react-query';
import { FileText, Paperclip, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { uploadFile } from '../lib/api';
import { fileSize, fmtDateTime } from '../lib/format';
import { useToast } from './Toast';
import { Button } from './ui';

export interface AttachmentDto {
  id: number;
  stage: string | null;
  filename: string;
  size: number;
  uploaded_by_name: string;
  uploaded_at: string;
}

const STAGE_LABELS: Record<string, string> = {
  opening: 'عند الفتح',
  reply: 'عند الرد',
  verification: 'عند التحقق',
};

const ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx,.csv,.txt';

export function AttachmentList({ items }: { items: AttachmentDto[] }) {
  if (!items.length) return <p className="text-sm text-muted">لا توجد مرفقات.</p>;
  return (
    <ul className="flex flex-col gap-2">
      {items.map((a) => (
        <li key={a.id} className="flex items-center gap-3 rounded-sm border border-border px-3 py-2">
          <FileText className="size-4 shrink-0 text-muted" aria-hidden />
          <div className="min-w-0 flex-1">
            <a href={`/api/attachments/${a.id}`} className="block truncate text-sm font-medium text-primary hover:underline ltr" download>
              {a.filename}
            </a>
            <p className="text-xs text-muted">
              <span className="num">{fileSize(a.size)}</span> · {a.uploaded_by_name} · <span className="num">{fmtDateTime(a.uploaded_at)}</span>
              {a.stage && <> · {STAGE_LABELS[a.stage] ?? a.stage}</>}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** File picker with progress, size and error states (DESIGN.md §4 form fields). */
export function AttachmentUpload({
  recordType,
  recordId,
  stage,
  invalidate,
  label = 'إرفاق ملف',
}: {
  recordType: string;
  recordId: number;
  stage?: string;
  invalidate: unknown[];
  label?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const toast = useToast();

  const start = async () => {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setError('حجم الملف يتجاوز 10 ميجابايت');
      return;
    }
    setError(null);
    setProgress(0);
    try {
      await uploadFile(file, { record_type: recordType, record_id: recordId, stage }, setProgress);
      toast('success', `تم إرفاق الملف «${file.name}»`);
      setFile(null);
      if (input.current) input.current.value = '';
      await qc.invalidateQueries({ queryKey: invalidate });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر رفع الملف');
    } finally {
      setProgress(null);
    }
  };

  return (
    <div className="mt-3 flex flex-col gap-2">
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        id={`upload-${recordType}-${recordId}-${stage ?? ''}`}
        onChange={(e) => {
          setError(null);
          setFile(e.target.files?.[0] ?? null);
        }}
      />
      {!file ? (
        <div>
          <Button size="sm" icon={<Paperclip className="size-4" aria-hidden />} onClick={() => input.current?.click()}>
            {label}
          </Button>
          <p className="mt-1 text-xs text-muted">PDF، صور، Word، Excel، CSV — الحد الأقصى 10 ميجابايت</p>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 rounded-sm border border-border px-3 py-2 text-sm">
          <FileText className="size-4 text-muted" aria-hidden />
          <span className="ltr truncate">{file.name}</span>
          <span className="num text-xs text-muted">{fileSize(file.size)}</span>
          {progress !== null && (
            <span className="num text-xs text-primary" role="status">
              جارٍ الرفع {progress}%
            </span>
          )}
          <div className="mr-auto flex gap-2">
            <Button size="sm" variant="primary" loading={progress !== null} onClick={start}>
              رفع
            </Button>
            <Button size="sm" variant="quiet" disabled={progress !== null} onClick={() => setFile(null)} aria-label="إزالة الملف" icon={<X className="size-4" aria-hidden />} />
          </div>
        </div>
      )}
      {error && (
        <p className="text-xs text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
