import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { decodeCursor, type Cursor } from '../inbox.cursor';

export const MAX_RECIPIENTS = 50;
export const MAX_SUBJECT_LENGTH = 120;
export const MAX_BODY_LENGTH = 4000;
export const THREAD_PAGE = { default: 30, max: 50 } as const;
export const MESSAGE_PAGE = { default: 50, max: 200 } as const;
export const THREAD_KINDS = ['messages', 'reports'] as const;
export type ThreadKind = (typeof THREAD_KINDS)[number];

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const toCursor = ({ value }: { value: unknown }) =>
  value === undefined ? undefined : decodeCursor(value);

export class SendMessageDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_BODY_LENGTH)
  body: string;
}

export class CreateThreadDto extends SendMessageDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_RECIPIENTS)
  @ArrayUnique()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  recipientIds: string[];

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_SUBJECT_LENGTH)
  subject?: string;
}

export class ThreadPageQuery {
  @IsOptional()
  @IsIn(THREAD_KINDS)
  kind?: ThreadKind;

  @IsOptional()
  @Transform(toCursor)
  cursor?: Cursor;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(THREAD_PAGE.max)
  limit?: number;
}

export class MessagePageQuery {
  @IsOptional()
  @Transform(toCursor)
  before?: Cursor;

  @IsOptional()
  @Transform(toCursor)
  after?: Cursor;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MESSAGE_PAGE.max)
  limit?: number;
}
