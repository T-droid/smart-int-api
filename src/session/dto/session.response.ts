import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  type Session,
  SessionStatus,
  SessionType,
} from '../domain/session.types';

/**
 * What the HMIS sees. Dates are ISO strings and `facilityCode` is omitted —
 * the caller already knows which facility it authenticated as, and echoing it
 * would invite the HMIS to start trusting our copy of it.
 *
 * A class rather than an interface so OpenAPI generation can read it.
 */
export class SessionResponse {
  @ApiProperty({
    description:
      "Smart's session id. Send it back on every subsequent call for this visit.",
    example: 'SESS-4471',
  })
  sessionId!: string;

  @ApiProperty({
    description: 'Patient file number / UHID.',
    example: 'UHID-9',
  })
  patientNumber!: string;

  @ApiProperty({
    description: "The hospital's own visit number, now bound to the session.",
    example: 'V-100',
  })
  visitNumber!: string;

  @ApiProperty({
    enum: Object.values(SessionStatus),
    description: 'ACTIVE until closed on Smart or expired.',
    example: SessionStatus.ACTIVE,
  })
  status!: SessionStatus;

  @ApiProperty({
    enum: Object.values(SessionType),
    description:
      'Outpatient sessions run 24 hours; inpatient ones stay open until discharge.',
    example: SessionType.OUTPATIENT,
  })
  sessionType!: SessionType;

  @ApiProperty({
    format: 'date-time',
    description: 'When this service bound the visit to the session.',
    example: '2026-08-05T06:05:00.000Z',
  })
  activatedAt!: string;

  @ApiProperty({
    format: 'date-time',
    nullable: true,
    description:
      'Null for inpatient. For outpatient this is 24 hours after Smart opened the session — not after activation — so it may be sooner than you expect.',
    example: '2026-08-06T06:00:00.000Z',
  })
  expiresAt!: string | null;

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'Present once the session has been closed.',
  })
  closedAt?: string;
}

export function toSessionResponse(session: Session): SessionResponse {
  return {
    sessionId: session.sessionId,
    patientNumber: session.patientNumber,
    visitNumber: session.visitNumber,
    status: session.status,
    sessionType: session.sessionType,
    activatedAt: session.activatedAt.toISOString(),
    expiresAt: session.expiresAt?.toISOString() ?? null,
    closedAt: session.closedAt?.toISOString(),
  };
}
