import type { Response } from 'express';

/** RFC 4180-ish CSV parser (handles quotes, escaped quotes, CRLF, BOM). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
      continue;
    }
    if (c === '"') inQuotes = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

function escapeCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = String(v);
  // Neutralise spreadsheet formula injection.
  // Also tab and carriage return, which some spreadsheets treat as a formula prefix (OWASP).
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** Escaped single-cell lines (used for report headers). */
export function csvTextLines(lines: string[]): string {
  return lines.map((l) => escapeCell(l)).join('\r\n') + '\r\n';
}

export interface CsvColumn<T> {
  header: string;
  value: (row: T) => unknown;
}

export function toCsv<T>(columns: CsvColumn<T>[], rows: T[], meta: string[] = []): string {
  const lines: string[] = [];
  for (const m of meta) lines.push(escapeCell(m));
  if (meta.length) lines.push('');
  lines.push(columns.map((c) => escapeCell(c.header)).join(','));
  for (const r of rows) lines.push(columns.map((c) => escapeCell(c.value(r))).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

export function sendCsv<T>(res: Response, filename: string, columns: CsvColumn<T>[], rows: T[], meta: string[] = []): void {
  const body = toCsv(columns, rows, meta);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}.csv"; filename*=UTF-8''${encodeURIComponent(filename)}.csv`);
  res.send(body);
}
