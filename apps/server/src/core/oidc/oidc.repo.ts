import { Injectable } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { sql } from 'kysely';
import { KyselyDB, KyselyTransaction } from '@docmost/db/types/kysely.types';
import { AuthProvider } from '@docmost/db/types/entity.types';
import { dbOrTx, executeTx } from '@docmost/db/utils';
import { OIDC_PROVIDER_SOURCE, OIDC_PROVIDER_TYPE } from './oidc.constants';

/** Queries on auth_providers / auth_accounts used by the OIDC login. */
@Injectable()
export class OidcRepo {
  constructor(@InjectKysely() private readonly db: KyselyDB) {}

  /** The provider row that the environment configuration owns, if any. */
  async findEnvProvider(
    workspaceId: string,
    trx?: KyselyTransaction,
  ): Promise<AuthProvider | undefined> {
    return dbOrTx(this.db, trx)
      .selectFrom('authProviders')
      .selectAll()
      .where('workspaceId', '=', workspaceId)
      .where('type', '=', OIDC_PROVIDER_TYPE)
      .where('deletedAt', 'is', null)
      .where(sql<boolean>`settings->>'source' = ${OIDC_PROVIDER_SOURCE}`)
      .executeTakeFirst();
  }

  /**
   * Creates or updates the environment-owned provider row. The client secret is
   * deliberately never written: it stays in the environment. Find and insert
   * run under an advisory lock in one transaction, so two instances (or a boot
   * sync racing a login) cannot create two rows.
   */
  async upsertEnvProvider(
    workspaceId: string,
    values: {
      name: string;
      issuer: string;
      clientId: string;
      allowSignup: boolean;
      isEnabled: boolean;
    },
  ): Promise<AuthProvider> {
    return executeTx(this.db, async (tx) => {
      await sql`select pg_advisory_xact_lock(hashtext(${
        'oidc:provider:' + workspaceId
      }))`.execute(tx);
      const existing = await this.findEnvProvider(workspaceId, tx);
      const row = {
        name: values.name,
        oidcIssuer: values.issuer,
        oidcClientId: values.clientId,
        oidcClientSecret: null,
        allowSignup: values.allowSignup,
        isEnabled: values.isEnabled,
      };
      if (existing) {
        return tx
          .updateTable('authProviders')
          .set({ ...row, updatedAt: new Date() })
          .where('id', '=', existing.id)
          .returningAll()
          .executeTakeFirstOrThrow();
      }
      return tx
        .insertInto('authProviders')
        .values({
          ...row,
          type: OIDC_PROVIDER_TYPE,
          workspaceId,
          // Built in SQL: a bound JSON string would be re-serialised by the driver
          // into a jsonb string, and the `settings->>'source'` lookup would never
          // match (same pattern as WorkspaceRepo).
          settings: sql`jsonb_build_object('source', ${sql.lit(OIDC_PROVIDER_SOURCE)})` as any,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    });
  }

  /**
   * Records whether this feature switched `enforce_sso` on, so that it only
   * switches it off again in that case and never overrides an admin's choice.
   */
  async setEnforceSsoByEnv(providerId: string, value: boolean): Promise<void> {
    await this.db
      .updateTable('authProviders')
      .set({
        settings: sql`coalesce(settings, '{}'::jsonb) || jsonb_build_object('enforceSsoByEnv', ${sql.lit(value)})` as any,
        updatedAt: new Date(),
      })
      .where('id', '=', providerId)
      .execute();
  }

  /** The user id linked to (provider, sub), if any. */
  async findLinkedUserId(
    providerId: string,
    providerUserId: string,
    workspaceId: string,
  ): Promise<string | undefined> {
    const row = await this.db
      .selectFrom('authAccounts')
      .select('userId')
      .where('authProviderId', '=', providerId)
      .where('providerUserId', '=', providerUserId)
      .where('workspaceId', '=', workspaceId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();
    return row?.userId;
  }

  /** The `sub` a user is already linked with at this provider, if any. */
  async findLinkedSubject(
    providerId: string,
    userId: string,
    trx?: KyselyTransaction,
  ): Promise<string | undefined> {
    const row = await dbOrTx(this.db, trx)
      .selectFrom('authAccounts')
      .select('providerUserId')
      .where('authProviderId', '=', providerId)
      .where('userId', '=', userId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();
    return row?.providerUserId;
  }

  /**
   * Links a user to (provider, sub). The schema has no unique index on
   * (provider, sub), so uniqueness is enforced here: an advisory lock on that
   * pair serialises concurrent first logins, and an existing link to another
   * user is refused. Re-linking the same user is a no-op.
   * Returns false when (provider, sub) already belongs to a different user.
   */
  async linkAccount(
    params: {
      providerId: string;
      providerUserId: string;
      userId: string;
      workspaceId: string;
    },
    trx?: KyselyTransaction,
  ): Promise<boolean> {
    return executeTx(
      this.db,
      async (tx) => {
        await sql`select pg_advisory_xact_lock(hashtext(${
          'oidc:' + params.providerId + ':' + params.providerUserId
        }))`.execute(tx);

        const existing = await tx
          .selectFrom('authAccounts')
          .select('userId')
          .where('authProviderId', '=', params.providerId)
          .where('providerUserId', '=', params.providerUserId)
          .where('deletedAt', 'is', null)
          .executeTakeFirst();
        if (existing) return existing.userId === params.userId;

        await tx
          .insertInto('authAccounts')
          .values({
            authProviderId: params.providerId,
            providerUserId: params.providerUserId,
            userId: params.userId,
            workspaceId: params.workspaceId,
          })
          .execute();
        return true;
      },
      trx,
    );
  }
}
