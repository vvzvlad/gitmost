import { createHmac, timingSafeEqual } from 'node:crypto';
import { UserRole } from '../../common/helpers/types/permission';

/**
 * Returns `target` only when it is a same-origin relative path; anything else
 * (absolute URL, protocol-relative `//host`, backslash tricks, control
 * characters) becomes `/`. This is what keeps the post-login redirect from
 * being an open redirect.
 */
export function sanitizeRedirect(target: unknown): string {
  if (typeof target !== 'string' || target.length === 0 || target.length > 2048) {
    return '/';
  }
  if (!target.startsWith('/') || target.startsWith('//')) return '/';
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(target)) return '/';
  try {
    const probe = new URL(target, 'http://relative.invalid');
    if (probe.origin !== 'http://relative.invalid') return '/';
  } catch {
    return '/';
  }
  return target;
}

export interface OidcStatePayload {
  state: string;
  nonce: string;
  codeVerifier: string;
  redirect: string;
  // Expiry as epoch milliseconds.
  exp: number;
}

// The cookie key is derived from APP_SECRET with a purpose label, so the raw
// secret is never used as an HMAC key for this cookie directly.
function deriveKey(secret: string): Buffer {
  return createHmac('sha256', secret).update('oidc-state-cookie-v1').digest();
}

function sign(data: string, secret: string): Buffer {
  return createHmac('sha256', deriveKey(secret)).update(data).digest();
}

/**
 * Makes a value coming from the identity provider safe for log lines and error
 * messages: control characters become spaces and the length is capped.
 */
export function sanitizeForLog(value: unknown, max = 200): string {
  // eslint-disable-next-line no-control-regex
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

/**
 * Classifies a failed code exchange by the error type of openid-client /
 * oauth4webapi (their `code` and the failing claim), not by message text.
 * Only a nonce mismatch is a state problem; everything else is a failed login.
 */
export function tokenErrorCode(err: unknown): 'invalid_state' | 'login_failed' {
  const e = err as { code?: string; cause?: { code?: string; cause?: { claim?: string } } };
  const code = e?.code ?? e?.cause?.code;
  const claim = e?.cause?.cause?.claim ?? (e?.cause as { claim?: string })?.claim;
  return code === 'OAUTH_JWT_CLAIM_COMPARISON_FAILED' && claim === 'nonce'
    ? 'invalid_state'
    : 'login_failed';
}

/** Serialises the payload as `<base64url json>.<base64url hmac>`. */
export function sealStatePayload(payload: OidcStatePayload, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(body, secret).toString('base64url')}`;
}

/** Returns the payload, or null when the value is malformed, forged or expired. */
export function openStatePayload(
  value: string | undefined,
  secret: string,
  now: number = Date.now(),
): OidcStatePayload | null {
  if (!value || typeof value !== 'string') return null;
  const parts = value.split('.');
  if (parts.length !== 2) return null;
  const [body, mac] = parts;
  const given = Buffer.from(mac, 'base64url');
  const expected = sign(body, secret);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (
      typeof payload?.state !== 'string' ||
      typeof payload?.nonce !== 'string' ||
      typeof payload?.codeVerifier !== 'string' ||
      typeof payload?.redirect !== 'string' ||
      typeof payload?.exp !== 'number' ||
      payload.exp < now
    ) {
      return null;
    }
    return payload as OidcStatePayload;
  } catch {
    return null;
  }
}

/** Normalises a groups claim: an array, or one string split on comma/space. */
export function extractGroups(claims: Record<string, unknown>, claim: string): string[] {
  if (!claim) return [];
  const raw = claims?.[claim];
  if (Array.isArray(raw)) {
    return raw.filter((g): g is string => typeof g === 'string' && g.length > 0);
  }
  if (typeof raw === 'string') {
    return raw.split(/[\s,]+/).filter(Boolean);
  }
  return [];
}

/**
 * Maps IdP groups to a workspace role. Returns null when no mapping applies
 * (no groups configured, or the user is in neither group), meaning "leave the
 * role as it is". The admin group wins over the member group.
 */
export function roleFromGroups(
  groups: string[],
  adminGroup: string,
  memberGroup: string,
): UserRole.ADMIN | UserRole.MEMBER | null {
  if (adminGroup && groups.includes(adminGroup)) return UserRole.ADMIN;
  if (memberGroup && groups.includes(memberGroup)) return UserRole.MEMBER;
  return null;
}
