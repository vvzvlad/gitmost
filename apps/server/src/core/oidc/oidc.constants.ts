// Name of the short-lived cookie that carries state, nonce and the PKCE
// verifier between /login and /callback. No colon: RFC 6265 forbids it in a
// cookie name and some proxies drop such cookies.
export const OIDC_STATE_COOKIE = 'oidc_state';
export const OIDC_COOKIE_PATH = '/api/sso/oidc';
export const OIDC_STATE_TTL_MS = 10 * 60 * 1000;

export const OIDC_PROVIDER_TYPE = 'oidc';
// Marks the auth_providers row as owned by the environment configuration.
export const OIDC_PROVIDER_SOURCE = 'env';

// Query parameter of the login page that carries an error code from the callback.
export const OIDC_ERROR_PARAM = 'sso_error';

export type OidcErrorCode =
  | 'not_configured'
  | 'provider_error'
  | 'invalid_state'
  | 'login_failed'
  | 'missing_email'
  | 'email_not_verified'
  | 'email_domain_not_allowed'
  | 'signup_disabled'
  | 'user_disabled'
  | 'account_conflict';

export class OidcLoginError extends Error {
  readonly cause?: unknown;

  constructor(
    readonly code: OidcErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message);
    this.name = 'OidcLoginError';
    this.cause = options?.cause;
  }
}

// Injection token under which OidcService offers the public-page sync to the
// workspace module without an import cycle.
export const OIDC_PROVIDER_SYNC = 'OIDC_PROVIDER_SYNC';
