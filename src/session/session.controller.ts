import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import {
  ApiCommonFailures,
  ApiEnvelope,
  ApiFailure,
} from '../common/decorators/api-docs.decorator';
import { Facility } from '../common/decorators/facility.decorator';
import { FACILITY_KEY_SCHEME } from '../common/decorators/api-docs.decorator';
import { RequiresFeature } from '../common/guards/feature-flag.guard';
import { Idempotent } from '../common/interceptors/idempotency.interceptor';
import { ErrorCode } from '../common/errors/error-codes';
import { IntegrationError } from '../common/errors/integration.error';
import { ActivateVisitDto } from './dto/activate-visit.dto';
import { SessionResponse, toSessionResponse } from './dto/session.response';
import { SessionService } from './session.service';

/**
 * The session half of the HMIS-facing surface.
 *
 * `activate` currently returns the session alone. When the flow layer lands it
 * will also carry the member's benefit pools, so the cashier's screen renders
 * without a second round trip — an addition to this response, not a change to
 * the route or its request body.
 */
/**
 * Literal path segments under /sessions that are routes, not session ids.
 *
 * `GET /sessions/:sessionId` happily matches "activate", so a GET aimed at the
 * activate route reports "unknown session: activate" — technically true and
 * completely unhelpful. These get a message that names the actual mistake.
 */
const ROUTE_SEGMENTS = new Set(['activate']);

@ApiTags('Sessions')
@FACILITY_KEY_SCHEME()
@ApiCommonFailures()
@Controller('sessions')
export class SessionController {
  constructor(private readonly sessions: SessionService) {}

  /**
   * Binds a hospital visit to the pending Smart session that SmartLink created
   * when the card was forwarded.
   */
  @Post('activate')
  @Idempotent()
  // 200, not 201: we are binding a session Smart already created, and a repeat
  // activation returns the existing one rather than making a second.
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Activate a visit against its pending Smart session',
    description:
      'Call this once the cashier has created the visit in the HMIS.\n\n' +
      'Finds the PENDING session SmartLink created when the card was forwarded, binds your visit number to it, and returns the activated session.\n\n' +
      'If the card has not been forwarded yet this polls briefly before giving up with `CARD_NOT_FORWARDED` — that is a normal outcome meaning the cashier has not clicked FORWARD, not a fault. Show `error.detail` and let them retry.\n\n' +
      'Send only the two fields below. Identifiers such as `location_code` and `session_id` are read from Smart and echoed into the claim automatically; supplying them here is rejected.',
  })
  @ApiEnvelope(SessionResponse, {
    description: 'Session is ACTIVE and bound to your visit number.',
  })
  @ApiFailure(
    409,
    'The visit cannot be activated in the session’s current state.',
    [
      ErrorCode.CARD_NOT_FORWARDED,
      ErrorCode.IDEMPOTENCY_KEY_REUSED,
      ErrorCode.IDEMPOTENT_REQUEST_IN_FLIGHT,
    ],
  )
  async activate(
    @Facility() facilityCode: string,
    @Body() body: ActivateVisitDto,
  ): Promise<SessionResponse> {
    const session = await this.sessions.activateVisit({
      facilityCode,
      patientNumber: body.patientNumber,
      visitNumber: body.visitNumber,
    });
    return toSessionResponse(session);
  }

  /** Current state of a session. Throws the specific reason when unusable. */
  @Get(':sessionId')
  @ApiOperation({
    summary: 'Read a session',
    description:
      'Returns the session only while it is usable. An expired or closed session answers with the specific reason rather than a stale record — those send the cashier down different paths.',
  })
  @ApiParam({ name: 'sessionId', description: "Smart's session id" })
  @ApiEnvelope(SessionResponse)
  @ApiFailure(404, 'No such session for this facility.', [
    ErrorCode.SESSION_NOT_FOUND,
  ])
  @ApiFailure(409, 'The session exists but can no longer be used.', [
    ErrorCode.SESSION_EXPIRED,
    ErrorCode.SESSION_ALREADY_CLOSED,
    ErrorCode.SESSION_NOT_ACTIVE,
  ])
  async read(
    @Facility() facilityCode: string,
    @Param('sessionId') sessionId: string,
  ): Promise<SessionResponse> {
    if (ROUTE_SEGMENTS.has(sessionId)) {
      throw new IntegrationError(
        ErrorCode.NOT_FOUND,
        `"${sessionId}" is a route, not a session id`,
        {
          detail: `Use POST /sessions/${sessionId} instead — GET /sessions/{sessionId} reads an existing session.`,
          context: { attempted: `GET /sessions/${sessionId}` },
        },
      );
    }

    const session = await this.sessions.requireUsable(facilityCode, sessionId);
    return toSessionResponse(session);
  }

  /** Closes the session so the card can start a new one. */
  @Post(':sessionId/close')
  @Idempotent()
  @RequiresFeature('closeSession', 'PUT /api/visit/:id/close-session')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Close a session',
    description:
      'Frees the member card to start a new session. Call after the claim reaches Billed.',
  })
  @ApiParam({ name: 'sessionId', description: "Smart's session id" })
  @ApiEnvelope(SessionResponse, { description: 'Session closed.' })
  @ApiFailure(404, 'No such session for this facility.', [
    ErrorCode.SESSION_NOT_FOUND,
  ])
  async close(
    @Facility() facilityCode: string,
    @Param('sessionId') sessionId: string,
  ): Promise<SessionResponse> {
    const session = await this.sessions.closeSession(facilityCode, sessionId);
    return toSessionResponse(session);
  }
}
