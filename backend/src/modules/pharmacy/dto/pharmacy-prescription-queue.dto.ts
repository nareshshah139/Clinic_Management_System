import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export enum PrescriptionQueueStatus {
  PENDING = 'pending',
  PARTIAL = 'partial',
  DISPENSED = 'dispensed',
  EXPIRED = 'expired',
}

const toBoolean = ({ value }: { value: unknown }) =>
  value === 'true' || value === true ? true : value === 'false' || value === false ? false : value;

export class QueryPrescriptionQueueDto {
  @ApiPropertyOptional({
    enum: PrescriptionQueueStatus,
    description: 'Derived queue status filter',
  })
  @IsOptional()
  @IsEnum(PrescriptionQueueStatus)
  status?: PrescriptionQueueStatus;

  @ApiPropertyOptional({
    description: 'With status=expired: true keeps only paused tasks, false keeps only the rest',
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  paused?: boolean;

  @ApiPropertyOptional({
    description: 'true keeps only prescriptions that can still be billed (active, unexpired, not dispensed), before pagination. Status counts still cover the whole branch queue',
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  billable?: boolean;

  @ApiPropertyOptional({ description: 'Only this patient\'s prescriptions. Status counts still cover the whole branch queue' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  patientId?: string;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Transform(({ value }) => {
    const parsed = Number.parseInt(String(value), 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  })
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Transform(({ value }) => {
    const parsed = Number.parseInt(String(value), 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  })
  @IsInt()
  @Min(1)
  page?: number = 1;
}

export class ReplacementQuantityDto {
  @ApiPropertyOptional({ description: 'Index of the prescription line being replaced' })
  @Transform(({ value }) => {
    const parsed = Number.parseInt(String(value), 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  })
  @IsInt()
  @Min(0)
  lineIndex: number;

  @ApiPropertyOptional({ description: 'Catalogue product chosen in place of the prescribed one' })
  @IsString()
  @MaxLength(100)
  drugId: string;
}
