import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { OIDC_PROVIDER_SYNC } from '../../oidc/oidc.constants';
import { LicenseCheckService } from '../../../integrations/environment/license-check.service';
import { UserSessionRepo } from '@docmost/db/repos/session/user-session.repo';
import { CreateWorkspaceDto } from '../dto/create-workspace.dto';
import { UpdateWorkspaceDto } from '../dto/update-workspace.dto';
import { SpaceService } from '../../space/services/space.service';
import { CreateSpaceDto } from '../../space/dto/create-space.dto';
import { SpaceRole, UserRole } from '../../../common/helpers/types/permission';
import { SpaceMemberService } from '../../space/services/space-member.service';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import { KyselyDB, KyselyTransaction } from '@docmost/db/types/kysely.types';
import { executeTx } from '@docmost/db/utils';
import { InjectKysely } from 'nestjs-kysely';
import { Feature } from '../../../common/features';
import { User } from '@docmost/db/types/entity.types';
import { GroupUserRepo } from '@docmost/db/repos/group/group-user.repo';
import { GroupRepo } from '@docmost/db/repos/group/group.repo';
import { PaginationOptions } from '@docmost/db/pagination/pagination-options';
import { UpdateWorkspaceUserRoleDto } from '../dto/update-workspace-user-role.dto';
import { UserRepo } from '@docmost/db/repos/user/user.repo';
import { EnvironmentService } from '../../../integrations/environment/environment.service';
import { DomainService } from '../../../integrations/environment/domain.service';
import { jsonArrayFrom } from 'kysely/helpers/postgres';
import { addDays } from 'date-fns';
import { DISALLOWED_HOSTNAMES, WorkspaceStatus } from '../workspace.constants';
import { isAdminActingOnOwner } from '../workspace.util';
import { v4 } from 'uuid';
import { InjectQueue } from '@nestjs/bullmq';
import {
  QueueJob,
  QueueName,
  workspaceReindexJobOptions,
} from '../../../integrations/queue/constants';
import { Queue } from 'bullmq';
import {
  generateRandomSuffixNumbers,
  diffAuditTrackedFields,
} from '../../../common/helpers';
import { isPageEmbeddingsTableExists } from '@docmost/db/helpers/helpers';
import { CursorPaginationResult } from '@docmost/db/pagination/cursor-pagination';
import { ShareRepo } from '@docmost/db/repos/share/share.repo';
import { WatcherRepo } from '@docmost/db/repos/watcher/watcher.repo';
import { FavoriteRepo } from '@docmost/db/repos/favorite/favorite.repo';
import { AuditEvent, AuditResource } from '../../../common/events/audit-events';
import { McpClientsService } from '../../ai-chat/external-mcp/mcp-clients.service';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../../integrations/audit/audit.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { emitCollabAccessChanged } from '../../../common/events/collab-access-changed';

@Injectable()
export class WorkspaceService {
  private readonly logger = new Logger(WorkspaceService.name);

  constructor(
    private workspaceRepo: WorkspaceRepo,
    private spaceService: SpaceService,
    private spaceMemberService: SpaceMemberService,
    private groupRepo: GroupRepo,
    private groupUserRepo: GroupUserRepo,
    private userRepo: UserRepo,
    private environmentService: EnvironmentService,
    private domainService: DomainService,
    private licenseCheckService: LicenseCheckService,
    private shareRepo: ShareRepo,
    private watcherRepo: WatcherRepo,
    private favoriteRepo: FavoriteRepo,
    @InjectKysely() private readonly db: KyselyDB,
    @InjectQueue(QueueName.ATTACHMENT_QUEUE) private attachmentQueue: Queue,
    @InjectQueue(QueueName.BILLING_QUEUE) private billingQueue: Queue,
    @InjectQueue(QueueName.AI_QUEUE) private aiQueue: Queue,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
    private userSessionRepo: UserSessionRepo,
    // #686: evict a deleted user's per-user external-MCP toolset cache.
    private readonly mcpClients: McpClientsService,
    private readonly eventEmitter: EventEmitter2,
    private readonly moduleRef?: ModuleRef,
  ) {}

  async findById(workspaceId: string) {
    return this.workspaceRepo.findById(workspaceId);
  }

  async getWorkspaceInfo(workspaceId: string) {
    const workspace = await this.workspaceRepo.findById(workspaceId);
    if (!workspace) {
      throw new NotFoundException('Workspace not found');
    }

    return workspace;
  }

  async getWorkspacePublicData(workspaceId: string) {
    // Makes sure the OIDC provider row exists (fresh instance) before it is listed.
    await this.moduleRef
      ?.get<{ syncForPublicPage(id: string): Promise<void> }>(OIDC_PROVIDER_SYNC, {
        strict: false,
      })
      .syncForPublicPage(workspaceId);

    const workspace = await this.db
      .selectFrom('workspaces')
      .select([
        'id',
        'name',
        'logo',
        'hostname',
        'enforceSso',
        'licenseKey',
        'plan',
      ])
      .select((eb) =>
        jsonArrayFrom(
          eb
            .selectFrom('authProviders')
            .select([
              'authProviders.id',
              'authProviders.name',
              'authProviders.type',
            ])
            .where('authProviders.isEnabled', '=', true)
            .where('workspaceId', '=', workspaceId),
        ).as('authProviders'),
      )
      .where('id', '=', workspaceId)
      .executeTakeFirst();

    if (!workspace) {
      throw new NotFoundException('Workspace not found');
    }

    const { licenseKey, plan, ...rest } = workspace;

    return rest;
  }

  async create(
    user: User,
    createWorkspaceDto: CreateWorkspaceDto,
    trx?: KyselyTransaction,
  ) {
    let trialEndAt = undefined;

    const createdWorkspace = await executeTx(
      this.db,
      async (trx) => {
        let hostname = undefined;
        let status = undefined;
        let plan = undefined;
        let billingEmail = undefined;
        let settings = undefined;

        if (this.environmentService.isCloud()) {
          // generate unique hostname
          hostname = await this.generateHostname(
            createWorkspaceDto.hostname ?? createWorkspaceDto.name,
          );
          trialEndAt = addDays(
            new Date(),
            this.environmentService.getBillingTrialDays(),
          );
          status = WorkspaceStatus.Active;
          plan = 'standard';
          billingEmail = user.email;
          settings = { ai: { chat: true } };
        }

        // create workspace
        const workspace = await this.workspaceRepo.insertWorkspace(
          {
            name: createWorkspaceDto.name,
            description: createWorkspaceDto.description,
            hostname,
            status,
            trialEndAt,
            plan,
            billingEmail,
            settings,
          },
          trx,
        );

        // create default group
        const group = await this.groupRepo.createDefaultGroup(workspace.id, {
          userId: user.id,
          trx: trx,
        });

        // add user to workspace
        await trx
          .updateTable('users')
          .set({
            workspaceId: workspace.id,
            role: UserRole.OWNER,
          })
          .where('users.id', '=', user.id)
          .execute();

        // add user to default group created above
        await this.groupUserRepo.insertGroupUser(
          {
            userId: user.id,
            groupId: group.id,
          },
          trx,
        );

        // create default space
        const spaceInfo: CreateSpaceDto = {
          name: 'General',
          slug: 'general',
        };

        const createdSpace = await this.spaceService.create(
          user.id,
          workspace.id,
          spaceInfo,
          trx,
        );

        // and add user to space as owner
        await this.spaceMemberService.addUserToSpace(
          user.id,
          createdSpace.id,
          SpaceRole.ADMIN,
          workspace.id,
          trx,
        );

        // add default group to space as writer
        await this.spaceMemberService.addGroupToSpace(
          group.id,
          createdSpace.id,
          SpaceRole.WRITER,
          workspace.id,
          trx,
        );

        // update default spaceId
        workspace.defaultSpaceId = createdSpace.id;
        await this.workspaceRepo.updateWorkspace(
          {
            defaultSpaceId: createdSpace.id,
          },
          workspace.id,
          trx,
        );

        return workspace;
      },
      trx,
    );

    if (this.environmentService.isCloud() && trialEndAt) {
      try {
        const delay = trialEndAt.getTime() - Date.now();

        await this.billingQueue.add(
          QueueJob.TRIAL_ENDED,
          { workspaceId: createdWorkspace.id },
          { delay },
        );

        await this.billingQueue.add(
          QueueJob.WELCOME_EMAIL,
          { userId: user.id },
          { delay: 30 * 60 * 1000 }, // 30m
        );
      } catch (err) {
        this.logger.error(err);
      }
    }

    return createdWorkspace;
  }

  async addUserToWorkspace(
    userId: string,
    workspaceId: string,
    assignedRole?: UserRole,
    trx?: KyselyTransaction,
  ): Promise<void> {
    return await executeTx(
      this.db,
      async (trx) => {
        const workspace = await trx
          .selectFrom('workspaces')
          .select(['id', 'defaultRole'])
          .where('workspaces.id', '=', workspaceId)
          .executeTakeFirst();

        if (!workspace) {
          throw new BadRequestException('Workspace not found');
        }

        await trx
          .updateTable('users')
          .set({
            role: assignedRole ?? workspace.defaultRole,
            workspaceId: workspace.id,
          })
          .where('id', '=', userId)
          .execute();
      },
      trx,
    );
  }

  async update(workspaceId: string, updateWorkspaceDto: UpdateWorkspaceDto) {
    if (updateWorkspaceDto.enforceSso) {
      const sso = await this.db
        .selectFrom('authProviders')
        .select(['id'])
        .where('isEnabled', '=', true)
        .where('workspaceId', '=', workspaceId)
        .execute();

      if (sso && sso?.length === 0) {
        throw new BadRequestException(
          'There must be at least one active SSO provider to enforce SSO.',
        );
      }
    }

    if (updateWorkspaceDto.emailDomains) {
      const regex =
        /(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9][a-z0-9-]{0,61}[a-z0-9]/;
      const emailDomains = updateWorkspaceDto.emailDomains || [];
      updateWorkspaceDto.emailDomains = emailDomains
        .map((domain) => regex.exec(domain)?.[0])
        .filter(Boolean);
    }

    if (updateWorkspaceDto.hostname) {
      const hostname = updateWorkspaceDto.hostname;
      if (DISALLOWED_HOSTNAMES.includes(hostname)) {
        throw new BadRequestException('Hostname already exists.');
      }
      if (await this.workspaceRepo.hostnameExists(hostname)) {
        throw new BadRequestException('Hostname already exists.');
      }
    }

    const before: Record<string, any> = {};
    const after: Record<string, any> = {};

    if (
      typeof updateWorkspaceDto.disablePublicSharing !== 'undefined' ||
      typeof updateWorkspaceDto.trashRetentionDays !== 'undefined' ||
      typeof updateWorkspaceDto.temporaryNoteHours !== 'undefined' ||
      typeof updateWorkspaceDto.mcpEnabled !== 'undefined' ||
      typeof updateWorkspaceDto.restrictApiToAdmins !== 'undefined' ||
      typeof updateWorkspaceDto.allowMemberTemplates !== 'undefined' ||
      typeof updateWorkspaceDto.isScimEnabled !== 'undefined'
    ) {
      const ws = await this.db
        .selectFrom('workspaces')
        .select([
          'id',
          'licenseKey',
          'plan',
          'trashRetentionDays',
          'temporaryNoteHours',
        ])
        .where('id', '=', workspaceId)
        .executeTakeFirst();

      if (!ws) {
        throw new NotFoundException('Workspace not found');
      }

      // MCP is a community feature in this fork (the server serves it over HTTP
      // at /mcp), so toggling it needs no enterprise license. The toggle
      // persists via updateAiSettings(workspaceId, 'mcp', ...) below.

      if (typeof updateWorkspaceDto.isScimEnabled !== 'undefined') {
        if (
          !this.licenseCheckService.hasFeature(
            ws.licenseKey,
            Feature.SCIM,
            ws.plan,
          )
        ) {
          throw new ForbiddenException('This feature requires a valid license');
        }
      }

      if (
        typeof updateWorkspaceDto.disablePublicSharing !== 'undefined' ||
        typeof updateWorkspaceDto.trashRetentionDays !== 'undefined' ||
        typeof updateWorkspaceDto.restrictApiToAdmins !== 'undefined' ||
        typeof updateWorkspaceDto.allowMemberTemplates !== 'undefined'
      ) {
        if (
          !this.licenseCheckService.hasFeature(
            ws.licenseKey,
            Feature.SECURITY_SETTINGS,
            ws.plan,
          )
        ) {
          throw new ForbiddenException('This feature requires a valid license');
        }
      }

      if (
        typeof updateWorkspaceDto.trashRetentionDays !== 'undefined' &&
        updateWorkspaceDto.trashRetentionDays !== ws.trashRetentionDays
      ) {
        before.trashRetentionDays = ws.trashRetentionDays;
        after.trashRetentionDays = updateWorkspaceDto.trashRetentionDays;
      }

      if (
        typeof updateWorkspaceDto.temporaryNoteHours !== 'undefined' &&
        updateWorkspaceDto.temporaryNoteHours !== ws.temporaryNoteHours
      ) {
        before.temporaryNoteHours = ws.temporaryNoteHours;
        after.temporaryNoteHours = updateWorkspaceDto.temporaryNoteHours;
      }
    }

    if (updateWorkspaceDto.aiSearch) {
      const tableExists = await isPageEmbeddingsTableExists(this.db);
      if (!tableExists) {
        throw new BadRequestException(
          'Failed to activate. Make sure pgvector postgres extension is installed.',
        );
      }
    }

    const workspaceBefore = await this.workspaceRepo.findById(workspaceId);
    const settingsBefore = (workspaceBefore?.settings ?? {}) as Record<
      string,
      any
    >;

    await executeTx(this.db, async (trx) => {
      if (typeof updateWorkspaceDto.restrictApiToAdmins !== 'undefined') {
        const prev = settingsBefore?.api?.restrictToAdmins ?? false;
        if (prev !== updateWorkspaceDto.restrictApiToAdmins) {
          before.restrictApiToAdmins = prev;
          after.restrictApiToAdmins = updateWorkspaceDto.restrictApiToAdmins;
        }
        await this.workspaceRepo.updateApiSettings(
          workspaceId,
          'restrictToAdmins',
          updateWorkspaceDto.restrictApiToAdmins,
          trx,
        );
      }

      if (typeof updateWorkspaceDto.aiSearch !== 'undefined') {
        const prev = settingsBefore?.ai?.search ?? false;
        if (prev !== updateWorkspaceDto.aiSearch) {
          before.aiSearch = prev;
          after.aiSearch = updateWorkspaceDto.aiSearch;
        }
        await this.workspaceRepo.updateAiSettings(
          workspaceId,
          'search',
          updateWorkspaceDto.aiSearch,
          trx,
        );
      }

      if (typeof updateWorkspaceDto.disablePublicSharing !== 'undefined') {
        const prev = settingsBefore?.sharing?.disabled ?? false;
        if (prev !== updateWorkspaceDto.disablePublicSharing) {
          before.disablePublicSharing = prev;
          after.disablePublicSharing = updateWorkspaceDto.disablePublicSharing;
        }
        await this.workspaceRepo.updateSharingSettings(
          workspaceId,
          'disabled',
          updateWorkspaceDto.disablePublicSharing,
          trx,
        );
        if (updateWorkspaceDto.disablePublicSharing) {
          await this.shareRepo.deleteByWorkspaceId(workspaceId, trx);
        }
      }

      if (typeof updateWorkspaceDto.mcpEnabled !== 'undefined') {
        const prev = settingsBefore?.ai?.mcp ?? false;
        if (prev !== updateWorkspaceDto.mcpEnabled) {
          before.mcpEnabled = prev;
          after.mcpEnabled = updateWorkspaceDto.mcpEnabled;
        }
        await this.workspaceRepo.updateAiSettings(
          workspaceId,
          'mcp',
          updateWorkspaceDto.mcpEnabled,
          trx,
        );
      }

      if (typeof updateWorkspaceDto.allowMemberTemplates !== 'undefined') {
        const prev = settingsBefore?.templates?.allowMemberTemplates ?? false;
        if (prev !== updateWorkspaceDto.allowMemberTemplates) {
          before.allowMemberTemplates = prev;
          after.allowMemberTemplates = updateWorkspaceDto.allowMemberTemplates;
        }
        await this.workspaceRepo.updateTemplateSettings(
          workspaceId,
          'allowMemberTemplates',
          updateWorkspaceDto.allowMemberTemplates,
          trx,
        );
      }

      if (typeof updateWorkspaceDto.aiChat !== 'undefined') {
        const prev = settingsBefore?.ai?.chat ?? false;
        if (prev !== updateWorkspaceDto.aiChat) {
          before.aiChat = prev;
          after.aiChat = updateWorkspaceDto.aiChat;
        }
        await this.workspaceRepo.updateAiSettings(
          workspaceId,
          'chat',
          updateWorkspaceDto.aiChat,
          trx,
        );
      }

      if (typeof updateWorkspaceDto.aiDictation !== 'undefined') {
        const prev = settingsBefore?.ai?.dictation ?? false;
        if (prev !== updateWorkspaceDto.aiDictation) {
          before.aiDictation = prev;
          after.aiDictation = updateWorkspaceDto.aiDictation;
        }
        await this.workspaceRepo.updateAiSettings(
          workspaceId,
          'dictation',
          updateWorkspaceDto.aiDictation,
          trx,
        );
      }

      if (typeof updateWorkspaceDto.aiDictationStreaming !== 'undefined') {
        const prev = settingsBefore?.ai?.dictationStreaming ?? false;
        if (prev !== updateWorkspaceDto.aiDictationStreaming) {
          before.aiDictationStreaming = prev;
          after.aiDictationStreaming = updateWorkspaceDto.aiDictationStreaming;
        }
        await this.workspaceRepo.updateAiSettings(
          workspaceId,
          'dictationStreaming',
          updateWorkspaceDto.aiDictationStreaming,
          trx,
        );
      }

      if (typeof updateWorkspaceDto.htmlEmbed !== 'undefined') {
        const prev = settingsBefore?.htmlEmbed ?? false;
        if (prev !== updateWorkspaceDto.htmlEmbed) {
          before.htmlEmbed = prev;
          after.htmlEmbed = updateWorkspaceDto.htmlEmbed;
        }
        await this.workspaceRepo.updateSetting(
          workspaceId,
          'htmlEmbed',
          updateWorkspaceDto.htmlEmbed,
          trx,
        );
      }

      if (typeof updateWorkspaceDto.treeQuickActions !== 'undefined') {
        // Sidebar page-tree row quick actions (copy link + move to trash icons).
        // ABSENT => ON, so the previous value defaults to `true` (unlike the
        // other toggles, which default to false).
        const prev = settingsBefore?.treeQuickActions ?? true;
        if (prev !== updateWorkspaceDto.treeQuickActions) {
          before.treeQuickActions = prev;
          after.treeQuickActions = updateWorkspaceDto.treeQuickActions;
        }
        await this.workspaceRepo.updateSetting(
          workspaceId,
          'treeQuickActions',
          updateWorkspaceDto.treeQuickActions,
          trx,
        );
      }

      if (typeof updateWorkspaceDto.trackerHead !== 'undefined') {
        // Admin-only analytics/tracker snippet injected into the <head> of
        // public share pages (same-origin). Persisted at settings.trackerHead.
        const prev = (settingsBefore as any)?.trackerHead ?? '';
        if (prev !== updateWorkspaceDto.trackerHead) {
          before.trackerHead = prev;
          after.trackerHead = updateWorkspaceDto.trackerHead;
        }
        await this.workspaceRepo.updateSetting(
          workspaceId,
          'trackerHead',
          updateWorkspaceDto.trackerHead,
          trx,
        );
      }

      if (typeof updateWorkspaceDto.aiPublicShareAssistant !== 'undefined') {
        const prev = settingsBefore?.ai?.publicShareAssistant ?? false;
        if (prev !== updateWorkspaceDto.aiPublicShareAssistant) {
          before.aiPublicShareAssistant = prev;
          after.aiPublicShareAssistant =
            updateWorkspaceDto.aiPublicShareAssistant;
        }
        await this.workspaceRepo.updateAiSettings(
          workspaceId,
          'publicShareAssistant',
          updateWorkspaceDto.aiPublicShareAssistant,
          trx,
        );
      }

      delete updateWorkspaceDto.restrictApiToAdmins;
      delete updateWorkspaceDto.aiSearch;
      delete updateWorkspaceDto.disablePublicSharing;
      delete updateWorkspaceDto.mcpEnabled;
      delete updateWorkspaceDto.allowMemberTemplates;
      delete updateWorkspaceDto.aiChat;
      delete updateWorkspaceDto.aiDictation;
      delete updateWorkspaceDto.aiDictationStreaming;
      delete updateWorkspaceDto.htmlEmbed;
      delete updateWorkspaceDto.treeQuickActions;
      delete updateWorkspaceDto.trackerHead;
      delete updateWorkspaceDto.aiPublicShareAssistant;

      await this.workspaceRepo.updateWorkspace(
        updateWorkspaceDto,
        workspaceId,
        trx,
      );
    });

    if (after.aiSearch === true) {
      // Cancel any pending delayed purge from a previous disable so it can't
      // wipe the embeddings we are about to (re)build. The purge is a delayed
      // job, so remove() simply deletes it (returning 0 if it is absent, without
      // throwing). The .catch only guards against transport/Redis errors.
      await this.aiQueue
        .remove(`ai-search-disabled-${workspaceId}`)
        .catch(() => undefined);
      // Stable jobId de-duplicates with the manual "Reindex now" path, with the
      // automatic fingerprint-change reindex, and with repeated enable toggles (one
      // full reindex at a time). The shared options also carry the #599 retry policy
      // (attempts: 3 + backoff) — a run left partial by a transient embedding failure
      // must be RE-RUN, or the workspace stays in the swap window forever.
      await this.aiQueue.add(
        QueueJob.WORKSPACE_CREATE_EMBEDDINGS,
        { workspaceId },
        workspaceReindexJobOptions(workspaceId),
      );
    } else if (after.aiSearch === false) {
      const deleteJobId = `ai-search-disabled-${workspaceId}`;
      await this.aiQueue.add(
        QueueJob.WORKSPACE_DELETE_EMBEDDINGS,
        { workspaceId },
        {
          jobId: deleteJobId,
          delay: 24 * 60 * 60 * 1000,
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    }

    const workspace = await this.workspaceRepo.findById(workspaceId, {
      withMemberCount: true,
      withLicenseKey: true,
    });

    const columnChanges = diffAuditTrackedFields(
      [
        'name',
        'logo',
        'enforceSso',
        'enforceMfa',
        'emailDomains',
        'isScimEnabled',
      ],
      updateWorkspaceDto,
      workspaceBefore,
      workspace,
    );
    if (columnChanges) {
      Object.assign(before, columnChanges.before);
      Object.assign(after, columnChanges.after);
    }

    if (Object.keys(after).length > 0) {
      this.auditService.log({
        event: AuditEvent.WORKSPACE_UPDATED,
        resourceType: AuditResource.WORKSPACE,
        resourceId: workspaceId,
        changes: { before, after },
      });
    }

    const { licenseKey, ...rest } = workspace;
    return rest;
  }

  async getWorkspaceUsers(
    workspaceId: string,
    pagination: PaginationOptions,
  ): Promise<CursorPaginationResult<User>> {
    return this.userRepo.getUsersPaginated(workspaceId, pagination);
  }

  async updateWorkspaceUserRole(
    authUser: User,
    userRoleDto: UpdateWorkspaceUserRoleDto,
    workspaceId: string,
  ) {
    const user = await this.userRepo.findById(userRoleDto.userId, workspaceId);

    const newRole = userRoleDto.role.toLowerCase();

    if (!user) {
      throw new BadRequestException('Workspace member not found');
    }

    // prevent ADMIN from managing OWNER role
    if (
      isAdminActingOnOwner(authUser.role, newRole) ||
      isAdminActingOnOwner(authUser.role, user.role)
    ) {
      throw new ForbiddenException();
    }

    if (user.role === newRole) {
      return user;
    }

    const workspaceOwnerCount = await this.userRepo.roleCountByWorkspaceId(
      UserRole.OWNER,
      workspaceId,
    );

    if (user.role === UserRole.OWNER && workspaceOwnerCount === 1) {
      throw new BadRequestException(
        'There must be at least one workspace owner',
      );
    }

    await this.userRepo.updateUser(
      {
        role: newRole,
      },
      user.id,
      workspaceId,
    );

    this.auditService.log({
      event: AuditEvent.USER_ROLE_CHANGED,
      resourceType: AuditResource.USER,
      resourceId: user.id,
      changes: {
        before: { role: user.role },
        after: { role: newRole },
      },
    });
  }

  async generateHostname(
    name: string,
    trx?: KyselyTransaction,
  ): Promise<string> {
    let subdomain = name
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '')
      .substring(0, 20)
      .replace(/^-+|-+$/g, ''); //remove any hyphen at the start or end
    // Ensure we leave room for a random suffix.
    const maxSuffixLength = 6;

    if (subdomain.length < 4) {
      subdomain = `${subdomain}-${generateRandomSuffixNumbers(maxSuffixLength)}`;
    }

    if (DISALLOWED_HOSTNAMES.includes(subdomain)) {
      subdomain = `workspace-${generateRandomSuffixNumbers(maxSuffixLength)}`;
    }

    let uniqueHostname = subdomain;

    while (true) {
      const exists = await this.workspaceRepo.hostnameExists(
        uniqueHostname,
        trx,
      );
      if (!exists) {
        break;
      }
      // Append a random suffix and retry.
      const randomSuffix = generateRandomSuffixNumbers(maxSuffixLength);
      uniqueHostname = `${subdomain}-${randomSuffix}`.substring(0, 25);
    }

    return uniqueHostname;
  }

  async checkHostname(hostname: string) {
    const exists = await this.workspaceRepo.hostnameExists(hostname);
    if (!exists) {
      throw new NotFoundException('Hostname not found');
    }
    return { hostname: this.domainService.getUrl(hostname) };
  }

  async deactivateUser(
    authUser: User,
    userId: string,
    workspaceId: string,
  ): Promise<void> {
    const user = await this.userRepo.findById(userId, workspaceId);

    if (!user || user.deletedAt) {
      throw new BadRequestException('Workspace member not found');
    }

    if (user.deactivatedAt) {
      throw new BadRequestException('User is already deactivated');
    }

    if (authUser.id === userId) {
      throw new BadRequestException('You cannot deactivate yourself');
    }

    if (isAdminActingOnOwner(authUser.role, user.role)) {
      throw new BadRequestException(
        'You cannot deactivate a user with owner role',
      );
    }

    if (user.role === UserRole.OWNER) {
      const workspaceOwnerCount = await this.userRepo.roleCountByWorkspaceId(
        UserRole.OWNER,
        workspaceId,
      );

      if (workspaceOwnerCount === 1) {
        throw new BadRequestException(
          'There must be at least one workspace owner',
        );
      }
    }

    await executeTx(this.db, async (trx) => {
      await this.userRepo.updateUser(
        { deactivatedAt: new Date() },
        userId,
        workspaceId,
        trx,
      );
      await this.userSessionRepo.revokeByUserId(userId, workspaceId, trx);
    });

    emitCollabAccessChanged(this.eventEmitter, {
      workspaceId,
      userIds: [userId],
    });

    this.auditService.log({
      event: AuditEvent.USER_DEACTIVATED,
      resourceType: AuditResource.USER,
      resourceId: user.id,
      changes: {
        before: {
          name: user.name,
          email: user.email,
          role: user.role,
        },
      },
    });
  }

  async activateUser(
    authUser: User,
    userId: string,
    workspaceId: string,
  ): Promise<void> {
    const user = await this.userRepo.findById(userId, workspaceId);

    if (!user || user.deletedAt) {
      throw new BadRequestException('Workspace member not found');
    }

    if (!user.deactivatedAt) {
      throw new BadRequestException('User is not deactivated');
    }

    if (isAdminActingOnOwner(authUser.role, user.role)) {
      throw new BadRequestException(
        'You cannot activate a user with owner role',
      );
    }

    await this.userRepo.updateUser(
      { deactivatedAt: null },
      userId,
      workspaceId,
    );

    this.auditService.log({
      event: AuditEvent.USER_ACTIVATED,
      resourceType: AuditResource.USER,
      resourceId: user.id,
      changes: {
        before: {
          name: user.name,
          email: user.email,
          role: user.role,
        },
      },
    });
  }

  async deleteUser(
    authUser: User,
    userId: string,
    workspaceId: string,
  ): Promise<void> {
    const user = await this.userRepo.findById(userId, workspaceId);

    if (!user || user.deletedAt) {
      throw new BadRequestException('Workspace member not found');
    }

    const workspaceOwnerCount = await this.userRepo.roleCountByWorkspaceId(
      UserRole.OWNER,
      workspaceId,
    );

    if (user.role === UserRole.OWNER && workspaceOwnerCount === 1) {
      throw new BadRequestException(
        'There must be at least one workspace owner',
      );
    }

    if (authUser.id === userId) {
      throw new BadRequestException('You cannot delete yourself');
    }

    if (isAdminActingOnOwner(authUser.role, user.role)) {
      throw new BadRequestException('You cannot delete a user with owner role');
    }

    await executeTx(this.db, async (trx) => {
      await this.userRepo.updateUser(
        {
          name: 'Deleted user',
          email: v4() + '@deleted.docmost.com',
          avatarUrl: null,
          settings: null,
          deletedAt: new Date(),
        },
        userId,
        workspaceId,
        trx,
      );

      await trx.deleteFrom('groupUsers').where('userId', '=', userId).execute();
      await trx
        .deleteFrom('spaceMembers')
        .where('userId', '=', userId)
        .execute();
      await trx
        .deleteFrom('authAccounts')
        .where('userId', '=', userId)
        .execute();

      await this.watcherRepo.deleteByUserAndWorkspace(userId, workspaceId, {
        trx,
      });

      await this.favoriteRepo.deleteByUserAndWorkspace(userId, workspaceId, {
        trx,
      });

      await this.userSessionRepo.revokeByUserId(userId, workspaceId, trx);

      // #686: destroy the user's PERSONAL external MCP servers. The FK is
      // `ON DELETE CASCADE`, but this is a SOFT delete (the users row survives),
      // so nothing cascades — delete them explicitly here. Their encrypted
      // per-user auth blobs (`headersEnc`) must NOT outlive the user, and a
      // personal row must never be left ownerless (that would leak it into the
      // whole workspace's agent). Admin rows (`user_id IS NULL`) are untouched.
      await trx
        .deleteFrom('aiMcpServers')
        .where('userId', '=', userId)
        .execute();
    });

    // Evict this user's per-user external-MCP toolset cache (process-local). Their
    // sessions are revoked above so they can't start a turn, but drop any warm
    // entry now rather than waiting out the TTL.
    this.mcpClients.invalidateUser(workspaceId, userId);

    emitCollabAccessChanged(this.eventEmitter, {
      workspaceId,
      userIds: [userId],
    });

    this.auditService.log({
      event: AuditEvent.USER_DELETED,
      resourceType: AuditResource.USER,
      resourceId: user.id,
      changes: {
        before: {
          name: user.name,
          email: user.email,
          role: user.role,
        },
      },
    });

    try {
      await this.attachmentQueue.add(QueueJob.DELETE_USER_AVATARS, user);
    } catch (err) {
      // empty
    }
  }
}
