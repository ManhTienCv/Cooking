import crypto from 'node:crypto';
import { env } from '../env.js';
import { pool } from '../db/pool.js';

/** Short-lived Admin Bearer fallback TTL (8 hours) for cross-domain browsers blocking 3rd-party cookies */
const ADMIN_TOKEN_TTL_MS = 8 * 60 * 60 * 1000;

/** Server-side revoked JTI set: jti -> exp timestamp (auto-pruned) */
const revokedJtis = new Map<string, number>();
/** Per-admin minimum valid issued-at timestamp (updated on password reset) */
const revokedBeforeByAdmin = new Map<number, number>();
/** Short-lived cache of admin password hash fingerprints to avoid hitting DB on every request */
const passwordFpCache = new Map<number, { fp: string; expiresAt: number }>();
const PASSWORD_FP_CACHE_MS = 30_000;

function computePasswordFingerprint(passwordHash: string): string {
  return crypto
    .createHmac('sha256', env.sessionSecret)
    .update(`admin-pfp:${passwordHash}`)
    .digest('base64url')
    .slice(0, 16);
}

function pruneRevokedJtis(): void {
  const now = Date.now();
  for (const [jti, exp] of revokedJtis) {
    if (exp <= now) revokedJtis.delete(jti);
  }
}

export interface AdminTokenPayload {
  adminId: number;
  jti: string;
  iat: number;
  exp: number;
  pfp?: string;
}

export function createAdminToken(adminId: number, passwordHash?: string): string {
  const now = Date.now();
  const body: AdminTokenPayload = {
    adminId,
    jti: crypto.randomBytes(12).toString('base64url'),
    iat: now,
    exp: now + ADMIN_TOKEN_TTL_MS,
    ...(passwordHash ? { pfp: computePasswordFingerprint(passwordHash) } : {}),
  };
  const payload = Buffer.from(JSON.stringify(body)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', env.sessionSecret)
    .update(payload)
    .digest('base64url');

  return `${payload}.${signature}`;
}

function parseSignedAdminToken(token: string): AdminTokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payloadStr, signature] = parts;
    if (!payloadStr || !signature) return null;

    const expectedSig = crypto
      .createHmac('sha256', env.sessionSecret)
      .update(payloadStr)
      .digest('base64url');

    if (
      signature.length !== expectedSig.length ||
      !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSig))
    ) {
      return null;
    }

    const json = JSON.parse(Buffer.from(payloadStr, 'base64url').toString('utf8')) as Partial<AdminTokenPayload>;
    if (typeof json.adminId !== 'number' || typeof json.exp !== 'number') {
      return null;
    }
    if (Date.now() > json.exp) {
      return null;
    }

    const iat = typeof json.iat === 'number' ? json.iat : 0;
    const jti = typeof json.jti === 'string' ? json.jti : '';

    pruneRevokedJtis();
    if (jti && revokedJtis.has(jti)) {
      return null;
    }

    const minIat = revokedBeforeByAdmin.get(json.adminId);
    if (minIat && iat < minIat) {
      return null;
    }

    return {
      adminId: json.adminId,
      jti,
      iat,
      exp: json.exp,
      pfp: typeof json.pfp === 'string' ? json.pfp : undefined,
    };
  } catch {
    return null;
  }
}

export function verifyAdminToken(token: string): number | null {
  return parseSignedAdminToken(token)?.adminId ?? null;
}

/**
 * Verifies signed Admin token AND confirms the admin still exists and their password
 * hash has not been rotated since token issuance (survives server restarts).
 */
export async function verifyAdminTokenStrict(token: string): Promise<number | null> {
  const parsed = parseSignedAdminToken(token);
  if (!parsed) return null;

  // Reject legacy tokens without password fingerprint / jti
  if (!parsed.jti || !parsed.pfp) return null;

  const now = Date.now();
  const cached = passwordFpCache.get(parsed.adminId);
  if (cached && cached.expiresAt > now) {
    return cached.fp === parsed.pfp ? parsed.adminId : null;
  }

  try {
    const res = await pool.query<{ password_hash: string }>(
      'SELECT "MatKhau" AS password_hash FROM quantrivien WHERE "MaAD" = $1 LIMIT 1',
      [parsed.adminId]
    );
    const hash = res.rows[0]?.password_hash;
    if (!hash) return null;
    const currentFp = computePasswordFingerprint(hash);
    passwordFpCache.set(parsed.adminId, { fp: currentFp, expiresAt: now + PASSWORD_FP_CACHE_MS });
    return currentFp === parsed.pfp ? parsed.adminId : null;
  } catch {
    return null;
  }
}

export function revokeAdminToken(token: string | undefined | null): void {
  if (!token) return;
  const parsed = parseSignedAdminToken(token);
  if (!parsed) return;
  pruneRevokedJtis();
  if (parsed.jti) {
    revokedJtis.set(parsed.jti, parsed.exp);
  }
}

export function revokeAllAdminTokens(adminId: number): void {
  revokedBeforeByAdmin.set(adminId, Date.now());
  passwordFpCache.delete(adminId);
}
