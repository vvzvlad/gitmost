import { Module } from '@nestjs/common';
import { WorkspaceModule } from '../workspace/workspace.module';
import { OidcController } from './oidc.controller';
import { OidcService } from './oidc.service';
import { OidcRepo } from './oidc.repo';
import { OIDC_PROVIDER_SYNC } from './oidc.constants';

// Generic OIDC login. Inactive unless OIDC_ENABLED=true; the routes then answer
// with an error redirect instead of starting a login.
@Module({
  imports: [WorkspaceModule],
  controllers: [OidcController],
  providers: [
    OidcService,
    OidcRepo,
    { provide: OIDC_PROVIDER_SYNC, useExisting: OidcService },
  ],
})
export class OidcModule {}
