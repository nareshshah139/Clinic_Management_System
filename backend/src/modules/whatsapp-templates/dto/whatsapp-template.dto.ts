import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsNotEmpty, IsObject, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const E164 = /^\+[1-9]\d{1,14}$/;

/**
 * @cc [owner:nareshshah139,label:security] whatsapp-template-body-validation
 * Every field of a WhatsApp template request body MUST carry a validation decorator, because the global
 * whitelist pipe drops undeclared fields, and every string MUST have a length limit.
 */
export class CreateTemplateBody {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  touchpoint!: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  language?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20000)
  contentHtml?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  contentText!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  variables?: string[];

  @IsOptional()
  @IsIn(['ME', 'BRANCH'])
  ownerScope?: 'ME' | 'BRANCH';
}

export class UpdateTemplateBody {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  touchpoint?: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  language?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20000)
  contentHtml?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  contentText?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  variables?: string[];

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class GenerateTemplateBody {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  touchpoint!: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  language?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  variables?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  hints?: string;

  @IsOptional()
  @IsIn(['formal', 'friendly', 'concise', 'detailed'])
  tone?: 'formal' | 'friendly' | 'concise' | 'detailed';
}

export class SendTestBody {
  @IsString()
  @Matches(E164, { message: 'to must be in E.164 format' })
  to!: string;

  @IsOptional()
  @IsObject()
  variables?: Record<string, string>;
}
