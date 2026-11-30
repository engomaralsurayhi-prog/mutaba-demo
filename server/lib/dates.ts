import type { Period } from '../../shared/domain';

/** Formats a Date as local YYYY-MM-DD. */
export function isoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Clock override used only by the seed to replay historical workflows so that audit
 * timestamps and workflow dates are coherent. `null` = real time.
 */
let clockOverride: Date | null = null;
export function setClock(d: Date | null): void {
  clockOverride = d;
}

function now(): Date {
  return clockOverride ? new Date(clockOverride) : new Date();
}

/** Server "today". Can be pinned with MUTABA_TODAY=YYYY-MM-DD (used by tests). */
export function today(): string {
  if (clockOverride) return isoDate(clockOverride);
  const pinned = process.env.MUTABA_TODAY;
  if (pinned && /^\d{4}-\d{2}-\d{2}$/.test(pinned)) return pinned;
  return isoDate(new Date());
}

export function nowIso(): string {
  return now().toISOString();
}

export function parseIso(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1);
}

export function addDays(iso: string, days: number): string {
  const d = parseIso(iso);
  d.setDate(d.getDate() + days);
  return isoDate(d);
}

export function diffDays(a: string, b: string): number {
  // a - b in whole days
  const ms = parseIso(a).getTime() - parseIso(b).getTime();
  return Math.round(ms / 86_400_000);
}

export function isValidIsoDate(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  return isoDate(parseIso(s)) === s;
}

export interface Range {
  start: string;
  end: string;
}

/** Returns the date range for a period relative to `ref` (today). `all` → null (no restriction). */
export function periodRange(period: Period | undefined, ref: string = today()): Range | null {
  const d = parseIso(ref);
  switch (period) {
    case 'this_week': {
      // Saudi work week starts Sunday.
      const start = new Date(d);
      start.setDate(d.getDate() - d.getDay());
      const end = new Date(start);
      end.setDate(start.getDate() + 6);
      return { start: isoDate(start), end: isoDate(end) };
    }
    case 'this_month': {
      const start = new Date(d.getFullYear(), d.getMonth(), 1);
      const end = new Date(d.getFullYear(), d.getMonth() + 1, 0);
      return { start: isoDate(start), end: isoDate(end) };
    }
    case 'last_month': {
      const start = new Date(d.getFullYear(), d.getMonth() - 1, 1);
      const end = new Date(d.getFullYear(), d.getMonth(), 0);
      return { start: isoDate(start), end: isoDate(end) };
    }
    case 'last_30':
      return { start: addDays(ref, -29), end: ref };
    case 'this_quarter': {
      const q = Math.floor(d.getMonth() / 3);
      const start = new Date(d.getFullYear(), q * 3, 1);
      const end = new Date(d.getFullYear(), q * 3 + 3, 0);
      return { start: isoDate(start), end: isoDate(end) };
    }
    default:
      return null;
  }
}
