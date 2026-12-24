import { sql } from 'kysely';
import { OidcRepo } from '../../src/core/oidc/oidc.repo';
import { OidcService } from '../../src/core/oidc/oidc.service';
import { getTestDb, destroyTestDb, createWorkspace, createUser } from './db';

/**
 * OidcRepo against a real Postgres: the properties that matter here (one
 * provider row under concurrency, one owner per (provider, sub), settings
 * merging) are only observable with real transactions and advisory locks.
 */
describe('OidcRepo (real Postgres)', () => {
  const db = getTestDb();
  const repo = new OidcRepo(db as any);
  const values = {
    name: 'Example SSO',
    issuer: 'https://idp.example.com',
    clientId: 'client',
    allowSignup: false,
    isEnabled: true,
  };

  afterAll(async () => {
    await destroyTestDb();
  });

  it('creates one env provider row even when called concurrently, and never stores a secret', async () => {
    const ws = await createWorkspace(db);
    const rows = await Promise.all(
      Array.from({ length: 6 }, () => repo.upsertEnvProvider(ws.id, values)),
    );
    expect(new Set(rows.map((r) => r.id)).size).toBe(1);
    const all = await db
      .selectFrom('authProviders')
      .selectAll()
      .where('workspaceId', '=', ws.id)
      .execute();
    expect(all).toHaveLength(1);
    expect(all[0].oidcClientSecret).toBeNull();
    expect(all[0].type).toBe('oidc');
  });

  it('updates the existing row and finds it again', async () => {
    const ws = await createWorkspace(db);
    const first = await repo.upsertEnvProvider(ws.id, values);
    const second = await repo.upsertEnvProvider(ws.id, { ...values, name: 'Renamed', isEnabled: false });
    expect(second.id).toBe(first.id);
    expect((await repo.findEnvProvider(ws.id))?.name).toBe('Renamed');
    expect((await repo.findEnvProvider(ws.id))?.isEnabled).toBe(false);
  });

  it('keeps the source marker when the enforce_sso flag is merged into settings', async () => {
    const ws = await createWorkspace(db);
    const provider = await repo.upsertEnvProvider(ws.id, values);
    await repo.setEnforceSsoByEnv(provider.id, true);
    const found = await repo.findEnvProvider(ws.id);
    expect(found?.settings).toMatchObject({ source: 'env', enforceSsoByEnv: true });
  });

  const settingsOf = async (providerId: string) =>
    (
      await sql<{ type: string; source: string | null; enforce: string | null }>`
        select jsonb_typeof(settings) as type,
               settings->>'source' as source,
               settings->>'enforceSsoByEnv' as enforce
        from auth_providers where id = ${providerId}`.execute(db)
    ).rows[0];

  it('stores settings as a jsonb object, and a second sync reuses the row', async () => {
    const ws = await createWorkspace(db);
    const first = await repo.upsertEnvProvider(ws.id, values);
    const second = await repo.upsertEnvProvider(ws.id, values);
    expect(second.id).toBe(first.id);
    expect(await settingsOf(first.id)).toEqual({ type: 'object', source: 'env', enforce: null });
    const count = await sql<{ n: number }>`
      select count(*)::int as n from auth_providers where workspace_id = ${ws.id}`.execute(db);
    expect(count.rows[0].n).toBe(1);
  });

  it('sets and clears the enforce_sso marker without losing the source', async () => {
    const ws = await createWorkspace(db);
    const provider = await repo.upsertEnvProvider(ws.id, values);
    await repo.setEnforceSsoByEnv(provider.id, true);
    expect(await settingsOf(provider.id)).toEqual({ type: 'object', source: 'env', enforce: 'true' });
    await repo.setEnforceSsoByEnv(provider.id, false);
    expect(await settingsOf(provider.id)).toEqual({ type: 'object', source: 'env', enforce: 'false' });
    expect((await repo.findEnvProvider(ws.id))?.id).toBe(provider.id);
  });

  it('releases enforce_sso after a restart without OIDC_DISABLE_PASSWORD_LOGIN, but not a UI-set value', async () => {
    const ws = await createWorkspace(db);
    const workspaceRepo = {
      updateWorkspace: async (v: { enforceSso: boolean }, id: string) => {
        await db.updateTable('workspaces').set({ enforceSso: v.enforceSso }).where('id', '=', id).execute();
      },
    };
    const current = async () =>
      db.selectFrom('workspaces').selectAll().where('id', '=', ws.id).executeTakeFirstOrThrow();
    const boot = (disablePassword: boolean) => {
      const env = {
        isOidcPasswordLoginDisabled: () => disablePassword,
        getOidcDisplayName: () => 'Example SSO',
        getOidcIssuer: () => 'https://idp.example.com',
        getOidcClientId: () => 'client',
        isOidcSignupAllowed: () => false,
      };
      return new OidcService(env as any, repo, null, workspaceRepo as any, null, null, null, null, null);
    };

    await boot(true).ensureProvider((await current()) as any);
    expect((await current()).enforceSso).toBe(true);
    // restart with the variable removed: this feature set it, so it releases it
    await boot(false).ensureProvider((await current()) as any);
    expect((await current()).enforceSso).toBe(false);
    // an admin sets it in the UI; a restart must not override it
    await workspaceRepo.updateWorkspace({ enforceSso: true }, ws.id);
    await boot(false).ensureProvider((await current()) as any);
    expect((await current()).enforceSso).toBe(true);
  });

  it('links (provider, sub) to exactly one user, also under concurrency', async () => {
    const ws = await createWorkspace(db);
    const provider = await repo.upsertEnvProvider(ws.id, values);
    const a = await createUser(db, ws.id);
    const b = await createUser(db, ws.id);
    const link = (userId: string) =>
      repo.linkAccount({ providerId: provider.id, providerUserId: 'sub-1', userId, workspaceId: ws.id });

    const results = await Promise.all([link(a.id), link(b.id)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const winner = results[0] ? a.id : b.id;
    expect(await repo.findLinkedUserId(provider.id, 'sub-1', ws.id)).toBe(winner);
    expect(await repo.findLinkedSubject(provider.id, winner)).toBe('sub-1');
    // re-linking the same user is a no-op that still succeeds
    expect(await link(winner)).toBe(true);
    const rows = await db.selectFrom('authAccounts').selectAll().where('authProviderId', '=', provider.id).execute();
    expect(rows).toHaveLength(1);
  });
});
