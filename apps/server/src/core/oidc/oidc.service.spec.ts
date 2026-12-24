import { OidcService, OidcIdentity } from './oidc.service';
import { OidcLoginError } from './oidc.constants';
import { sealStatePayload } from './oidc.util';
import { UserRole } from '../../common/helpers/types/permission';

const lib = {
  randomPKCECodeVerifier: jest.fn(() => 'verifier'),
  randomState: jest.fn(() => 'state-1'),
  randomNonce: jest.fn(() => 'nonce-1'),
  calculatePKCECodeChallenge: jest.fn(async () => 'challenge'),
  buildAuthorizationUrl: jest.fn(
    (_c: unknown, p: Record<string, string>) =>
      new URL('https://idp.example.com/auth?' + new URLSearchParams(p)),
  ),
  discovery: jest.fn(async (..._args: any[]): Promise<any> => ({ discovered: true })),
  authorizationCodeGrant: jest.fn(),
  fetchUserInfo: jest.fn(),
  allowInsecureRequests: jest.fn(),
  ClientSecretBasic: jest.fn((secret: string) => ({ basic: secret })),
};
jest.mock('./oidc-client.loader', () => ({
  loadOpenIdClient: async () => lib,
}));
// The signup transaction body runs against fakes, without a database.
jest.mock('@docmost/db/utils', () => ({
  executeTx: async (_db: unknown, cb: (trx: unknown) => unknown) => cb({}),
}));

const SECRET = 's'.repeat(32);
const workspace: any = { id: 'ws1', enforceSso: false, defaultRole: 'member' };
const provider: any = { id: 'prov1', name: 'Example SSO' };

function makeEnv(overrides: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    isOidcEnabled: true,
    getOidcIssuer: 'https://idp.example.com',
    getOidcClientId: 'client',
    getOidcClientSecret: 'secret',
    getOidcDisplayName: 'Example SSO',
    getOidcClientAuthMethod: 'post',
    getOidcScopes: 'openid email profile',
    isOidcSignupAllowed: false,
    isOidcVerifiedEmailRequired: true,
    getOidcGroupsClaim: '',
    getOidcAdminGroup: '',
    getOidcMemberGroup: '',
    isOidcPasswordLoginDisabled: false,
    getAppUrl: 'https://wiki.example.com',
    getAppSecret: SECRET,
    ...overrides,
  };
  return Object.fromEntries(
    Object.entries(values).map(([k, v]) => [k, jest.fn(() => v)]),
  ) as any;
}

function build(envOverrides: Record<string, unknown> = {}) {
  const env = makeEnv(envOverrides);
  const oidcRepo = {
    findEnvProvider: jest.fn(async (..._args: any[]): Promise<any> => undefined),
    upsertEnvProvider: jest.fn(async (..._args: any[]) => provider),
    findLinkedUserId: jest.fn(async (..._args: any[]): Promise<string> => undefined),
    findLinkedSubject: jest.fn(async (..._args: any[]): Promise<string> => undefined),
    linkAccount: jest.fn(async (..._args: any[]) => true),
    setEnforceSsoByEnv: jest.fn(),
  };
  const userRepo = {
    findById: jest.fn(async (..._args: any[]): Promise<any> => undefined),
    findByEmail: jest.fn(async (..._args: any[]): Promise<any> => undefined),
    insertUser: jest.fn(async (u: any) => ({
      id: 'new-user',
      workspaceId: u.workspaceId,
      email: u.email,
      name: u.name,
    })),
    updateLastLogin: jest.fn(),
    updateUser: jest.fn(),
  };
  const workspaceRepo = {
    findFirst: jest.fn(async (..._args: any[]): Promise<any> => undefined),
    findById: jest.fn(async (..._args: any[]): Promise<any> => workspace),
    updateWorkspace: jest.fn(),
  };
  const workspaceService = { addUserToWorkspace: jest.fn() };
  const groupUserRepo = { addUserToDefaultGroup: jest.fn() };
  const sessionService = {
    createSessionAndToken: jest.fn(async (..._args: any[]) => 'jwt-token'),
  };
  const audit = { log: jest.fn() };
  const service = new OidcService(
    env,
    oidcRepo as any,
    userRepo as any,
    workspaceRepo as any,
    workspaceService as any,
    groupUserRepo as any,
    sessionService as any,
    {} as any,
    audit as any,
  );
  return {
    service,
    env,
    oidcRepo,
    userRepo,
    workspaceRepo,
    workspaceService,
    groupUserRepo,
    sessionService,
    audit,
  };
}

const identity = (over: Partial<OidcIdentity> = {}): OidcIdentity => ({
  sub: 'sub-1',
  email: 'Jane@Example.com',
  emailVerified: true,
  name: 'Jane',
  groups: [],
  ...over,
});

const expectCode = async (p: Promise<unknown>, code: string) => {
  const err = await p.then(
    () => null,
    (e) => e,
  );
  expect(err).toBeInstanceOf(OidcLoginError);
  expect(err.code).toBe(code);
};

beforeEach(() => jest.clearAllMocks());

describe('OidcService.resolveUser', () => {
  it('a) returns the user linked to (provider, sub)', async () => {
    const t = build();
    t.oidcRepo.findLinkedUserId.mockResolvedValue('u1');
    t.userRepo.findById.mockResolvedValue({ id: 'u1' });
    const user = await t.service.resolveUser(workspace, provider, identity());
    expect(user.id).toBe('u1');
    expect(t.userRepo.findByEmail).not.toHaveBeenCalled();
  });

  it('a) rejects a linked user that is deactivated or deleted', async () => {
    const t = build();
    t.oidcRepo.findLinkedUserId.mockResolvedValue('u1');
    t.userRepo.findById.mockResolvedValue({ id: 'u1', deactivatedAt: new Date() });
    await expectCode(t.service.resolveUser(workspace, provider, identity()), 'user_disabled');
    t.userRepo.findById.mockResolvedValue({ id: 'u1', deletedAt: new Date() });
    await expectCode(t.service.resolveUser(workspace, provider, identity()), 'user_disabled');
  });

  it('a) fails loudly when the linked user row is gone', async () => {
    const t = build();
    t.oidcRepo.findLinkedUserId.mockResolvedValue('u1');
    t.userRepo.findById.mockResolvedValue(undefined);
    await expectCode(t.service.resolveUser(workspace, provider, identity()), 'login_failed');
  });

  it('b) links an existing user by verified e-mail', async () => {
    const t = build();
    t.userRepo.findByEmail.mockResolvedValue({ id: 'u2' });
    const user = await t.service.resolveUser(workspace, provider, identity());
    expect(user.id).toBe('u2');
    expect(t.userRepo.findByEmail).toHaveBeenCalledWith('Jane@Example.com', 'ws1');
    expect(t.oidcRepo.linkAccount).toHaveBeenCalledWith({
      providerId: 'prov1',
      providerUserId: 'sub-1',
      userId: 'u2',
      workspaceId: 'ws1',
    });
  });

  it('b) refuses an unverified e-mail unless verification is switched off', async () => {
    const t = build();
    t.userRepo.findByEmail.mockResolvedValue({ id: 'u2' });
    await expectCode(
      t.service.resolveUser(workspace, provider, identity({ emailVerified: false })),
      'email_not_verified',
    );
    expect(t.oidcRepo.linkAccount).not.toHaveBeenCalled();

    const relaxed = build({ isOidcVerifiedEmailRequired: false });
    relaxed.userRepo.findByEmail.mockResolvedValue({ id: 'u2' });
    const user = await relaxed.service.resolveUser(
      workspace,
      provider,
      identity({ emailVerified: false }),
    );
    expect(user.id).toBe('u2');
  });

  it('b) refuses a missing e-mail claim', async () => {
    const t = build();
    await expectCode(
      t.service.resolveUser(workspace, provider, identity({ email: undefined })),
      'missing_email',
    );
  });

  it('b) rejects a disabled user matched by e-mail', async () => {
    const t = build();
    t.userRepo.findByEmail.mockResolvedValue({ id: 'u2', deletedAt: new Date() });
    await expectCode(t.service.resolveUser(workspace, provider, identity()), 'user_disabled');
  });

  it('b) refuses when the user is linked to another subject or the subject to another user', async () => {
    const t = build();
    t.userRepo.findByEmail.mockResolvedValue({ id: 'u2' });
    t.oidcRepo.findLinkedSubject.mockResolvedValue('other-sub');
    await expectCode(t.service.resolveUser(workspace, provider, identity()), 'account_conflict');

    t.oidcRepo.findLinkedSubject.mockResolvedValue(undefined);
    t.oidcRepo.linkAccount.mockResolvedValue(false);
    await expectCode(t.service.resolveUser(workspace, provider, identity()), 'account_conflict');
  });

  it('c) creates a member and links it when signup is allowed', async () => {
    const t = build({ isOidcSignupAllowed: true });
    const user = await t.service.resolveUser(workspace, provider, identity());
    expect(user.id).toBe('new-user');
    expect(user.role).toBe(UserRole.MEMBER);
    const inserted = t.userRepo.insertUser.mock.calls[0][0];
    expect(inserted.email).toBe('Jane@Example.com');
    expect(inserted.password).toMatch(/^[0-9a-f]{64}$/);
    expect(t.workspaceService.addUserToWorkspace).toHaveBeenCalledWith(
      'new-user',
      'ws1',
      UserRole.MEMBER,
      expect.anything(),
    );
    expect(t.groupUserRepo.addUserToDefaultGroup).toHaveBeenCalled();
    expect(t.oidcRepo.linkAccount).toHaveBeenCalled();
    expect(t.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { source: 'oidc' } }),
    );
  });

  it('c) gives a new user the role of the admin group', async () => {
    const t = build({
      isOidcSignupAllowed: true,
      getOidcGroupsClaim: 'groups',
      getOidcAdminGroup: 'wiki-admins',
    });
    const user = await t.service.resolveUser(
      workspace,
      provider,
      identity({ groups: ['wiki-admins'] }),
    );
    expect(user.role).toBe(UserRole.ADMIN);
  });

  it('c) refuses signup for an unverified e-mail', async () => {
    const t = build({ isOidcSignupAllowed: true });
    await expectCode(
      t.service.resolveUser(workspace, provider, identity({ emailVerified: false })),
      'email_not_verified',
    );
    expect(t.userRepo.insertUser).not.toHaveBeenCalled();
  });

  it('c) falls back to the workspace default role, never to owner', async () => {
    const t = build({ isOidcSignupAllowed: true });
    const viewerWs = { ...workspace, defaultRole: 'admin' };
    expect((await t.service.resolveUser(viewerWs, provider, identity())).role).toBe(UserRole.ADMIN);
    const t2 = build({ isOidcSignupAllowed: true });
    const ownerWs = { ...workspace, defaultRole: 'owner' };
    expect((await t2.service.resolveUser(ownerWs, provider, identity())).role).toBe(UserRole.MEMBER);
  });

  it('applies the workspace e-mail domains before creating and before linking', async () => {
    const t = build({ isOidcSignupAllowed: true });
    const ws = { ...workspace, emailDomains: ['corp.example'] };
    await expectCode(t.service.resolveUser(ws, provider, identity()), 'email_domain_not_allowed');
    expect(t.userRepo.insertUser).not.toHaveBeenCalled();
    t.userRepo.findByEmail.mockResolvedValue({ id: 'u1', role: UserRole.MEMBER });
    await expectCode(t.service.resolveUser(ws, provider, identity()), 'email_domain_not_allowed');
    expect(t.oidcRepo.linkAccount).not.toHaveBeenCalled();
    // an allowed domain passes (case-insensitive)
    t.userRepo.findByEmail.mockResolvedValue(undefined);
    const ok = await t.service.resolveUser(ws, provider, identity({ email: 'Jane@Corp.Example' }));
    expect(ok.id).toBe('new-user');
  });

  it('b) never links an owner by an unverified e-mail', async () => {
    const t = build({ isOidcVerifiedEmailRequired: false });
    t.userRepo.findByEmail.mockResolvedValue({ id: 'owner1', role: UserRole.OWNER });
    await expectCode(
      t.service.resolveUser(workspace, provider, identity({ emailVerified: false })),
      'email_not_verified',
    );
    expect(t.oidcRepo.linkAccount).not.toHaveBeenCalled();
    // a verified e-mail still links the owner
    const user = await t.service.resolveUser(workspace, provider, identity());
    expect(user.id).toBe('owner1');
  });

  it('d) refuses an unknown user when signup is off', async () => {
    const t = build();
    await expectCode(t.service.resolveUser(workspace, provider, identity()), 'signup_disabled');
    expect(t.userRepo.insertUser).not.toHaveBeenCalled();
  });
});

describe('OidcService.syncRole', () => {
  const groupsEnv = {
    getOidcGroupsClaim: 'groups',
    getOidcAdminGroup: 'adm',
    getOidcMemberGroup: 'mem',
  };

  it('does nothing without a groups claim', async () => {
    const t = build();
    await t.service.syncRole({ id: 'u', role: 'member' } as any, identity({ groups: ['adm'] }));
    expect(t.userRepo.updateUser).not.toHaveBeenCalled();
  });

  it('promotes and demotes between admin and member and audits it', async () => {
    const t = build(groupsEnv);
    const user: any = { id: 'u', workspaceId: 'ws1', role: 'member' };
    await t.service.syncRole(user, identity({ groups: ['adm'] }));
    expect(t.userRepo.updateUser).toHaveBeenCalledWith({ role: 'admin' }, 'u', 'ws1');
    expect(user.role).toBe('admin');
    await t.service.syncRole(user, identity({ groups: ['mem'] }));
    expect(user.role).toBe('member');
    expect(t.audit.log).toHaveBeenCalledTimes(2);
  });

  it('leaves the role alone without a matching group, and never touches an owner', async () => {
    const t = build(groupsEnv);
    await t.service.syncRole({ id: 'u', role: 'admin' } as any, identity({ groups: ['x'] }));
    await t.service.syncRole({ id: 'o', role: 'owner' } as any, identity({ groups: ['mem'] }));
    expect(t.userRepo.updateUser).not.toHaveBeenCalled();
  });
});

describe('OidcService.startLogin', () => {
  it('builds an S256 PKCE request with state and nonce and seals them', async () => {
    const t = build();
    const { url, stateCookie } = await t.service.startLogin(workspace, '/home');
    const q = new URL(url).searchParams;
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('code_challenge')).toBe('challenge');
    expect(q.get('state')).toBe('state-1');
    expect(q.get('nonce')).toBe('nonce-1');
    expect(q.get('redirect_uri')).toBe('https://wiki.example.com/api/sso/oidc/callback');
    expect(q.get('scope')).toBe('openid email profile');
    expect(stateCookie).not.toContain('verifier');
    expect(stateCookie.split('.')).toHaveLength(2);
  });

  it('refuses when OIDC is disabled', async () => {
    const t = build({ isOidcEnabled: false });
    await expectCode(t.service.startLogin(workspace, '/'), 'not_configured');
  });

  it('wraps discovery failures as provider_error', async () => {
    const t = build();
    lib.discovery.mockRejectedValueOnce(new Error('unreachable'));
    await expectCode(t.service.startLogin(workspace, '/'), 'provider_error');
  });
});

describe('OidcService.completeLogin', () => {
  const cookie = (over: Record<string, unknown> = {}) =>
    sealStatePayload(
      {
        state: 'state-1',
        nonce: 'nonce-1',
        codeVerifier: 'verifier',
        redirect: '/home',
        exp: Date.now() + 60_000,
        ...over,
      },
      SECRET,
    );
  const cb = (q: string) => new URL('https://wiki.example.com/api/sso/oidc/callback?' + q);

  it('fails without the state cookie, with a forged or expired one', async () => {
    const t = build();
    await expectCode(t.service.completeLogin(workspace, cb('state=state-1&code=c'), undefined), 'invalid_state');
    await expectCode(t.service.completeLogin(workspace, cb('state=state-1&code=c'), 'x.y'), 'invalid_state');
    await expectCode(
      t.service.completeLogin(workspace, cb('state=state-1&code=c'), cookie({ exp: 1 })),
      'invalid_state',
    );
    expect(lib.authorizationCodeGrant).not.toHaveBeenCalled();
    expect(t.sessionService.createSessionAndToken).not.toHaveBeenCalled();
  });

  it('fails on a state mismatch before the code is exchanged', async () => {
    const t = build();
    await expectCode(t.service.completeLogin(workspace, cb('state=other&code=c'), cookie()), 'invalid_state');
    await expectCode(t.service.completeLogin(workspace, cb('code=c'), cookie()), 'invalid_state');
    expect(lib.authorizationCodeGrant).not.toHaveBeenCalled();
    expect(t.sessionService.createSessionAndToken).not.toHaveBeenCalled();
  });

  it('reports an error returned by the identity provider', async () => {
    const t = build();
    await expectCode(
      t.service.completeLogin(workspace, cb('error=access_denied&state=state-1'), cookie()),
      'provider_error',
    );
  });

  it('passes state, nonce and the PKCE verifier to the library', async () => {
    const t = build();
    t.oidcRepo.findLinkedUserId.mockResolvedValue('u1');
    t.userRepo.findById.mockResolvedValue({ id: 'u1', workspaceId: 'ws1' });
    lib.authorizationCodeGrant.mockResolvedValue({
      access_token: 'at',
      claims: () => ({ sub: 'sub-1', email: 'jane@example.com', email_verified: true }),
    });
    const res = await t.service.completeLogin(workspace, cb('state=state-1&code=c'), cookie());
    expect(lib.authorizationCodeGrant).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(URL),
      {
        pkceCodeVerifier: 'verifier',
        expectedState: 'state-1',
        expectedNonce: 'nonce-1',
        idTokenExpected: true,
      },
    );
    expect(res).toEqual({ authToken: 'jwt-token', redirect: '/home' });
    expect(t.userRepo.updateLastLogin).toHaveBeenCalledWith('u1', 'ws1');
    expect(t.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'user.login', metadata: { source: 'oidc' } }),
    );
    expect(lib.fetchUserInfo).not.toHaveBeenCalled();
  });

  it('classifies failures by the library error code, not by message text', async () => {
    const t = build();
    const nonceErr = Object.assign(new Error('unexpected JWT claim value encountered'), {
      code: 'OAUTH_JWT_CLAIM_COMPARISON_FAILED',
      cause: { claim: 'nonce' },
    });
    lib.authorizationCodeGrant.mockRejectedValueOnce(nonceErr);
    await expectCode(t.service.completeLogin(workspace, cb('state=state-1&code=c'), cookie()), 'invalid_state');
    // a message that merely mentions "nonce" is not a nonce failure
    lib.authorizationCodeGrant.mockRejectedValueOnce(new Error('invalid_grant: nonce state'));
    await expectCode(t.service.completeLogin(workspace, cb('state=state-1&code=c'), cookie()), 'login_failed');
    expect(t.sessionService.createSessionAndToken).not.toHaveBeenCalled();
  });

  it('strips control characters and caps what the IdP sends in error fields', async () => {
    const t = build();
    const err = await t.service
      .completeLogin(
        workspace,
        cb('state=state-1&error=access_denied&error_description=' + encodeURIComponent('bad\nline\u0000' + 'x'.repeat(500))),
        cookie(),
      )
      .catch((e) => e);
    expect(err.code).toBe('provider_error');
    // eslint-disable-next-line no-control-regex
    expect(err.message).not.toMatch(/[\u0000-\u001f]/);
    expect(err.message.length).toBeLessThan(400);
  });

  it('fills missing claims from UserInfo', async () => {
    const t = build({ isOidcSignupAllowed: true });
    lib.authorizationCodeGrant.mockResolvedValue({
      access_token: 'at',
      claims: () => ({ sub: 'sub-1' }),
    });
    lib.fetchUserInfo.mockResolvedValue({
      sub: 'sub-1',
      email: 'jane@example.com',
      email_verified: true,
    });
    await t.service.completeLogin(workspace, cb('state=state-1&code=c'), cookie());
    expect(lib.fetchUserInfo).toHaveBeenCalledWith(expect.anything(), 'at', 'sub-1');
    expect(t.userRepo.insertUser.mock.calls[0][0].email).toBe('jane@example.com');
  });
});

describe('OidcService.ensureProvider', () => {
  it('writes the provider without the client secret and applies enforce_sso', async () => {
    const t = build({ isOidcPasswordLoginDisabled: true });
    await t.service.ensureProvider(workspace);
    const values = t.oidcRepo.upsertEnvProvider.mock.calls[0][1];
    expect(JSON.stringify(values)).not.toContain('secret');
    expect(values).toMatchObject({ isEnabled: true, name: 'Example SSO' });
    expect(t.workspaceRepo.updateWorkspace).toHaveBeenCalledWith({ enforceSso: true }, 'ws1');
    expect(t.oidcRepo.setEnforceSsoByEnv).toHaveBeenCalledWith('prov1', true);
    // second call is served from the cache
    await t.service.ensureProvider(workspace);
    expect(t.oidcRepo.upsertEnvProvider).toHaveBeenCalledTimes(1);
  });

  it('does not override enforce_sso set in the UI when the variable is unset', async () => {
    const t = build();
    await t.service.ensureProvider({ ...workspace, enforceSso: true });
    expect(t.workspaceRepo.updateWorkspace).not.toHaveBeenCalled();
    expect(t.oidcRepo.setEnforceSsoByEnv).not.toHaveBeenCalled();
  });

  it('releases enforce_sso only when this feature had set it', async () => {
    const t = build();
    t.oidcRepo.upsertEnvProvider.mockResolvedValue({ ...provider, settings: { enforceSsoByEnv: true } });
    await t.service.ensureProvider({ ...workspace, enforceSso: true });
    expect(t.workspaceRepo.updateWorkspace).toHaveBeenCalledWith({ enforceSso: false }, 'ws1');
    expect(t.oidcRepo.setEnforceSsoByEnv).toHaveBeenCalledWith('prov1', false);
  });
});

describe('OidcService.syncForPublicPage', () => {
  it('creates the provider row on a fresh instance and never throws', async () => {
    const t = build();
    await t.service.syncForPublicPage('ws1');
    expect(t.oidcRepo.upsertEnvProvider).toHaveBeenCalledTimes(1);
    t.workspaceRepo.findById.mockRejectedValueOnce(new Error('db down'));
    await expect(t.service.syncForPublicPage('ws2')).resolves.toBeUndefined();
  });

  it('does nothing when OIDC is disabled', async () => {
    const t = build({ isOidcEnabled: false });
    await t.service.syncForPublicPage('ws1');
    expect(t.oidcRepo.upsertEnvProvider).not.toHaveBeenCalled();
  });
});

describe('OidcService boot sync', () => {
  const boot = (t: ReturnType<typeof build>) => (t.service as any).syncOnBoot(1);

  it('syncs the provider of the single workspace when OIDC is enabled', async () => {
    const t = build();
    t.workspaceRepo.findFirst.mockResolvedValue(workspace);
    await boot(t);
    expect(t.oidcRepo.upsertEnvProvider).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a workspace yet', async () => {
    const t = build();
    await boot(t);
    expect(t.oidcRepo.upsertEnvProvider).not.toHaveBeenCalled();
  });

  it('disables the env provider and releases enforce_sso when OIDC is off', async () => {
    const t = build({ isOidcEnabled: false });
    t.workspaceRepo.findFirst.mockResolvedValue({ ...workspace, enforceSso: true });
    t.oidcRepo.findEnvProvider.mockResolvedValue({ ...provider, isEnabled: true, oidcIssuer: 'i', oidcClientId: 'c' });
    await boot(t);
    expect(t.oidcRepo.upsertEnvProvider.mock.calls[0][1]).toMatchObject({ isEnabled: false });
    expect(t.workspaceRepo.updateWorkspace).toHaveBeenCalledWith({ enforceSso: false }, 'ws1');
    expect(t.oidcRepo.setEnforceSsoByEnv).toHaveBeenCalledWith('prov1', false);
  });

  it('leaves an already disabled provider alone', async () => {
    const t = build({ isOidcEnabled: false });
    t.workspaceRepo.findFirst.mockResolvedValue(workspace);
    t.oidcRepo.findEnvProvider.mockResolvedValue({ ...provider, isEnabled: false });
    await boot(t);
    expect(t.oidcRepo.upsertEnvProvider).not.toHaveBeenCalled();
  });
});

describe('OidcService discovery', () => {
  const start = (t: ReturnType<typeof build>) => t.service.startLogin(workspace, '/');

  it('uses client_secret_basic only when configured, post (library default) otherwise', async () => {
    await start(build());
    expect(lib.discovery.mock.calls[0][3]).toBeUndefined();
    await start(build({ getOidcClientAuthMethod: 'basic' }));
    expect(lib.discovery.mock.calls[1][3]).toEqual({ basic: 'secret' });
  });

  it('keeps using the last good configuration when a refresh fails', async () => {
    const t = build();
    await start(t);
    const now = Date.now();
    const spy = jest.spyOn(Date, 'now').mockReturnValue(now + 11 * 60 * 1000);
    lib.discovery.mockRejectedValueOnce(new Error('idp unreachable'));
    await expect(start(t)).resolves.toMatchObject({ url: expect.any(String) });
    spy.mockRestore();
  });
});
