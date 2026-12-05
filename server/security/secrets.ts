import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { authMode, sessionSecret } from '../auth/session';

/**
 * Keys for data at rest (security review H4).
 *
 * Production: every key comes from the environment, which the hosting platform fills from its secrets vault
 * (KMS/HSM). The server refuses to start if one is missing, and never writes a key to disk.
 * Demo: keys are derived from the local session secret so the demo runs with no setup.
 */
export const REQUIRED_PRODUCTION_SECRETS = ['MUTABA_SECRET', 'MUTABA_NID_KEY', 'MUTABA_FILE_KEY', 'MUTABA_BACKUP_KEY', 'MUTABA_AUDIT_KEY'] as const;

/** Names of required secrets that are missing or too short (values are never returned or logged). */
export function missingProductionSecrets(): string[] {
  return REQUIRED_PRODUCTION_SECRETS.filter((k) => (process.env[k] ?? '').trim().length < 32);
}

/** A 256-bit key for one purpose. Different purposes never share a key, even when derived from one secret. */
export function dataKey(envName: 'MUTABA_FILE_KEY' | 'MUTABA_BACKUP_KEY' | 'MUTABA_AUDIT_KEY'): Buffer {
  const material = process.env[envName]?.trim();
  if (!material && authMode() === 'production') throw new Error(`${envName} is required in production mode`);
  return Buffer.from(hkdfSync('sha256', material || sessionSecret(), 'mutaba-v1', envName, 32));
}

/** A key for a narrower purpose, derived from one of the vault keys (e.g. TOTP secrets from the file key). */
export function subKey(envName: 'MUTABA_FILE_KEY', purpose: string): Buffer {
  return Buffer.from(hkdfSync('sha256', dataKey(envName), 'mutaba-sub-v1', purpose, 32));
}

const MAGIC = Buffer.from('MTBE1');
const IV = 12;
const TAG = 16;

/**
 * AES-256-GCM. `context` (e.g. the stored file name) is bound as associated data: a ciphertext moved to
 * another record fails to decrypt instead of being served there.
 */
export function encrypt(key: Buffer, plain: Buffer, context: string): Buffer {
  const iv = randomBytes(IV);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(context));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), body]);
}

export function decrypt(key: Buffer, sealed: Buffer, context: string): Buffer {
  if (!isEncrypted(sealed)) throw new Error('not an encrypted payload');
  const iv = sealed.subarray(MAGIC.length, MAGIC.length + IV);
  const tag = sealed.subarray(MAGIC.length + IV, MAGIC.length + IV + TAG);
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAAD(Buffer.from(context));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(sealed.subarray(MAGIC.length + IV + TAG)), d.final()]);
}

export function isEncrypted(b: Buffer): boolean {
  return b.length > MAGIC.length + IV + TAG && b.subarray(0, MAGIC.length).equals(MAGIC);
}
