import { useMutation } from '@tanstack/react-query';
import { ArrowUpLeft, MessageCircleQuestion, SendHorizontal, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import type { AssistantResponse } from '@shared/types';
import { apiSend } from '../lib/api';
import { IconButton, cx, trapFocus } from './ui';

/**
 * «اسأل متابعة» — side panel for the rule-based assistant. Answers come from the server's scoped
 * queries only; the panel never computes or invents anything. Links open the real records.
 */

const STARTERS = ['وش المتأخر عليّ؟', 'ما الذي يستحق هذا الأسبوع؟', 'مخرجات بانتظار الاعتماد', 'الغياب بانتظار المراجعة', 'ملخص وضعي'];

type Msg = { role: 'user'; text: string } | { role: 'bot'; data: AssistantResponse };

const TONE: Record<string, string> = {
  danger: 'text-danger',
  warning: 'text-warning',
  neutral: 'text-muted',
};

export function AssistantButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-3 text-sm font-medium text-primary transition-colors transition-quick hover:bg-primary-soft"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="اسأل متابعة"
      >
        <MessageCircleQuestion className="size-5" aria-hidden />
        <span className="max-[900px]:sr-only">اسأل متابعة</span>
      </button>
      {open && <AssistantPanel onClose={() => setOpen(false)} />}
    </>
  );
}

function AssistantPanel({ onClose }: { onClose: () => void }) {
  const [messages, setMessages] = useState<Msg[]>([
    {
      role: 'bot',
      data: {
        answer: 'مرحباً، أنا مساعد «متابعة». أجيب من بيانات المنصة مباشرة وضمن صلاحياتك فقط، ولا أنفّذ أي إجراء. اكتب سؤالك أو اختر واحداً:',
        groups: [],
        suggestions: STARTERS,
      },
    },
  ]);
  const [text, setText] = useState('');
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const end = useRef<HTMLDivElement>(null);

  const ask = useMutation({
    mutationFn: (question: string) => apiSend<AssistantResponse>('POST', '/assistant', { question }),
    onSuccess: (data) => setMessages((m) => [...m, { role: 'bot', data }]),
    onError: () =>
      setMessages((m) => [...m, { role: 'bot', data: { answer: 'تعذر الوصول إلى المساعد. حاول مرة أخرى.', groups: [], suggestions: [] } }]),
  });

  const send = (q: string) => {
    const question = q.trim();
    if (!question || ask.isPending) return;
    setMessages((m) => [...m, { role: 'user', text: question }]);
    setText('');
    ask.mutate(question);
  };

  useEffect(() => {
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab' && panel.current) trapFocus(panel.current, e);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [messages, ask.isPending]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    send(text);
  };

  return (
    <div className="fixed inset-0 z-50" role="presentation">
      <div className="absolute inset-0 bg-text/20" onClick={onClose} aria-hidden />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="assistant-title"
        className="absolute inset-y-0 left-0 flex w-[min(440px,100vw)] flex-col bg-surface shadow-[8px_0_24px_rgb(16_24_16/12%)]"
      >
        <div className="flex items-center gap-3 border-b border-border px-5 py-4">
          <span className="flex size-9 items-center justify-center rounded-md bg-primary-soft text-primary" aria-hidden>
            <MessageCircleQuestion className="size-5" />
          </span>
          <div className="flex-1">
            <h2 id="assistant-title" className="text-base font-semibold">
              اسأل متابعة
            </h2>
            <p className="text-xs text-muted">إجابات من بيانات المنصة ضمن صلاحياتك — للقراءة فقط</p>
          </div>
          <IconButton label="إغلاق المساعد" onClick={onClose}>
            <X className="size-5" aria-hidden />
          </IconButton>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4" aria-live="polite">
          {messages.map((m, i) =>
            m.role === 'user' ? (
              <div key={i} className="flex justify-start">
                <p className="max-w-[85%] rounded-lg rounded-tr-sm bg-primary px-3 py-2 text-sm text-white">{m.text}</p>
              </div>
            ) : (
              <BotMessage key={i} data={m.data} onAsk={send} onNavigate={onClose} />
            ),
          )}
          {ask.isPending && <p className="text-sm text-muted">يبحث في بيانات المنصة…</p>}
          <div ref={end} />
        </div>

        <form onSubmit={onSubmit} className="flex items-center gap-2 border-t border-border px-4 py-3">
          <label htmlFor="assistant-input" className="sr-only">
            سؤالك
          </label>
          <input
            id="assistant-input"
            ref={input}
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={300}
            placeholder="مثال: وش المتأخر عليّ في موقع X؟"
            className="h-10 flex-1 rounded-md border border-border bg-surface px-3 text-sm focus:border-primary"
          />
          <button
            type="submit"
            disabled={!text.trim() || ask.isPending}
            className="inline-flex size-10 items-center justify-center rounded-md bg-primary text-white transition-colors transition-quick hover:bg-primary-hover disabled:opacity-50"
            aria-label="إرسال السؤال"
            title="إرسال"
          >
            <SendHorizontal className="size-5 -scale-x-100" aria-hidden />
          </button>
        </form>
      </div>
    </div>
  );
}

function BotMessage({ data, onAsk, onNavigate }: { data: AssistantResponse; onAsk: (q: string) => void; onNavigate: () => void }) {
  return (
    <div className="space-y-3">
      <p className="whitespace-pre-line rounded-lg rounded-tl-sm bg-surface-subtle px-3 py-2 text-sm">{data.answer}</p>
      {data.groups.map((g) => (
        <section key={g.title} className="rounded-md border border-border">
          <header className="flex items-center justify-between gap-2 border-b border-border bg-surface-subtle px-3 py-2">
            <h3 className="text-sm font-semibold">
              {g.title} <span className="num text-muted">({g.count})</span>
            </h3>
            <Link to={g.link} onClick={onNavigate} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
              فتح القائمة <ArrowUpLeft className="size-3.5" aria-hidden />
            </Link>
          </header>
          <ul className="divide-y divide-border">
            {g.items.map((it, idx) => (
              <li key={`${it.ref}-${idx}`}>
                <Link to={it.link} onClick={onNavigate} className="block px-3 py-2 hover:bg-surface-subtle">
                  <span className="flex items-baseline gap-2">
                    <span className="ref shrink-0 text-xs text-muted">{it.ref}</span>
                    <span className="line-clamp-2 text-sm font-medium">{it.title}</span>
                  </span>
                  <span className={cx('mt-0.5 block text-xs', TONE[it.tone])}>{it.meta}</span>
                </Link>
              </li>
            ))}
          </ul>
          {g.count > g.items.length && (
            <p className="border-t border-border px-3 py-1.5 text-xs text-muted">
              تظهر <span className="num">{g.items.length}</span> من <span className="num">{g.count}</span> — افتح القائمة لرؤية الكل.
            </p>
          )}
        </section>
      ))}
      {data.suggestions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {data.suggestions.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => onAsk(s)}
              className="rounded-pill border border-border px-3 py-1 text-xs text-primary hover:bg-primary-soft"
            >
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
