import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

/** Hashes a password as "scrypt$N$r$p$salt$hash" (base64), suitable for .env. */
export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

export function verifyPassword(password, stored) {
  const [kind, N, r, p, salt, hash] = String(stored ?? '').split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = scryptSync(String(password), Buffer.from(salt, 'base64'), expected.length, { N: Number(N), r: Number(r), p: Number(p) });
  return timingSafeEqual(actual, expected);
}

/** In-memory admin sessions (a restart logs you out, which is fine for one admin). */
export function createSessions({ now, ttlMs = 12 * 60 * 60 * 1000 }) {
  const sessions = new Map(); // token -> expiry time
  return {
    create() {
      const token = randomBytes(32).toString('base64url');
      sessions.set(token, now() + ttlMs);
      return token;
    },
    isValid(token) {
      const expiry = token && sessions.get(token);
      if (!expiry) return false;
      if (expiry <= now()) { sessions.delete(token); return false; }
      return true;
    },
    end(token) {
      sessions.delete(token);
    },
  };
}
