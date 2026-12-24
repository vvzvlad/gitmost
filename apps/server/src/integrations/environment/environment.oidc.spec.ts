import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { EnvironmentVariables } from './environment.validation';
import { EnvironmentService } from './environment.service';

describe('EnvironmentVariables: OIDC validation', () => {
  const base = {
    DATABASE_URL: 'postgres://user:pass@localhost:5432/docmost',
    REDIS_URL: 'redis://localhost:6379',
    APP_SECRET: 'x'.repeat(32),
  };
  const props = (extra: Record<string, unknown>) =>
    validateSync(plainToInstance(EnvironmentVariables, { ...base, ...extra })).map(
      (e) => e.property,
    );

  it('accepts a config without OIDC variables', () => {
    expect(props({})).toEqual([]);
  });

  it('requires issuer, client id and secret once OIDC is enabled', () => {
    expect(props({ OIDC_ENABLED: 'true' })).toEqual(
      expect.arrayContaining(['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET']),
    );
    expect(
      props({
        OIDC_ENABLED: 'true',
        OIDC_ISSUER: 'https://idp.example.com',
        OIDC_CLIENT_ID: 'id',
        OIDC_CLIENT_SECRET: 'secret',
      }),
    ).toEqual([]);
  });

  it('rejects a non-URL issuer and a non-boolean flag', () => {
    expect(
      props({
        OIDC_ENABLED: 'true',
        OIDC_ISSUER: 'not a url',
        OIDC_CLIENT_ID: 'id',
        OIDC_CLIENT_SECRET: 's',
      }),
    ).toContain('OIDC_ISSUER');
    expect(props({ OIDC_ALLOW_SIGNUP: 'yes' })).toContain('OIDC_ALLOW_SIGNUP');
  });

  it('accepts only post or basic as client auth method', () => {
    expect(props({ OIDC_CLIENT_AUTH_METHOD: 'basic' })).toEqual([]);
    expect(props({ OIDC_CLIENT_AUTH_METHOD: 'jwt' })).toContain('OIDC_CLIENT_AUTH_METHOD');
  });

  it('requires a groups claim when a group is configured', () => {
    expect(props({ OIDC_ADMIN_GROUP: 'admins' })).toContain('OIDC_GROUPS_CLAIM');
    expect(props({ OIDC_ADMIN_GROUP: 'admins', OIDC_GROUPS_CLAIM: 'groups' })).toEqual([]);
  });
});

describe('EnvironmentService: OIDC getters', () => {
  const service = (env: Record<string, string>) =>
    new EnvironmentService({ get: (k: string, d?: string) => env[k] ?? d } as any);

  it('uses the documented defaults', () => {
    const s = service({});
    expect(s.isOidcEnabled()).toBe(false);
    expect(s.getOidcDisplayName()).toBe('SSO');
    expect(s.getOidcScopes()).toBe('openid email profile');
    expect(s.isOidcSignupAllowed()).toBe(false);
    expect(s.isOidcVerifiedEmailRequired()).toBe(true);
    expect(s.isOidcPasswordLoginDisabled()).toBe(false);
    expect(s.getOidcGroupsClaim()).toBe('');
    expect(s.getOidcClientAuthMethod()).toBe('post');
  });

  it('reads the client authentication method', () => {
    expect(service({ OIDC_CLIENT_AUTH_METHOD: 'basic' }).getOidcClientAuthMethod()).toBe('basic');
    expect(service({ OIDC_CLIENT_AUTH_METHOD: 'POST' }).getOidcClientAuthMethod()).toBe('post');
  });

  it('reads configured values', () => {
    const s = service({
      OIDC_ENABLED: 'TRUE',
      OIDC_REQUIRE_VERIFIED_EMAIL: 'false',
      OIDC_DISPLAY_NAME: ' Corp ',
      OIDC_SCOPES: 'openid email',
    });
    expect(s.isOidcEnabled()).toBe(true);
    expect(s.isOidcVerifiedEmailRequired()).toBe(false);
    expect(s.getOidcDisplayName()).toBe('Corp');
    expect(s.getOidcScopes()).toBe('openid email');
  });
});
