import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length, Matches } from 'class-validator';

/**
 * What the HMIS sends when the cashier has created the visit.
 *
 * Deliberately only two fields. Everything else about the session — its id,
 * type, location and scheme — is read from Smart and snapshotted, never
 * supplied by the caller. The global ValidationPipe runs with
 * `forbidNonWhitelisted`, so an attempt to send those is rejected outright
 * rather than silently ignored.
 */
export class ActivateVisitDto {
  @ApiProperty({
    description:
      "The patient's file number / UHID, exactly as read from the member card.",
    example: 'UHID-9',
    minLength: 1,
    maxLength: 64,
  })
  @IsString()
  @Length(1, 64)
  @Matches(/^\S(.*\S)?$/, {
    message: 'patientNumber must not have surrounding whitespace',
  })
  patientNumber!: string;

  @ApiProperty({
    description:
      "The hospital's own visit number for this encounter, created before this call.",
    example: 'V-100',
    minLength: 1,
    maxLength: 64,
  })
  @IsString()
  @Length(1, 64)
  @Matches(/^\S(.*\S)?$/, {
    message: 'visitNumber must not have surrounding whitespace',
  })
  visitNumber!: string;
}
