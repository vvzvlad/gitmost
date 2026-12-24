import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { InjectKysely } from 'nestjs-kysely';
import type { Configuration } from 'openid-client';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { executeTx } from '@docmost/db/utils';
import { AuthProvider, User, Workspace } from '@docmost/db/types/entity.types';
import { UserRepo } from '@docmost/db/repos/user/user.repo';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import { GroupUserRepo } from '@docmost/db/repos/group/group-user.repo';
import { EnvironmentService } from '../../integrations/environment/environment.service';
import { AUDIT_SERVICE, IAuditService } from '../../integrations/audit/audit.service';
import { AuditEvent, AuditResource } from '../../common/events/audit-events';
import { isUserDisabled } from '../../common/helpers';
import { UserRole } from '../../common/helpers/types/permission';
import { validateAllowedEmail } from '../auth/auth.util';
import { SessionService } from '../session/session.service';
import { WorkspaceService } from '../workspace/services/workspace.service';
import { loadOpenIdClient } from './oidc-client.loader';
import { OidcRepo } from './oidc.repo';
import { OIDC_STATE_TTL_MS, OidcLoginError } from './oidc.constants';
import {
  extractGroups,
  openStatePayload,
  roleFromGroups,
  sanitizeForLog,
  sanitizeRedirect,
  sealStatePayload,
  tokenErrorCode,
} from './oidc.util';

/** The identity the IdP vouches for, after merging ID token and UserInfo claims. */
export interface OidcIdentity {
  sub: string;
  email?: string;
  emailVerified?: boolean;
  name?: string;
  groups: string[];
}

const DISCOVERY_TTL_MS = 10 * 60 * 1000;
// After a failed refresh the last good discovery is reused for this long.
const DISCOVERY_RETRY_MS = 60 * 1000;
const SYNC_RETRY_MS = 15_000;
const SYNC_RETRY_MAX = 5;

@Injectable()
export class OidcService implements OnApplicationBootstrap {
  private readonly logger = new Logger(OidcService.name);
  private discovered: { config: Promise<Configuration>; at: number } | null = null;
  private lastGood: Configuration | null = null;
  private providerCache = new Map<string, { key: string; provider: AuthProvider }>();

  constructor(
    private readonly env: EnvironmentService,
    private readonly oidcRepo: OidcRepo,
    private readonly userRepo: UserRepo,
    private readonly workspaceRepo: WorkspaceRepo,
    private readonly workspaceService: WorkspaceService,
    private readonly groupUserRepo: GroupUserRepo,
    private readonly sessionService: SessionService,
    @InjectKysely() private readonly db: KyselyDB,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
  ) {}

  onApplicationBootstrap(): void {
    void this.syncOnBoot(1);
  }

  /**
   * Mirrors the environment into auth_providers / workspaces.enforce_sso for the
   * instance's workspace. Retried a few times because on a fresh database the
   * migrations may not have finished when this first runs.
   */
  private async syncOnBoot(attempt: number): Promise<void> {
    try {
      const workspace = await this.workspaceRepo.findFirst();
      if (!workspace) {
        // No workspace yet; the first login request syncs it.
        return;
      }
      if (this.env.isOidcEnabled()) {
        await this.ensureProvider(workspace);
      } else {
        await this.disableEnvProvider(workspace);
      }
    } catch (err) {
      this.logger.error(
        `OIDC provider sync failed (attempt ${attempt}/${SYNC_RETRY_MAX}): ${(err as Error).message}`,
        (err as Error).stack,
      );
      if (attempt < SYNC_RETRY_MAX) {
        setTimeout(() => void this.syncOnBoot(attempt + 1), SYNC_RETRY_MS).unref();
      }
    }
  }

  /**
   * Called by the public workspace endpoint: on a fresh instance the provider
   * row does not exist yet, so the login button would be missing. Cheap when
   * the row is already cached. Never fails the public page.
   */
  async syncForPublicPage(workspaceId: string): Promise<void> {
    if (!this.env.isOidcEnabled()) return;
    try {
      const workspace = await this.workspaceRepo.findById(workspaceId);
      if (workspace) await this.ensureProvider(workspace);
    } catch (err) {
      this.logger.error(
        `OIDC provider sync failed on the public page: ${sanitizeForLog((err as Error).message)}`,
        (err as Error).stack,
      );
    }
  }

  isEnabled(): boolean {
    return this.env.isOidcEnabled();
  }

  /**
   * Makes sure the provider row exists and matches the environment, and applies
   * OIDC_DISABLE_PASSWORD_LOGIN to `enforce_sso` (see below). The client secret is never
   * stored. Cached per workspace until the relevant configuration changes.
   */
  async ensureProvider(workspace: Workspace): Promise<AuthProvider> {
    const disablePassword = this.env.isOidcPasswordLoginDisabled();
    const key = JSON.stringify([
      this.env.getOidcDisplayName(),
      this.env.getOidcIssuer(),
      this.env.getOidcClientId(),
      this.env.isOidcSignupAllowed(),
      disablePassword,
    ]);
    const cached = this.providerCache.get(workspace.id);
    if (cached?.key === key) return cached.provider;

    const provider = await this.oidcRepo.upsertEnvProvider(workspace.id, {
      name: this.env.getOidcDisplayName(),
      issuer: this.env.getOidcIssuer(),
      clientId: this.env.getOidcClientId(),
      allowSignup: this.env.isOidcSignupAllowed(),
      isEnabled: true,
    });
    // enforce_sso is only ever switched on by the variable and only switched off
    // again when this feature had switched it on; a value an admin set in the
    // UI is never overridden.
    const setByEnv = (provider.settings as unknown as { enforceSsoByEnv?: boolean } | null)?.enforceSsoByEnv === true;
    if (disablePassword && !workspace.enforceSso) {
      await this.workspaceRepo.updateWorkspace({ enforceSso: true }, workspace.id);
      await this.oidcRepo.setEnforceSsoByEnv(provider.id, true);
    } else if (!disablePassword && setByEnv) {
      if (workspace.enforceSso) {
        await this.workspaceRepo.updateWorkspace({ enforceSso: false }, workspace.id);
      }
      await this.oidcRepo.setEnforceSsoByEnv(provider.id, false);
    }
    this.providerCache.set(workspace.id, { key, provider });
    return provider;
  }

  /**
   * OIDC is switched off: disable the provider row this feature created and
   * release enforce_sso, so the password form cannot stay locked out.
   */
  private async disableEnvProvider(workspace: Workspace): Promise<void> {
    const existing = await this.oidcRepo.findEnvProvider(workspace.id);
    if (!existing || !existing.isEnabled) return;
    await this.oidcRepo.upsertEnvProvider(workspace.id, {
      name: existing.name,
      issuer: existing.oidcIssuer,
      clientId: existing.oidcClientId,
      allowSignup: existing.allowSignup,
      isEnabled: false,
    });
    if (workspace.enforceSso) {
      await this.workspaceRepo.updateWorkspace({ enforceSso: false }, workspace.id);
    }
    await this.oidcRepo.setEnforceSsoByEnv(existing.id, false);
    this.logger.warn('OIDC_ENABLED is false: the OIDC provider was disabled and enforce_sso released');
  }

  private redirectUri(): string {
    return `${this.env.getAppUrl()}/api/sso/oidc/callback`;
  }

  private getConfiguration(): Promise<Configuration> {
    const now = Date.now();
    if (this.discovered && now - this.discovered.at < DISCOVERY_TTL_MS) {
      return this.discovered.config;
    }
    const config = (async () => {
      try {
        const lib = await loadOpenIdClient();
        const issuer = new URL(this.env.getOidcIssuer());
        // Plain-http issuers are only meant for local development.
        const insecure = issuer.protocol === 'http:';
        const secret = this.env.getOidcClientSecret();
        // openid-client sends the secret as client_secret_post unless told otherwise.
        const auth =
          this.env.getOidcClientAuthMethod() === 'basic'
            ? lib.ClientSecretBasic(secret)
            : undefined;
        const fresh = await lib.discovery(
          issuer,
          this.env.getOidcClientId(),
          secret,
          auth,
          insecure ? { execute: [lib.allowInsecureRequests] } : undefined,
        );
        this.lastGood = fresh;
        return fresh;
      } catch (err) {
        if (!this.lastGood) throw err;
        // Keep logins working through an IdP outage; retry soon, not in 10 minutes.
        this.logger.warn(
          `OIDC discovery refresh failed, using the last good configuration: ${sanitizeForLog((err as Error).message)}`,
        );
        if (this.discovered) this.discovered.at = Date.now() - DISCOVERY_TTL_MS + DISCOVERY_RETRY_MS;
        return this.lastGood;
      }
    })();
    this.discovered = { config, at: now };
    // A failed first discovery must not stay cached.
    config.catch(() => {
      if (this.discovered?.config === config) this.discovered = null;
    });
    return config;
  }

  /** Step 1: builds the authorization URL and the sealed state cookie value. */
  async startLogin(
    workspace: Workspace,
    redirectParam: unknown,
  ): Promise<{ url: string; stateCookie: string }> {
    if (!this.env.isOidcEnabled()) {
      throw new OidcLoginError('not_configured', 'OIDC login is not enabled');
    }
    try {
      await this.ensureProvider(workspace);
      const lib = await loadOpenIdClient();
      const config = await this.getConfiguration();

      const codeVerifier = lib.randomPKCECodeVerifier();
      const state = lib.randomState();
      const nonce = lib.randomNonce();
      const url = lib.buildAuthorizationUrl(config, {
        redirect_uri: this.redirectUri(),
        scope: this.env.getOidcScopes(),
        code_challenge: await lib.calculatePKCECodeChallenge(codeVerifier),
        code_challenge_method: 'S256',
        state,
        nonce,
      });
      const stateCookie = sealStatePayload(
        {
          state,
          nonce,
          codeVerifier,
          redirect: sanitizeRedirect(redirectParam),
          exp: Date.now() + OIDC_STATE_TTL_MS,
        },
        this.env.getAppSecret(),
      );
      return { url: url.href, stateCookie };
    } catch (err) {
      if (err instanceof OidcLoginError) throw err;
      throw new OidcLoginError(
        'provider_error',
        `Could not start OIDC login: ${sanitizeForLog((err as Error).message)}`,
        { cause: err },
      );
    }
  }

  /**
   * Step 2: validates the callback and returns a session token for the user.
   * `callbackUrl` is built from APP_URL, never from request headers.
   */
  async completeLogin(
    workspace: Workspace,
    callbackUrl: URL,
    stateCookie: string | undefined,
  ): Promise<{ authToken: string; redirect: string }> {
    if (!this.env.isOidcEnabled()) {
      throw new OidcLoginError('not_configured', 'OIDC login is not enabled');
    }
    const payload = openStatePayload(stateCookie, this.env.getAppSecret());
    if (!payload) {
      throw new OidcLoginError(
        'invalid_state',
        'The login state cookie is missing, expired or invalid',
      );
    }
    const idpError = callbackUrl.searchParams.get('error');
    if (idpError) {
      throw new OidcLoginError(
        'provider_error',
        `The identity provider returned an error: ${sanitizeForLog(idpError, 80)} ${sanitizeForLog(callbackUrl.searchParams.get('error_description'))}`.trim(),
      );
    }
    if (callbackUrl.searchParams.get('state') !== payload.state) {
      throw new OidcLoginError('invalid_state', 'The state parameter does not match the login request');
    }

    const provider = await this.ensureProvider(workspace);
    const identity = await this.fetchIdentity(callbackUrl, payload);
    const user = await this.resolveUser(workspace, provider, identity);
    await this.syncRole(user, identity);

    await this.userRepo.updateLastLogin(user.id, workspace.id);
    user.lastLoginAt = new Date();
    this.auditService.log({
      event: AuditEvent.USER_LOGIN,
      resourceType: AuditResource.USER,
      resourceId: user.id,
      metadata: { source: 'oidc' },
    });
    const authToken = await this.sessionService.createSessionAndToken(user);
    return { authToken, redirect: payload.redirect };
  }

  /** Exchanges the code (PKCE) and validates the ID token via openid-client. */
  private async fetchIdentity(
    callbackUrl: URL,
    payload: { state: string; nonce: string; codeVerifier: string },
  ): Promise<OidcIdentity> {
    const lib = await loadOpenIdClient();
    const config = await this.getConfiguration();

    let tokens: Awaited<ReturnType<typeof lib.authorizationCodeGrant>>;
    try {
      tokens = await lib.authorizationCodeGrant(config, callbackUrl, {
        pkceCodeVerifier: payload.codeVerifier,
        expectedState: payload.state,
        expectedNonce: payload.nonce,
        idTokenExpected: true,
      });
    } catch (err) {
      throw new OidcLoginError(
        tokenErrorCode(err),
        `Token exchange or ID token validation failed: ${sanitizeForLog((err as Error).message)}`,
        {
          cause: err,
        },
      );
    }

    const claims = tokens.claims() as Record<string, unknown> | undefined;
    if (!claims?.sub) {
      throw new OidcLoginError('login_failed', 'The identity provider returned no ID token');
    }
    const merged: Record<string, unknown> = { ...claims };

    const groupsClaim = this.env.getOidcGroupsClaim();
    const needsUserInfo =
      merged.email === undefined ||
      merged.email_verified === undefined ||
      (groupsClaim && merged[groupsClaim] === undefined);
    if (needsUserInfo) {
      try {
        const info = (await lib.fetchUserInfo(
          config,
          tokens.access_token,
          String(claims.sub),
        )) as Record<string, unknown>;
        for (const [k, v] of Object.entries(info)) {
          if (merged[k] === undefined) merged[k] = v;
        }
      } catch (err) {
        // Not fatal by itself: the decision below rejects with the exact reason
        // if a claim we need is still missing.
        this.logger.warn(`OIDC UserInfo request failed: ${sanitizeForLog((err as Error).message)}`);
      }
    }

    const ev = merged.email_verified;
    return {
      sub: String(merged.sub),
      email: typeof merged.email === 'string' ? merged.email.trim() : undefined,
      emailVerified: ev === true || ev === 'true',
      name:
        (typeof merged.name === 'string' && merged.name) ||
        (typeof merged.preferred_username === 'string' && merged.preferred_username) ||
        undefined,
      groups: extractGroups(merged, groupsClaim),
    };
  }

  /**
   * Finds or creates the local user for an identity: (provider, sub) link, then
   * verified e-mail, then signup if allowed, else a clear refusal.
   */
  async resolveUser(
    workspace: Workspace,
    provider: AuthProvider,
    identity: OidcIdentity,
  ): Promise<User> {
    // a) already linked
    const linkedUserId = await this.oidcRepo.findLinkedUserId(
      provider.id,
      identity.sub,
      workspace.id,
    );
    if (linkedUserId) {
      const linked = await this.userRepo.findById(linkedUserId, workspace.id);
      if (!linked) {
        throw new OidcLoginError(
          'login_failed',
          `The account linked to subject ${identity.sub} no longer exists`,
        );
      }
      this.assertActive(linked);
      return linked;
    }

    // b) and c) both need a usable e-mail
    if (!identity.email) {
      throw new OidcLoginError(
        'missing_email',
        'The identity provider did not return an e-mail address (check the email scope)',
      );
    }
    if (this.env.isOidcVerifiedEmailRequired() && !identity.emailVerified) {
      throw new OidcLoginError(
        'email_not_verified',
        `The e-mail address ${identity.email} is not verified at the identity provider`,
      );
    }

    // The workspace's e-mail domain allow-list applies to new and linked accounts alike.
    this.assertEmailDomain(identity.email, workspace);

    // b) existing user with the same e-mail
    const existing = await this.userRepo.findByEmail(identity.email, workspace.id);
    if (existing) {
      this.assertActive(existing);
      // An unverified e-mail must never hand over an owner account.
      if (existing.role === UserRole.OWNER && !identity.emailVerified) {
        throw new OidcLoginError(
          'email_not_verified',
          `The owner account ${existing.id} is only linked by a verified e-mail address`,
        );
      }
      const linkedSub = await this.oidcRepo.findLinkedSubject(provider.id, existing.id);
      if (linkedSub && linkedSub !== identity.sub) {
        throw new OidcLoginError(
          'account_conflict',
          `User ${existing.id} is already linked to a different identity at this provider`,
        );
      }
      const linked = await this.oidcRepo.linkAccount({
        providerId: provider.id,
        providerUserId: identity.sub,
        userId: existing.id,
        workspaceId: workspace.id,
      });
      if (!linked) {
        throw new OidcLoginError(
          'account_conflict',
          `Subject ${identity.sub} is already linked to another user`,
        );
      }
      return existing;
    }

    // c) signup
    if (!this.env.isOidcSignupAllowed()) {
      throw new OidcLoginError(
        'signup_disabled',
        `No account exists for ${identity.email} and OIDC_ALLOW_SIGNUP is off`,
      );
    }
    return this.createUser(workspace, provider, identity);
  }

  private assertEmailDomain(email: string, workspace: Workspace): void {
    if (!email.includes('@')) {
      throw new OidcLoginError('missing_email', 'The e-mail address from the identity provider is malformed');
    }
    try {
      validateAllowedEmail(email, workspace);
    } catch (err) {
      throw new OidcLoginError('email_domain_not_allowed', (err as Error).message, { cause: err });
    }
  }

  private assertActive(user: User): void {
    if (isUserDisabled(user)) {
      throw new OidcLoginError('user_disabled', `User ${user.id} is deactivated or deleted`);
    }
  }

  private async createUser(
    workspace: Workspace,
    provider: AuthProvider,
    identity: OidcIdentity,
  ): Promise<User> {
    // Group mapping first, then the workspace's default role; never owner.
    const fallback =
      workspace.defaultRole && workspace.defaultRole !== UserRole.OWNER
        ? (workspace.defaultRole as UserRole)
        : UserRole.MEMBER;
    const role =
      roleFromGroups(
        identity.groups,
        this.env.getOidcAdminGroup(),
        this.env.getOidcMemberGroup(),
      ) ?? fallback;

    const user = await executeTx(this.db, async (trx) => {
      const created = await this.userRepo.insertUser(
        {
          name: (identity.name ?? '').slice(0, 50) || undefined,
          email: identity.email,
          // The column wants a password; this one is random and never shown, so
          // the account can only sign in through the identity provider.
          password: randomBytes(32).toString('hex'),
          emailVerifiedAt: identity.emailVerified ? new Date() : null,
          workspaceId: workspace.id,
        },
        trx,
      );
      await this.workspaceService.addUserToWorkspace(created.id, workspace.id, role, trx);
      await this.groupUserRepo.addUserToDefaultGroup(created.id, workspace.id, trx);
      const linked = await this.oidcRepo.linkAccount(
        {
          providerId: provider.id,
          providerUserId: identity.sub,
          userId: created.id,
          workspaceId: workspace.id,
        },
        trx,
      );
      if (!linked) {
        throw new OidcLoginError(
          'account_conflict',
          `Subject ${identity.sub} is already linked to another user`,
        );
      }
      return { ...created, role };
    });

    this.auditService.log({
      event: AuditEvent.USER_CREATED,
      resourceType: AuditResource.USER,
      resourceId: user.id,
      changes: { after: { name: user.name, email: user.email, role: user.role } },
      metadata: { source: 'oidc' },
    });
    return user;
  }

  /**
   * Applies OIDC_ADMIN_GROUP / OIDC_MEMBER_GROUP on login. No mapping, no change.
   * An owner is never touched, so the last owner cannot be demoted. Losing the
   * admin group demotes to member only when OIDC_MEMBER_GROUP is set and the user
   * is in it; with no matching group the role stays as it is.
   */
  async syncRole(user: User, identity: OidcIdentity): Promise<void> {
    if (!this.env.getOidcGroupsClaim()) return;
    const role = roleFromGroups(
      identity.groups,
      this.env.getOidcAdminGroup(),
      this.env.getOidcMemberGroup(),
    );
    if (!role || user.role === role || user.role === UserRole.OWNER) return;

    await this.userRepo.updateUser({ role }, user.id, user.workspaceId);
    this.auditService.log({
      event: AuditEvent.USER_ROLE_CHANGED,
      resourceType: AuditResource.USER,
      resourceId: user.id,
      changes: { before: { role: user.role }, after: { role } },
      metadata: { source: 'oidc' },
    });
    user.role = role;
  }
}
