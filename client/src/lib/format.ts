/** Gregorian dd/MM/yyyy (Western digits) — docs/DESIGN.md §6. */
export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = iso.slice(0, 10);
  const [y, m, day] = d.split('-');
  if (!y || !m || !day) return iso;
  return `${day}/${m}/${y}`;
}

/** dd/MM/yyyy HH:mm in local time. */
export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** «صباح الخير» before noon Riyadh time, otherwise «مساء الخير». */
export function greeting(now: Date = new Date()): string {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Riyadh' }).format(now));
  return hour >= 4 && hour < 12 ? 'صباح الخير' : 'مساء الخير';
}

/** Arabic day counts with correct singular/dual/plural forms. */
export function daysText(n: number): string {
  if (n === 0) return 'اليوم';
  if (n === 1) return 'يوم واحد';
  if (n === 2) return 'يومان';
  if (n >= 3 && n <= 10) return `${n} أيام`;
  return `${n} يوماً`;
}

export function recordsText(n: number): string {
  if (n === 0) return 'لا توجد سجلات';
  if (n === 1) return 'سجل واحد';
  if (n === 2) return 'سجلان';
  if (n >= 3 && n <= 10) return `${n} سجلات`;
  return `${n} سجلاً`;
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} بايت`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} ك.ب`;
  return `${(bytes / 1024 / 1024).toFixed(1)} م.ب`;
}

export function initials(name: string): string {
  const parts = name
    .replace(/^(م\.|أ\.|د\.)\s*/, '')
    .split(/\s+/)
    .filter((p) => p && p !== 'بن' && p !== 'بنت');
  return (parts[0]?.[0] ?? '') + (parts[parts.length - 1]?.[0] ?? '');
}

export function todayIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDaysIso(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y!, m! - 1, d! + n);
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}
