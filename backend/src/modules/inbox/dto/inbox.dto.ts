import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export const MAX_RECIPIENTS = 50;
export const MAX_SUBJECT_LENGTH = 120;
export const MAX_BODY_LENGTH = 4000;

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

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
