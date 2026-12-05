import type { ReactNode } from 'react';
import { fmtDate } from '../lib/format';
import { IncompleteChip } from './StatusBadge';
import { KeyValue } from './ui';

/** Owner + deadline + next step + site — always shown together for open records (criterion #4). */
export function RecordSummary({
  owner,
  dueLabel = 'الموعد المستهدف',
  dueDate,
  dueChip,
  nextStep,
  nextParty,
  site,
  unit,
  open,
  extra,
}: {
  owner: ReactNode;
  dueLabel?: string;
  dueDate: string | null | undefined;
  dueChip?: ReactNode;
  nextStep: ReactNode;
  nextParty?: ReactNode;
  site: ReactNode;
  /** Owning org unit. */
  unit?: ReactNode;
  open: boolean;
  extra?: ReactNode;
}) {
  const incomplete = open && (!owner || !dueDate || !nextStep);
  return (
    <div className="rounded-md border border-border bg-surface-subtle p-3">
      {incomplete && (
        <div className="mb-2">
          <IncompleteChip />
          <span className="mr-2 text-xs text-warning">يلزم تحديد المسؤول والموعد والخطوة التالية</span>
        </div>
      )}
      <dl className="grid grid-cols-2 gap-3">
        <KeyValue label="المسؤول">{owner || <span className="text-warning">غير محدد</span>}</KeyValue>
        <KeyValue label={dueLabel}>
          <span className="flex flex-wrap items-center gap-2">
            <span className="num">{dueDate ? fmtDate(dueDate) : <span className="text-warning">غير محدد</span>}</span>
            {dueChip}
          </span>
        </KeyValue>
        <KeyValue label="الخطوة التالية">{nextStep || <span className={open ? 'text-warning' : 'text-muted'}>{open ? 'غير محددة' : '—'}</span>}</KeyValue>
        <KeyValue label="الموقع">{site}</KeyValue>
        {unit && <KeyValue label="الوحدة التنظيمية">{unit}</KeyValue>}
        {nextParty && <KeyValue label="الجهة المطلوب منها الإجراء التالي">{nextParty}</KeyValue>}
        {extra}
      </dl>
    </div>
  );
}
