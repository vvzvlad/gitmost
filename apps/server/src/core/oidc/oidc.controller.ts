import { Controller, Get, Logger, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { FastifyReply, FastifyRequest } from 'fastify';
import { Workspace } from '@docmost/db/types/entity.types';
import { Public } from '../../common/decorators/public.decorator';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { EnvironmentService } from '../../integrations/environment/environment.service';
import { ThrottleOnly } from '../../integrations/throttle/throttle-only.decorator';
import { AUTH_THROTTLER } from '../../integrations/throttle/throttler-names';
import { OidcService } from './oidc.service';
import {
  OIDC_COOKIE_PATH,
  OIDC_ERROR_PARAM,
  OIDC_STATE_COOKIE,
  OIDC_STATE_TTL_MS,
  OidcLoginError,
} from './oidc.constants';

// Same limit as AuthController: these routes are unauthenticated entry points.
@ThrottleOnly(AUTH_THROTTLER, { limit: 10, ttl: 60_000 })
@UseGuards(ThrottlerGuard)
@Public()
@Controller('sso/oidc')
export class OidcController {
  private readonly logger = new Logger(OidcController.name);

  constructor(
    private readonly oidcService: OidcService,
    private readonly environmentService: EnvironmentService,
  ) {}

  @Get('login')
  async login(
    @AuthWorkspace() workspace: Workspace,
    @Query('redirect') redirect: string,
    @Res() res: FastifyReply,
  ) {
    try {
      const { url, stateCookie } = await this.oidcService.startLogin(
        workspace,
        redirect,
      );
      res.setCookie(OIDC_STATE_COOKIE, stateCookie, {
        httpOnly: true,
        // Lax: the IdP returns with a top-level GET navigation, which carries it.
        sameSite: 'lax',
        path: OIDC_COOKIE_PATH,
        maxAge: OIDC_STATE_TTL_MS / 1000,
        secure: this.environmentService.isHttps(),
      });
      return res.redirect(url, 302);
    } catch (err) {
      return this.fail(res, err);
    }
  }

  @Get('callback')
  async callback(
    @AuthWorkspace() workspace: Workspace,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
  ) {
    // Single use: the state cookie is dropped whatever the outcome.
    res.clearCookie(OIDC_STATE_COOKIE, { path: OIDC_COOKIE_PATH });
    try {
      // Built from APP_URL, not from the Host header, so it matches the
      // redirect_uri registered at the IdP.
      const callbackUrl = new URL(
        req.url,
        this.environmentService.getAppUrl(),
      );
      const { authToken, redirect } = await this.oidcService.completeLogin(
        workspace,
        callbackUrl,
        req.cookies?.[OIDC_STATE_COOKIE],
      );
      // Same cookie and options as AuthController.setAuthCookie.
      res.setCookie('authToken', authToken, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        expires: this.environmentService.getCookieExpiresIn(),
        secure: this.environmentService.isHttps(),
      });
      return res.redirect(redirect, 302);
    } catch (err) {
      return this.fail(res, err);
    }
  }

  /** Logs the full error and sends the browser to the login page with a code. */
  private fail(res: FastifyReply, err: unknown) {
    const code = err instanceof OidcLoginError ? err.code : 'login_failed';
    this.logger.error(
      `OIDC login failed (${code}): ${(err as Error).message}`,
      (err as Error).stack,
    );
    return res.redirect(`/login?${OIDC_ERROR_PARAM}=${code}`, 302);
  }
}
