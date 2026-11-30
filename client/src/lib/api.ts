export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: { field?: string } & Record<string, unknown>,
  ) {
    super(message);
  }
  get isPermission(): boolean {
    return this.status === 401 || this.status === 403;
  }
  get isNotFound(): boolean {
    return this.status === 404;
  }
}

async function handle<T>(res: Response): Promise<T> {
  if (res.ok) {
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }
  let message = 'تعذر الاتصال بالخادم';
  let details: ApiError['details'];
  try {
    const body = (await res.json()) as { error?: string; details?: ApiError['details'] };
    if (body.error) message = body.error;
    details = body.details;
  } catch {
    /* non-JSON error */
  }
  if (res.status === 401) window.dispatchEvent(new CustomEvent('mutaba:unauthorized'));
  throw new ApiError(res.status, message, details);
}

export async function apiGet<T>(path: string, params?: Record<string, string | number | undefined | null>): Promise<T> {
  const qs = params ? toQuery(params) : '';
  let res: Response;
  try {
    res = await fetch(`/api${path}${qs ? `?${qs}` : ''}`, { credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'تعذر الاتصال بالخادم — تحقق من الشبكة');
  }
  return handle<T>(res);
}

export async function apiSend<T>(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'تعذر الاتصال بالخادم — تحقق من الشبكة');
  }
  return handle<T>(res);
}

export function uploadFile(
  file: File,
  meta: { record_type: string; record_id: number; stage?: string },
  onProgress?: (pct: number) => void,
): Promise<{ id: number; filename: string; size: number }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/attachments');
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      let body: { error?: string } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as { id: number; filename: string; size: number });
      else reject(new ApiError(xhr.status, body.error ?? 'تعذر رفع الملف'));
    };
    xhr.onerror = () => reject(new ApiError(0, 'تعذر رفع الملف — تحقق من الاتصال'));
    const fd = new FormData();
    fd.append('record_type', meta.record_type);
    fd.append('record_id', String(meta.record_id));
    if (meta.stage) fd.append('stage', meta.stage);
    fd.append('file', file);
    xhr.send(fd);
  });
}

export function toQuery(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  return sp.toString();
}

export function csvUrl(path: string, params: Record<string, string | number | undefined | null>): string {
  const qs = toQuery({ ...params, format: 'csv', page: undefined, pageSize: undefined });
  return `/api${path}?${qs}`;
}

export interface ListResponse<T> {
  total: number;
  page: number;
  pageSize: number;
  rows: T[];
}
