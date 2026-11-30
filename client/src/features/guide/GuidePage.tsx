import { ArrowLeft, BellRing, ClipboardPlus, FileCheck2, ListTodo, Send, type LucideIcon } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { Badge, DueChip, StatusBadge } from '../../components/StatusBadge';
import { Stepper } from '../../components/Stepper';
import { PageHeader } from '../../components/ui';
import { useAuth, useUser } from '../../lib/auth';

interface Section {
  id: string;
  icon: LucideIcon;
  title: string;
  steps: ReactNode[];
  illustration: ReactNode;
  cta: { label: string; to: string };
  note?: ReactNode;
}

function GuideSection({ s, n }: { s: Section; n: number }) {
  return (
    <section id={s.id} aria-labelledby={`${s.id}-h`} className="scroll-mt-24 rounded-md border border-border bg-surface">
      <header className="flex items-center gap-3 border-b border-border px-5 py-4">
        <span className="num flex size-8 shrink-0 items-center justify-center rounded-pill bg-primary-soft text-sm font-bold text-primary" aria-hidden>
          {n}
        </span>
        <s.icon className="size-5 shrink-0 text-primary" aria-hidden />
        <h2 id={`${s.id}-h`} className="text-lg font-semibold">
          {s.title}
        </h2>
      </header>
      <div className="grid gap-5 p-5 lg:grid-cols-2">
        <ol className="flex list-decimal flex-col gap-2 pr-5 text-sm leading-7 marker:text-muted">
          {s.steps.map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
        <div className="flex flex-col gap-3 rounded-md border border-border bg-surface-subtle p-4" aria-label="مثال توضيحي">
          <p className="text-xs font-semibold text-muted">كيف يبدو في المنصة</p>
          {s.illustration}
        </div>
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3">
        <span className="text-xs text-muted">{s.note}</span>
        <Link to={s.cta.to} className="inline-flex h-10 items-center gap-2 rounded-md border border-primary bg-primary px-4 text-sm font-medium text-white hover:bg-primary-hover">
          {s.cta.label} <ArrowLeft className="size-4" aria-hidden />
        </Link>
      </footer>
    </section>
  );
}

export function GuidePage() {
  const user = useUser();
  const { hash } = useLocation();
  // Client-side navigation to /guide#section does not scroll by itself.
  useEffect(() => {
    if (!hash) return;
    document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView({ block: 'start' });
  }, [hash]);
  const { can } = useAuth();
  const canAssign = can('records.assign');
  const canReview = can('deliverable.review');
  const canCreate = can('records.create');

  const sections: Section[] = [
    {
      id: 'assign',
      icon: ListTodo,
      title: 'كيف أسند مهمة',
      steps: [
        <>اضغط زر «+ مهمة جديدة» أعلى الشاشة (أو من لوحة المعلومات).</>,
        <>اكتب الموضوع، واختر الموقع، ثم اختر «المسؤول» الذي سينفذ المهمة.</>,
        <>حدد «الموعد المستهدف» و«الخطوة التالية» — هذه الثلاثة (المسؤول، الموعد، الخطوة التالية) تظهر دائماً مع كل سجل مفتوح.</>,
        <>اضغط «إنشاء معاملة». يصل للمسؤول إشعار على تليجرام إن كان حسابه مربوطاً.</>,
        <>لتغيير المسؤول لاحقاً افتح المعاملة واضغط «إسناد» أو «تحويل».</>,
      ],
      illustration: (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="ref text-muted">TR-2026-041</span>
            <span className="text-sm font-medium">متابعة صيانة مكيفات المصلى</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <StatusBadge label="مسندة" tone="info" />
            <DueChip dueDate="2026-12-03" daysLeft={4} />
          </div>
          <Stepper steps={[{ key: 'new', label: 'جديدة' }, { key: 'assigned', label: 'مسندة' }, { key: 'awaiting', label: 'بانتظار رد' }, { key: 'done', label: 'مكتملة' }]} current="assigned" label="مثال: مسار المعاملة" />
        </>
      ),
      cta: canAssign || canCreate ? { label: 'أنشئ مهمة الآن', to: '/transactions?tab=task&new=1' } : { label: 'افتح المعاملات والمهام', to: '/transactions' },
      note: canAssign ? undefined : 'الإسناد متاح لمشرف الطرف الأول؛ يمكنك متابعة ما أُسند إليك.',
    },
    {
      id: 'overdue',
      icon: BellRing,
      title: 'كيف أتابع المتأخرات',
      steps: [
        <>في أعلى لوحة المعلومات تجد «متأخرة عليّ» باللون الأحمر — اضغطها لتفتح قائمة السجلات المتأخرة فقط.</>,
        <>«متأخر» ليست حالة تختارها؛ المنصة تحسبها تلقائياً لكل سجل مفتوح تجاوز موعده.</>,
        <>«تستحق خلال 7 أيام» (برتقالي) تنبهك لما يقترب موعده قبل أن يتأخر.</>,
        <>قائمة «أهم 5 مهام الآن» ترتب ما عليك: المتأخر أولاً ثم الأقرب موعداً. اضغط «فتح» لتنفيذ الإجراء.</>,
        <>جرس التنبيهات أعلى الشاشة يجمع المواعيد القريبة والمتأخرة والمراجعات المنتظرة.</>,
      ],
      illustration: (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <DueChip dueDate="2026-11-25" isOverdue overdueDays={4} />
            <span className="text-sm">رد على خطاب الطرف الثاني بشأن الحشود</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <DueChip dueDate="2026-12-02" daysLeft={3} />
            <span className="text-sm">اعتماد جدول مناوبات الفنيين</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="info">بانتظار الطرف الثاني</Badge>
            <span className="text-sm">تقرير الصيانة الشهري</span>
          </div>
        </div>
      ),
      cta: { label: 'اعرض المتأخر عليّ', to: user.role === 'leader' ? '/transactions?kpi=overdue' : `/transactions?kpi=overdue&owner=${user.id}` },
    },
    {
      id: 'review',
      icon: FileCheck2,
      title: 'كيف أراجع مخرجاً وأرفعه للاعتماد',
      steps: [
        <>عند وصول المخرج من الطرف الثاني افتحه من «مخرجات العقد» واضغط «استلام المخرج» — تُنشأ تلقائياً معاملة مراجعة مسندة للمراجع.</>,
        <>اضغط «بدء المراجعة» ثم اقرأ الملفات المرفقة.</>,
        <>إن كانت عليه ملاحظات اضغط «إعادة للاستكمال» واكتب الملاحظات — عند إعادة تقديمه يُنشأ إصدار جديد وتبقى الإصدارات السابقة وملاحظاتها.</>,
        <>إن كان مكتملاً اضغط «رفع للاعتماد» فينتقل إلى المعتمد.</>,
        <>«اعتماد المخرج» متاح للمعتمد فقط.</>,
      ],
      illustration: (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">الجدول الزمني للمشروع</span>
            <span className="num text-xs text-muted">v2</span>
            <StatusBadge label="قيد المراجعة" tone="info" />
          </div>
          <Stepper
            steps={[
              { key: 'due', label: 'مستحق' },
              { key: 'received', label: 'مستلم' },
              { key: 'review', label: 'قيد المراجعة' },
              { key: 'approval', label: 'بانتظار الاعتماد' },
              { key: 'approved', label: 'معتمد' },
            ]}
            current="review"
            label="مثال: مسار المخرج"
          />
          <p className="text-xs text-muted">موعد التقديم = موعد الاعتماد − 14 يوماً (حسب العقد).</p>
        </>
      ),
      cta: canReview ? { label: 'افتح المخرجات المستحقة', to: '/deliverables?tab=due&receive=1' } : { label: 'افتح مخرجات العقد', to: '/deliverables' },
      note: canReview ? undefined : 'المراجعة متاحة للمشرف والمعتمد.',
    },
    {
      id: 'observation',
      icon: ClipboardPlus,
      title: 'كيف أسجل ملاحظة ميدانية',
      steps: [
        <>اضغط «+ ملاحظة ميدانية» من لوحة المعلومات، أو «إضافة ملاحظة» في صفحة الملاحظات.</>,
        <>اختر النوع والموقع والأهمية، واكتب وصفاً واضحاً لما رأيته.</>,
        <>حدد الجهة المسؤولة والموعد المستهدف، ويمكنك إرفاق صورة كدليل.</>,
        <>بعد رد الطرف الثاني تنتقل الملاحظة إلى «بانتظار التحقق»، ويتحقق منها مشرف الطرف الأول ثم يغلقها أو يعيد فتحها.</>,
      ],
      illustration: (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="ref text-muted">OB-2026-018</span>
            <span className="text-sm">تسرب مياه قرب مدخل الرجال</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <Badge tone="danger" icon={null}>
              أهمية عالية
            </Badge>
            <StatusBadge label="بانتظار التحقق" tone="info" />
          </div>
          <Stepper
            steps={[
              { key: 'open', label: 'مفتوحة' },
              { key: 'assigned', label: 'مسندة' },
              { key: 'replied', label: 'رد الطرف الثاني' },
              { key: 'verify', label: 'بانتظار التحقق' },
              { key: 'closed', label: 'مغلقة' },
            ]}
            current="verify"
            label="مثال: مسار الملاحظة"
          />
        </>
      ),
      cta: canCreate ? { label: 'سجّل ملاحظة الآن', to: '/observations?new=1' } : { label: 'افتح الملاحظات', to: '/observations' },
    },
    {
      id: 'telegram',
      icon: Send,
      title: 'كيف أربط تليجرام',
      steps: [
        <>افتح «حسابي وتليجرام» من القائمة الجانبية أو من قائمة اسمك أعلى الشاشة.</>,
        <>اضغط «إنشاء رابط الربط» ثم «فتح تليجرام» — أو امسح رمز QR بجوالك.</>,
        <>في تليجرام اضغط «ابدأ» (Start). يصلك ترحيب ويظهر في البطاقة «مربوط».</>,
        <>
          من البوت استخدم الأزرار: «مهامي»، «المتأخرة»، «ملاحظاتي»، «مهمة جديدة» — أو الأوامر <bdi dir="ltr" className="ref">/tasks</bdi>،{' '}
          <bdi dir="ltr" className="ref">/overdue</bdi>، <bdi dir="ltr" className="ref">/new</bdi>، <bdi dir="ltr" className="ref">/help</bdi>.
        </>,
        <>يصلك ملخص يومي الساعة 08:00 بتوقيت الرياض. يمكنك اختيار الإشعارات أو إلغاء الربط من الصفحة نفسها.</>,
      ],
      illustration: (
        <>
          <div className="flex flex-wrap gap-2">
            <Badge tone="success">مربوط</Badge>
            <Badge tone="neutral" icon={null}>
              غير مربوط
            </Badge>
          </div>
          <p className="text-sm">رمز الربط صالح لمرة واحدة ولمدة 10 دقائق.</p>
          <p className="text-xs text-muted">اعتماد المخرجات وقرارات الغياب والتحقق من الملاحظات والوقائع التعاقدية تتم من المنصة فقط، لا من تليجرام.</p>
        </>
      ),
      cta: { label: 'اربط تليجرام الآن', to: '/account' },
    },
  ];

  return (
    <div>
      <PageHeader title="دليل سريع" context="خمس خطوات قصيرة لأهم ما تحتاجه في المنصة. كل قسم ينقلك إلى الشاشة المناسبة." />
      <nav aria-label="أقسام الدليل" className="mb-6 flex flex-wrap gap-2">
        {sections.map((s, i) => (
          <a key={s.id} href={`#${s.id}`} className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-3 text-sm font-medium hover:bg-surface-subtle">
            <span className="num text-muted">{i + 1}</span> {s.title}
          </a>
        ))}
      </nav>
      <div className="flex flex-col gap-6">
        {sections.map((s, i) => (
          <GuideSection key={s.id} s={s} n={i + 1} />
        ))}
      </div>
    </div>
  );
}
