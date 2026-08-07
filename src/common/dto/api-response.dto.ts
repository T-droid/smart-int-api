import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Swagger-visible mirrors of the envelope in api-response.ts.
 *
 * They exist as classes because OpenAPI generation reads decorator metadata,
 * which interfaces cannot carry. The runtime shapes stay in api-response.ts;
 * these describe them.
 */
export class ApiMetaDto {
  @ApiProperty({
    description:
      'Echoed from the x-correlation-id request header, or generated when absent. Log it against your own visit record — it is what a support call will ask for.',
    example: '3f1c9a52-08b1-4e0a-9a7f-2f4a2d8c1e77',
  })
  correlationId!: string;

  @ApiProperty({
    description: 'Server-side duration, diagnostic only. Never branch on it.',
    example: 812,
  })
  durationMs!: number;
}

export class ApiErrorDto {
  @ApiProperty({
    description:
      'Machine-readable code. This is the only field to branch on — messages may be reworded without notice.',
    example: 'CARD_NOT_FORWARDED',
  })
  code!: string;

  @ApiProperty({
    description: 'What went wrong, in one sentence.',
    example:
      'No pending Smart session for this patient — the member card has not been forwarded',
  })
  message!: string;

  @ApiPropertyOptional({
    description:
      'The next step, where there is one. Safe to show to the cashier verbatim.',
    example: 'Read the member card on SmartLink and click FORWARD, then retry.',
  })
  detail?: string;

  @ApiProperty({
    description:
      'True when retrying the identical request could succeed later. False means something outside this service has to change first.',
    example: true,
  })
  retryable!: boolean;

  @ApiPropertyOptional({
    description:
      'Structured context. Shape varies by code; always safe to log.',
    type: 'object',
    additionalProperties: true,
    example: { patientNumber: 'UHID-9', waitedMs: 2000 },
  })
  context?: Record<string, unknown>;
}

export class ApiFailureDto {
  @ApiProperty({ type: ApiErrorDto })
  error!: ApiErrorDto;

  @ApiProperty({ type: ApiMetaDto })
  meta!: ApiMetaDto;
}
