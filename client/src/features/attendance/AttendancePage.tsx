import { Download, FileUp, Plus, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { ATT_STATUS_LABELS, JUST_TYPE_LABELS } from '@shared/domain';
import { ActionDialog, type ActionSpec } from '../../components/ActionDialog';
import { Button, Card, PageHeader, Tabs } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { useUrlParams } from '../../lib/url';
import { apiGet, apiSend, csvUrl } from '../../lib/api';
import { CoverageTab } from './CoverageTab';
import { DailyTab } from './DailyTab';
import { EmployeesTab } from './EmployeesTab';
import { ImportDialog } from './ImportDialog';
import { JustificationsTab } from './JustificationsTab';
import { opts } from './shared';

const TABS = [
  { key: 'daily', label: 'الحضور اليومي' },
  { key: 'coverage', label: 'التغطية الوظيفية' },
  { key: 'justifications', label: 'المبررات' },
  { key: 'employees', label: 'الموظفون' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

export function AttendancePage() {
  const { params, set } = useUrlParams();
  const { can } = useAuth();
  const tab = (TABS.find((t) => t.key === params.tab)?.key ?? 'daily') as TabKey;
  const [action, setAction] = useState<ActionSpec | null>(null);
  const [importing, setImporting] = useState(false);
  const manage = can('attendance.manage');

  const employeeField = async () => {
    const emps = await apiGet<{ id: number; name: string; code: string }[]>('/employees/options');
    return emps.map((e) => ({ value: String(e.id), label: `${e.name} (${e.code})` }));
  };

  const openManual = async () => {
    const options = await employeeField();
    setAction({
      title: 'إدخال حضور يدوي',
      confirmLabel: 'حفظ السجل',
      successMessage: 'تم حفظ سجل الحضور (المصدر: إدخال يدوي)',
      summary: 'يُسجَّل المصدر «إدخال يدوي» مع اسمك. الغياب يبقى «بانتظار المراجعة» حتى يقرر المخول.',
      fields: [
        { name: 'employee_id', label: 'الموظف', type: 'select', required: true, options },
        { name: 'date', label: 'التاريخ', type: 'date', required: true },
        { name: 'status', label: 'الحالة', type: 'select', required: true, options: opts(ATT_STATUS_LABELS) },
        { name: 'check_in', label: 'وقت الدخول', type: 'time' },
        { name: 'check_out', label: 'وقت الخروج', type: 'time' },
      ],
      submit: (v) => apiSend('POST', '/attendance', v),
    });
  };

  const openJustification = async () => {
    const options = await employeeField();
    setAction({
      title: 'إضافة مبرر غياب',
      confirmLabel: 'حفظ المبرر',
      successMessage: 'تم حفظ المبرر بانتظار المراجعة',
      fields: [
        { name: 'employee_id', label: 'الموظف', type: 'select', required: true, options },
        { name: 'type', label: 'النوع', type: 'select', required: true, options: opts(JUST_TYPE_LABELS) },
        { name: 'from_date', label: 'من تاريخ', type: 'date', required: true },
        { name: 'to_date', label: 'إلى تاريخ', type: 'date', required: true },
        { name: 'description', label: 'الوصف', type: 'textarea' },
      ],
      submit: (v) => apiSend('POST', '/justifications', v),
    });
  };

  const listParams: Record<string, string> = Object.fromEntries(Object.entries(params).filter(([k]) => !['tab', 'id', 'view'].includes(k)));
  const exportHref =
    tab === 'daily'
      ? csvUrl('/attendance', listParams)
      : tab === 'coverage'
        ? csvUrl('/coverage', { site: params.site, unit: params.unit })
        : tab === 'justifications'
          ? csvUrl('/justifications', listParams)
          : csvUrl('/employees', listParams);

  return (
    <div>
      <PageHeader
        title="الحضور والتغطية"
        context="حضور فريق الطرف الثاني وتغطية الوظائف ومبررات الغياب. لا يُعدّ الغياب غير مبرر إلا بعد مراجعة المخول."
        actions={
          <>
            <a href={exportHref} className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-4 text-sm font-medium hover:bg-surface-subtle">
              <Download className="size-4" aria-hidden /> تصدير CSV
            </a>
            {manage && tab === 'justifications' && (
              <Button icon={<Plus className="size-4" aria-hidden />} onClick={openJustification}>
                إضافة مبرر
              </Button>
            )}
            {manage && tab === 'daily' && (
              <>
                <Button icon={<UserPlus className="size-4" aria-hidden />} onClick={openManual}>
                  إدخال يدوي
                </Button>
                <Button variant="primary" icon={<FileUp className="size-4" aria-hidden />} onClick={() => setImporting(true)}>
                  استيراد CSV
                </Button>
              </>
            )}
          </>
        }
      />
      <Card>
        <div className="px-4 pt-2">
          <Tabs
            label="أقسام الحضور والتغطية"
            tabs={TABS.map((t) => ({ key: t.key, label: t.label }))}
            value={tab}
            onChange={(v) => set({ tab: v === 'daily' ? null : v, kpi: null, status: null, review: null, source: null, q: null, id: null, view: null })}
          />
        </div>
        {tab === 'daily' && <DailyTab onAction={setAction} />}
        {tab === 'coverage' && <CoverageTab />}
        {tab === 'justifications' && <JustificationsTab onAction={setAction} />}
        {tab === 'employees' && <EmployeesTab onAction={setAction} />}
      </Card>
      <ActionDialog spec={action} onClose={() => setAction(null)} />
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
    </div>
  );
}
