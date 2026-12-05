import { KeyRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { SessionUser } from '@shared/domain';
import { Button, Field, FormError, Input } from '../../components/ui';
import { apiSend } from '../../lib/api';
import { useAuth } from '../../lib/auth';

/** Invitation accounts: account name + password + the authenticator app's 6-digit code. */
export function PasswordForm({ onDone }: { onDone: () => void }) {
  const { signedIn } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const u = await apiSend<SessionUser>('POST', '/auth/password', { username, password, code });
      setPassword('');
      signedIn(u);
      onDone();
    } catch (err) {
      setError(err);
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <FormError error={error} />
      <Field label="اسم الحساب" required>
        {(id, d) => <Input id={id} aria-describedby={d} dir="ltr" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />}
      </Field>
      <Field label="كلمة المرور" required>
        {(id, d) => <Input id={id} aria-describedby={d} type="password" dir="ltr" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}
      </Field>
      <Field label="رمز تطبيق المصادقة" required hint="الرمز المكوّن من 6 أرقام في تطبيق المصادقة على جوالك">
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
            required
          />
        )}
      </Field>
      <Button type="submit" variant="primary" className="w-full" disabled={busy || !username || !password || code.length !== 6} icon={<KeyRound className="size-4" aria-hidden />}>
        {busy ? 'جارٍ التحقق…' : 'دخول'}
      </Button>
    </form>
  );
}
