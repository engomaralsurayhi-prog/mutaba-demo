import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Link2, Send, TriangleAlert, Unlink } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { ActionDialog, type ActionSpec } from '../../components/ActionDialog';
import { Badge } from '../../components/StatusBadge';
import { useToast } from '../../components/Toast';
import { Button, Card, ErrorState, LoadingRegion, PageHeader, Skeleton } from '../../components/ui';
import { apiGet, apiSend } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';

type PrefKey = 'notify_assign' | 'notify_digest' | 'notify_reviews' | 'notify_replies';

interface TelegramStatus {
  configured: boolean;
  bot_username: string | null;
  linked: { tg_username: string | null; tg_first_name: string | null; linked_at: string } | null;
  prefs: Record<PrefKey, number>;
  pending_until: string | null;
}

interface LinkCode {
  code: string;
  expires_at: string;
}

const PREFS: { key: PrefKey; label: string; hint: string }[] = [
  { key: 'notify_assign', label: 'الإسناد والتحويل', hint: 'مهمة أو ملاحظة أُسندت إليك' },
  { key: 'notify_replies', label: 'الردود والإغلاق', hint: 'رد أو إغلاق على معاملة أنشأتها أو تتابعها' },
  { key: 'notify_reviews', label: 'المراجعة والاعتماد', hint: 'مخرج مستلم أو بانتظار اعتمادك — رابط فقط' },
  { key: 'notify_digest', label: 'الملخص اليومي', hint: 'الساعة 08:00 بتوقيت الرياض: المتأخر والمستحق خلال يومين' },
];

const STATUS_KEY = ['telegram-status'];

function timeHHmm(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function AccountPage() {
  return (
    <>
      <PageHeader title="حسابي وتليجرام" context="اربط حسابك بتليجرام لتصلك مهامك وتنبيهاتك، واختر الإشعارات التي تريدها." />
      <TelegramCard />
    </>
  );
}

function TelegramCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const [pending, setPending] = useState<LinkCode | null>(null);
  const [expired, setExpired] = useState(false);
  const [confirm, setConfirm] = useState<ActionSpec | null>(null);

  const status = useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => apiGet<TelegramStatus>('/telegram/status'),
    // Poll while a code is waiting so the card flips to "linked" on its own.
    refetchInterval: pending && !expired ? 3000 : false,
  });
  const d = status.data;

  const createCode = useMutation({
    mutationFn: () => apiSend<LinkCode>('POST', '/telegram/link-code'),
    onSuccess: (v) => {
      setPending(v);
      setExpired(false);
    },
    onError: (e) => toast('error', e instanceof Error ? e.message : 'تعذر إنشاء رابط الربط'),
  });

  const savePref = useMutation({
    mutationFn: (v: { key: PrefKey; value: boolean }) => apiSend('PATCH', '/telegram/prefs', { [v.key]: v.value }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: STATUS_KEY });
      toast('success', 'تم حفظ إعدادات الإشعارات');
    },
    onError: (e) => toast('error', e instanceof Error ? e.message : 'تعذر حفظ الإعداد'),
  });

  // The code expires after 10 minutes: stop polling and offer a new one.
  useEffect(() => {
    if (!pending) return;
    const ms = Date.parse(pending.expires_at) - Date.now();
    if (ms <= 0) {
      setExpired(true);
      return;
    }
    const t = setTimeout(() => setExpired(true), ms);
    return () => clearTimeout(t);
  }, [pending]);

  useEffect(() => {
    if (d?.linked && pending) {
      setPending(null);
      toast('success', 'تم ربط حساب تليجرام');
    }
  }, [d?.linked, pending, toast]);

  if (status.isPending) {
    return (
      <Card title="ربط تليجرام" className="max-w-3xl">
        <LoadingRegion>
          <div className="space-y-3 p-5">
            <Skeleton className="h-5 w-64" />
            <Skeleton className="h-10 w-40" />
          </div>
        </LoadingRegion>
      </Card>
    );
  }
  if (status.isError || !d) {
    return (
      <Card title="ربط تليجرام" className="max-w-3xl">
        <ErrorState error={status.error} onRetry={() => void status.refetch()} compact />
      </Card>
    );
  }

  const deepLink = pending && d.bot_username ? `https://t.me/${d.bot_username}?start=${pending.code}` : null;
  const askUnlink = () =>
    setConfirm({
      title: 'إلغاء ربط تليجرام',
      confirmLabel: 'إلغاء الربط',
      variant: 'danger',
      summary: 'لن تصلك المهام والتنبيهات على تليجرام بعد الآن، ويمكنك الربط مجدداً في أي وقت.',
      fields: [],
      submit: () => apiSend('DELETE', '/telegram/link'),
      successMessage: 'تم إلغاء ربط تليجرام',
    });

  return (
    <Card
      title="ربط تليجرام"
      className="max-w-3xl"
      actions={d.linked ? <Badge tone="success" icon={CheckCircle2}>مربوط</Badge> : <Badge tone="neutral" icon={Unlink}>غير مربوط</Badge>}
    >
      <div className="space-y-5 p-5">
        {!d.configured && (
          <p role="status" className="flex items-start gap-2 rounded-md border border-warning bg-warning-soft p-3 text-sm text-warning">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            بوت تليجرام غير مُعدّ بعد — راجع مدير المنصة
          </p>
        )}

        {d.linked && (
          <>
            <dl className="grid gap-3 sm:grid-cols-2">
              <div>
                <dt className="text-xs text-muted">حساب تليجرام</dt>
                <dd className="mt-0.5 text-sm font-semibold">
                  {d.linked.tg_first_name || 'مستخدم تليجرام'}
                  {d.linked.tg_username && (
                    <bdi dir="ltr" className="ms-2 font-normal text-muted">
                      @{d.linked.tg_username}
                    </bdi>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">تاريخ الربط</dt>
                <dd className="num mt-0.5 text-sm">{fmtDateTime(d.linked.linked_at)}</dd>
              </div>
            </dl>

            <fieldset>
              <legend className="mb-2 text-sm font-semibold">الإشعارات على تليجرام</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {PREFS.map((p) => (
                  <label key={p.key} className="flex min-h-14 cursor-pointer items-start gap-3 rounded-sm border border-border px-3 py-2.5 hover:bg-surface-subtle">
                    <input
                      type="checkbox"
                      className="mt-1 size-4 accent-[var(--color-primary)]"
                      checked={!!d.prefs[p.key]}
                      disabled={savePref.isPending}
                      onChange={(e) => savePref.mutate({ key: p.key, value: e.target.checked })}
                    />
                    <span>
                      <span className="block text-sm font-medium">{p.label}</span>
                      <span className="block text-xs text-muted">{p.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <p className="text-xs text-muted">اعتماد المخرجات وقرارات الغياب والوقائع التعاقدية تتم من المنصة فقط، ولا تتاح عبر تليجرام.</p>

            <div className="border-t border-border pt-4">
              <Button variant="danger-outline" icon={<Unlink className="size-4" aria-hidden />} onClick={askUnlink}>
                إلغاء الربط
              </Button>
            </div>
          </>
        )}

        {d.configured && !d.linked && !pending && (
          <div className="space-y-3">
            <p className="text-sm">اربط حسابك ببوت المنصة لتصلك المهام المسندة إليك والتنبيهات، ولتحدّث مهامك من تليجرام.</p>
            <Button variant="primary" icon={<Link2 className="size-4" aria-hidden />} onClick={() => createCode.mutate()} loading={createCode.isPending}>
              إنشاء رابط الربط
            </Button>
          </div>
        )}

        {pending && !d.linked && (
          <div className="rounded-md border border-border bg-surface-subtle p-4">
            {expired ? (
              <div className="space-y-3" role="status">
                <p className="text-sm font-medium">انتهت صلاحية رمز الربط.</p>
                <Button variant="primary" icon={<Link2 className="size-4" aria-hidden />} onClick={() => createCode.mutate()} loading={createCode.isPending}>
                  إنشاء رابط جديد
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-start gap-6">
                <div className="min-w-0 flex-1 space-y-3 text-sm">
                  <p>افتح الرابط من تطبيق تليجرام على جوالك أو حاسوبك لإتمام الربط:</p>
                  {deepLink && (
                    <a
                      className="inline-flex h-10 items-center gap-2 rounded-md border border-primary bg-primary px-4 font-medium text-white hover:bg-primary-hover"
                      href={deepLink}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <Send className="size-4" aria-hidden />
                      فتح تليجرام
                    </a>
                  )}
                  <p>
                    أو أرسل للبوت{d.bot_username && <bdi dir="ltr"> @{d.bot_username}</bdi>} الرسالة:{' '}
                    <bdi dir="ltr" className="ref rounded-sm bg-surface px-1.5 py-0.5 font-semibold select-all">
                      /start {pending.code}
                    </bdi>
                  </p>
                  <p className="text-xs text-muted">
                    الرمز صالح لمرة واحدة وينتهي الساعة <span className="num">{timeHHmm(pending.expires_at)}</span>. تتحدث هذه البطاقة تلقائياً بعد الربط.
                  </p>
                </div>
                {deepLink && <LinkQr url={deepLink} />}
              </div>
            )}
          </div>
        )}
      </div>
      <ActionDialog spec={confirm} onClose={() => setConfirm(null)} />
    </Card>
  );
}

function LinkQr({ url }: { url: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(url, { margin: 1, width: 192 })
      .then((v) => alive && setSrc(v))
      .catch(() => alive && setSrc(null));
    return () => {
      alive = false;
    };
  }, [url]);
  if (!src) return null;
  return <img src={src} alt="رمز QR لفتح رابط الربط في تليجرام" className="size-48 shrink-0 rounded-sm border border-border bg-white p-2" />;
}
