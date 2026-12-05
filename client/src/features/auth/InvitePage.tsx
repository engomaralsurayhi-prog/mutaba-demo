import { CheckCircle2, ShieldCheck } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import type { SessionUser } from '@shared/domain';
import { Button, ErrorState, Field, FormError, Input, LoadingRegion, Skeleton, fieldError } from '../../components/ui';
import { apiSend } from '../../lib/api';
import { useAuth } from '../../lib/auth';

/**
 * Accepting an invitation: link an authenticator app, choose a password. The token arrives in the URL
 * fragment (#…), which the browser never sends to any server; it is removed from the address bar at once.
 */
export function InvitePage() {
  const navigate = useNavigate();
  const { signedIn } = useAuth();
  const [token] = useState(() => {
    const t = window.location.hash.slice(1);
    if (t) window.history.replaceState(null, '', window.location.pathname);
    return t;
  });
  const [info, setInfo] = useState<{ name: string; username: string; expires_at: string } | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [setup, setSetup] = useState<{ otpauth: string; secret: string } | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!token) {
      setLoadError(new Error('رابط الدعوة ناقص — افتح الرابط كما وصلك من مدير المنصة'));
      return;
    }
    apiSend<{ name: string; username: string; expires_at: string }>('POST', '/auth/invite/inspect', { token }).then(setInfo, setLoadError);
  }, [token]);

  useEffect(() => {
    if (!setup) return;
    let alive = true;
    QRCode.toDataURL(setup.otpauth, { margin: 1, width: 208 }).then((v) => alive && setQr(v), () => alive && setQr(null));
    return () => {
      alive = false;
    };
  }, [setup]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      setSetup(await apiSend<{ otpauth: string; secret: string }>('POST', '/auth/invite/start', { token }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const mismatch = confirm.length > 0 && confirm !== password;
  const complete = async (e: FormEvent) => {
    e.preventDefault();
    if (mismatch) return;
    setBusy(true);
    setError(null);
    try {
      const u = await apiSend<SessionUser>('POST', '/auth/invite/complete', { token, password, code });
      signedIn(u);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err);
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-lg border border-border bg-surface">
        <header className="flex items-center gap-3 border-b border-border px-6 py-5">
          <img src="/logo.svg" alt="" aria-hidden className="size-11 shrink-0" />
          <div>
            <h1 className="text-lg font-semibold">تفعيل حسابك في منصة «متابعة»</h1>
            <p className="text-sm text-muted">دعوة شخصية لمرة واحدة</p>
          </div>
        </header>
        <div className="space-y-4 px-6 py-5">
          {loadError ? <ErrorState error={loadError} /> : null}
          {!info && !loadError && (
            <LoadingRegion>
              <Skeleton className="h-24" />
            </LoadingRegion>
          )}
          {info && (
            <>
              <p className="text-sm">
                مرحباً <b>{info.name}</b> — حسابك: <span dir="ltr" className="ref">{info.username}</span>
              </p>
              <FormError error={error} />
              {!setup ? (
                <div className="space-y-3">
                  <ol className="list-decimal space-y-1 pe-5 text-sm text-muted">
                    <li>ثبّت تطبيق مصادقة على جوالك، مثل Microsoft Authenticator أو Google Authenticator.</li>
                    <li>امسح الرمز الذي سيظهر لك.</li>
                    <li>اختر كلمة مرور، واكتب الرمز الذي يظهر في التطبيق.</li>
                  </ol>
                  <Button variant="primary" className="w-full" onClick={start} disabled={busy} icon={<ShieldCheck className="size-4" aria-hidden />}>
                    ابدأ
                  </Button>
                </div>
              ) : (
                <form onSubmit={complete} className="space-y-3" noValidate>
                  <div className="flex flex-col items-center gap-2 rounded-md border border-border p-3">
                    {qr ? <img src={qr} alt="رمز QR لربط تطبيق المصادقة" width={208} height={208} /> : <Skeleton className="size-52" />}
                    <p className="text-xs text-muted">لا تستطيع المسح؟ أدخل هذا المفتاح يدوياً في التطبيق:</p>
                    <code dir="ltr" className="select-all break-all rounded-sm bg-surface-subtle px-2 py-1 text-xs">
                      {setup.secret.match(/.{1,4}/g)?.join(' ')}
                    </code>
                  </div>
                  <Field label="كلمة المرور" required hint="12 حرفاً على الأقل. عبارة طويلة تتذكرها أفضل من كلمة معقدة قصيرة." error={fieldError(error, 'password')}>
                    {(id, d) => <Input id={id} aria-describedby={d} type="password" dir="ltr" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
                  </Field>
                  <Field label="تأكيد كلمة المرور" required error={mismatch ? 'كلمتا المرور غير متطابقتين' : null}>
                    {(id, d) => <Input id={id} aria-describedby={d} type="password" dir="ltr" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
                  </Field>
                  <Field label="رمز التطبيق" required hint="الرمز المكوّن من 6 أرقام الظاهر الآن في التطبيق" error={fieldError(error, 'code')}>
                    {(id, d) => (
                      <Input
                        id={id}
                        aria-describedby={d}
                        dir="ltr"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        className="num tracking-[0.4em]"
                        value={code}
                        onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      />
                    )}
                  </Field>
                  <Button type="submit" variant="primary" className="w-full" disabled={busy || password.length < 12 || mismatch || code.length !== 6} icon={<CheckCircle2 className="size-4" aria-hidden />}>
                    {busy ? 'جارٍ التفعيل…' : 'تفعيل الحساب والدخول'}
                  </Button>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  );
}
