import { connect } from 'node:net';
import { authMode } from '../auth/session';

/**
 * Malware scanning of uploads (security review M2) through a ClamAV daemon (clamd), using its INSTREAM
 * command over TCP. Configure MUTABA_CLAMAV_HOST (and MUTABA_CLAMAV_PORT, default 3310).
 *
 * Fail closed: in production an upload is refused when no scanner is configured or the scanner does not
 * answer. In demo mode, without a scanner, files are accepted and marked "skipped".
 */
export type ScanResult = { status: 'clean' } | { status: 'infected'; signature: string } | { status: 'skipped' } | { status: 'unavailable' };

export function scannerConfigured(): boolean {
  return !!process.env.MUTABA_CLAMAV_HOST?.trim();
}

export async function scanUpload(data: Buffer): Promise<ScanResult> {
  if (!scannerConfigured()) return authMode() === 'production' ? { status: 'unavailable' } : { status: 'skipped' };
  try {
    return await clamdInstream(process.env.MUTABA_CLAMAV_HOST!.trim(), Number(process.env.MUTABA_CLAMAV_PORT) || 3310, data);
  } catch {
    return { status: 'unavailable' };
  }
}

const CHUNK = 64 * 1024;

export function clamdInstream(host: string, port: number, data: Buffer, timeoutMs = 30_000): Promise<ScanResult> {
  return new Promise((resolve, reject) => {
    const sock = connect({ host, port });
    const reply: Buffer[] = [];
    sock.setTimeout(timeoutMs, () => sock.destroy(new Error('clamd timeout')));
    sock.on('error', reject);
    sock.on('data', (d) => reply.push(d));
    sock.on('close', () => {
      const text = Buffer.concat(reply).toString('utf8').replace(/\0/g, '').trim();
      // Replies: "stream: OK" · "stream: <signature> FOUND" · "... ERROR"
      if (/:\s*OK$/.test(text)) return resolve({ status: 'clean' });
      const found = /:\s*(.+)\s+FOUND$/.exec(text);
      if (found) return resolve({ status: 'infected', signature: found[1]! });
      reject(new Error('clamd error'));
    });
    sock.on('connect', () => {
      sock.write('zINSTREAM\0');
      for (let i = 0; i < data.length; i += CHUNK) {
        const part = data.subarray(i, i + CHUNK);
        const len = Buffer.alloc(4);
        len.writeUInt32BE(part.length);
        sock.write(len);
        sock.write(part);
      }
      sock.end(Buffer.alloc(4)); // zero-length chunk ends the stream
    });
  });
}
