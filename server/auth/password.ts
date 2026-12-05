import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

/**
 * Password hashing with scrypt (OWASP Password Storage Cheat Sheet: N=2^17, r=8, p=1).
 * Stored as "scrypt$N$r$p$salt$hash" so the parameters can be raised later without breaking old hashes.
 */
const N = 2 ** 17;
const R = 8;
const P = 1;
const LEN = 32;
const MAXMEM = 256 * 1024 * 1024;

function derive(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, LEN, { N: n, r, p, maxmem: MAXMEM }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, N, R, P);
  return ['scrypt', N, R, P, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const key = await derive(password, Buffer.from(salt, 'base64'), Number(n), Number(r), Number(p));
  const expected = Buffer.from(hash, 'base64');
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** A hash to compare against when the account does not exist, so the response time reveals nothing. */
let dummy: Promise<string> | null = null;
export function dummyHash(): Promise<string> {
  dummy ??= hashPassword(randomBytes(16).toString('hex'));
  return dummy;
}

/**
 * Policy (NIST SP 800-63B: length over composition rules): 12–128 characters, not the account name,
 * not a single repeated character, not a well-known password. Returns an Arabic reason, or null if accepted.
 */
const COMMON = ['123456789012', 'password1234', 'qwertyuiop12', 'abcdefghijkl', '111111111111', 'password@123', 'admin1234567', 'p@ssw0rd1234'];
export function passwordProblem(password: string, username: string): string | null {
  if (password.length < 12) return 'كلمة المرور يجب ألا تقل عن 12 حرفاً';
  if (password.length > 128) return 'كلمة المرور أطول من المسموح';
  if (/^(.)\1+$/.test(password)) return 'كلمة المرور ضعيفة: حرف واحد مكرر';
  if (username && password.toLowerCase().includes(username.toLowerCase())) return 'كلمة المرور يجب ألا تحتوي اسم الحساب';
  if (COMMON.includes(password.toLowerCase())) return 'كلمة المرور شائعة ويسهل تخمينها';
  return null;
}
