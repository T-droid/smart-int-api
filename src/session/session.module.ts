import { Module } from '@nestjs/common';
import { SessionActiveGuard } from './guards/session-active.guard';
import { InMemorySessionRepository } from './in-memory-session.repository';
import { SessionController } from './session.controller';
import { SessionGateway } from './session.gateway';
import { SessionRepository } from './session.repository';
import { SessionService } from './session.service';

/**
 * Session lifecycle: find the pending session, bind our visit to it, keep the
 * binding fresh, close it when the claim is done.
 *
 * The controller exposes what this module can answer on its own. Enriching
 * `activate` with the member's benefit pools is the flow layer's job, and adds
 * to that response rather than replacing it.
 */
@Module({
  controllers: [SessionController],
  providers: [
    SessionService,
    SessionGateway,
    SessionActiveGuard,
    { provide: SessionRepository, useClass: InMemorySessionRepository },
  ],
  exports: [SessionService, SessionActiveGuard],
})
export class SessionModule {}
