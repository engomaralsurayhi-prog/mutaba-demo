import { BookOpen, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { useUser } from '../../lib/auth';

const key = (userId: number) => `mutaba.guideBanner.dismissed.${userId}`;

function readDismissed(userId: number): boolean {
  try {
    return window.localStorage.getItem(key(userId)) === '1';
  } catch {
    return false;
  }
}

/** First visit per user: a dismissible pointer to the quick guide (remembered in localStorage). */
export function GuideBanner() {
  const user = useUser();
  const [hidden, setHidden] = useState(() => readDismissed(user.id));
  if (hidden) return null;
  const dismiss = () => {
    try {
      window.localStorage.setItem(key(user.id), '1');
    } catch {
      /* storage unavailable — hide for this session only */
    }
    setHidden(true);
  };
  return (
    <div role="region" aria-label="مرحباً بك" className="mb-4 flex flex-wrap items-center gap-3 rounded-md border border-primary/30 bg-primary-soft px-4 py-3">
      <BookOpen className="size-5 shrink-0 text-primary" aria-hidden />
      <p className="min-w-0 flex-1 text-sm font-medium text-primary">جديد على المنصة؟ ابدأ بالدليل السريع — خمس خطوات قصيرة تشرح أهم ما تحتاجه.</p>
      <Link
        to="/guide"
        onClick={dismiss}
        className="inline-flex h-10 items-center rounded-md border border-primary bg-primary px-4 text-sm font-medium text-white hover:bg-primary-hover"
      >
        افتح الدليل السريع
      </Link>
      <button type="button" onClick={dismiss} aria-label="إخفاء التنبيه" title="إخفاء التنبيه" className="inline-flex size-10 items-center justify-center rounded-md text-primary hover:bg-surface">
        <X className="size-5" aria-hidden />
      </button>
    </div>
  );
}
