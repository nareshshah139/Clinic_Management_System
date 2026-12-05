import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
  validate,
} from 'class-validator';
import { UserRole } from '@prisma/client';
import { INBOX_ROLES } from '../inbox.view';
import { MAX_BODY_LENGTH, MAX_SUBJECT_LENGTH } from './inbox.dto';

export const ANNOUNCEMENT_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,79}$/;
export const MAX_AUDIENCE_LIST = 200;

const IsOmittable = () => ValidateIf((_, value) => value !== undefined);

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class AnnouncementAudienceDto {
  @IsOmittable()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(INBOX_ROLES.length)
  @ArrayUnique()
  @IsIn(INBOX_ROLES, { each: true })
  roles?: UserRole[];

  @IsOmittable()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(MAX_AUDIENCE_LIST)
  @ArrayUnique()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  branchIds?: string[];

  @IsOmittable()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(MAX_AUDIENCE_LIST)
  @ArrayUnique()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  userIds?: string[];
}

export class AnnouncementDto {
  @IsString()
  @Matches(ANNOUNCEMENT_KEY_PATTERN)
  key: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_SUBJECT_LENGTH)
  subject: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_BODY_LENGTH)
  body: string;

  @IsObject()
  @ValidateNested()
  @Type(() => AnnouncementAudienceDto)
  audience: AnnouncementAudienceDto;

  @IsOmittable()
  @IsBoolean()
  dryRun?: boolean;
}

const invalidBody = new ValidationPipe().createExceptionFactory();

export async function parseAnnouncement(
  body: unknown,
): Promise<AnnouncementDto> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestException('Send a JSON object');
  }
  const dto = plainToInstance(AnnouncementDto, body);
  const errors = await validate(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  if (errors.length > 0) throw invalidBody(errors);
  return dto;
}
