import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { STOCK_UNITS } from '../../../common/stock-unit';
import {
  ArrayMinSize,
  ArrayMaxSize,
  Equals,
  IsArray,
  IsBoolean,
  IsDefined,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { IsCalendarDate } from '../../../shared/dates/calendar-date';

export class SavePharmacyPurchaseSupplierDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @MinLength(2)
  name: string;

  @Transform(({ value }) => typeof value === 'string' ? value.trim().toUpperCase() : value)
  @Matches(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/)
  gstNumber: string;

  @Equals(true, { message: 'Check the supplier name and GSTIN against the original invoice before saving.' })
  verified: boolean;
}

export class CorrectPharmacyPurchaseSupplierGstinDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim().toUpperCase() : value)
  @Matches(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/)
  gstNumber: string;

  @IsString()
  @MaxLength(40)
  expectedGstNumber: string;

  @IsDateString()
  expectedUpdatedAt: string;

  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason: string;

  @Equals(true, { message: 'Verify the corrected supplier GSTIN against the original invoice.' })
  verified: boolean;
}

export enum PharmacyPurchaseBillTypeDto {
  CASH = 'CASH',
  CREDIT = 'CREDIT',
}

export enum PharmacyPurchaseInvoiceSourceDto {
  MANUAL = 'MANUAL',
  OCR = 'OCR',
  CSV = 'CSV',
  GMAIL = 'GMAIL',
}

export enum PharmacyPurchaseMasterActionDto {
  MATCH_EXISTING = 'MATCH_EXISTING',
  CREATE_NEW = 'CREATE_NEW',
}

const toNumber = ({ value }: { value: unknown }) => {
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : value;
  }
  return value;
};

const toOptionalNumber = ({ value }: { value: unknown }) => {
  if (value === '' || value === null || value === undefined) return undefined;
  return toNumber({ value });
};

export class ImportPharmacyPurchaseInvoiceDto {
  @ApiProperty({ description: 'Client-generated UUID persisted before dispatch, reused only for the same attempt' })
  @IsUUID()
  attemptId: string;

  @ApiPropertyOptional({ description: 'Operator-confirmed date the invoiced goods were received', example: '2026-09-12' })
  @IsOptional()
  @IsCalendarDate()
  goodsReceivedDate?: string;
}

export class CreatePharmacyPurchaseInvoiceItemDto {
  @IsOptional()
  @IsIn(['MEDICINE', 'COSMETIC', 'CONSUMABLE'])
  productKind?: 'MEDICINE' | 'COSMETIC' | 'CONSUMABLE';

  @IsOptional()
  @IsString()
  @Matches(/^[a-zA-Z0-9_-]{1,64}:[0-9]{1,3}$/)
  ocrSourceRef?: string;

  @ApiPropertyOptional({ description: 'Machine-read line this row came from: <documentId>:<readId>:<index>' })
  @IsOptional()
  @IsString()
  @Matches(/^[a-zA-Z0-9_-]{1,64}:[a-zA-Z0-9_-]{1,64}:[0-9]{1,3}$/)
  ocrLineKey?: string;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsInt()
  @Min(1)
  serialNumber?: number;

  @ApiPropertyOptional({ description: 'A saved product with no pack that staff chose for this line; saving the bill records the line pack on it' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  recordPackOnProduct?: string;

  @ApiProperty({ example: 'Azithral 500 Tablet' })
  @IsString()
  productName: string;

  @ApiPropertyOptional({ example: 'Alembic Pharmaceuticals', description: 'Optional; leave blank when not printed or known' })
  @IsOptional()
  @IsString()
  manufacturer?: string;

  @ApiProperty({ example: 'Strip of 3' })
  @IsString()
  packSize: string;

  @ApiProperty({ example: 'Tablet' })
  @IsString()
  packUnitType: string;

  @ApiPropertyOptional({ example: 'Tube', description: 'Stock unit the scan judged most likely from the product name and pack, when the bill prints none' })
  @IsOptional()
  @IsIn(STOCK_UNITS.map((unit) => unit.label))
  likelyPackUnitType?: string;

  @ApiProperty({ example: '3004' })
  @IsString()
  hsnCode: string;

  @ApiProperty({ example: 'AZT2401' })
  @IsString()
  batchNumber: string;

  @ApiProperty({ example: 12 })
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(12)
  expiryMonth: number;

  @ApiProperty({ example: 2027 })
  @Transform(toNumber)
  @IsInt()
  @Min(2020)
  @Max(2100)
  expiryYear: number;

  @ApiProperty({ example: 20 })
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  quantityPurchased: number;

  @ApiPropertyOptional({ example: 2, default: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  freeQuantity?: number = 0;

  @ApiProperty({ example: 78 })
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  mrp: number;

  @ApiPropertyOptional({ example: 72 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  oldMrp?: number;

  @ApiProperty({ example: 10 })
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  @Max(100)
  discountPercent: number;

  @ApiPropertyOptional({ example: 2, default: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  @Max(100)
  specialDiscountPercent?: number = 0;

  @IsOptional() @Transform(toOptionalNumber) @IsNumber() @Min(0) schemeAmount?: number = 0;

  @ApiProperty({ example: 52.5 })
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  purchaseRate: number;

  @ApiProperty({ example: 1050 })
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  taxableAmount: number;

  @ApiPropertyOptional({ example: 6, default: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  @Max(100)
  cgstPercent?: number = 0;

  @ApiPropertyOptional({ example: 6, default: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  @Max(100)
  sgstPercent?: number = 0;

  @ApiPropertyOptional({ example: 0, default: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  @Max(100)
  igstPercent?: number = 0;

  @ApiProperty({ example: 126 })
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  gstAmount: number;

  @ApiProperty({ example: 1176 })
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  lineTotal: number;

  @ApiPropertyOptional({ example: 0.94 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  @Max(1)
  ocrConfidence?: number;

  @ApiPropertyOptional({
    type: [String],
    example: ['low_confidence_batchNumber'],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  ocrFlags?: string[];
}

export class CreatePharmacyPurchaseInvoiceDto {
  @ApiPropertyOptional({ description: 'Archived original upload to link to this invoice' })
  @IsOptional()
  @IsString()
  sourceDocumentId?: string;

  @IsOptional() @IsArray() @IsString({ each: true }) sourceDocumentIds?: string[];
  @IsOptional() @IsString() workflowReceiptId?: string;

  @ApiProperty({ example: 'Linae Distributors' })
  @IsString()
  distributorName: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  distributorAddress?: string;

  @ApiProperty({ example: '36ABCDE1234F1Z5' })
  @IsString()
  @Matches(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/)
  distributorGstin: string;

  @ApiProperty({ example: 'TS/HYD/20B/12345' })
  @IsString()
  distributorDlNo: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  distributorFoodLicense?: string;

  @ApiProperty({ example: 'LD-2026-0001' })
  @IsString()
  invoiceNumber: string;

  @ApiProperty({ example: '2026-03-01' })
  @IsCalendarDate()
  invoiceDate: string;

  @ApiPropertyOptional({ example: '2026-03-02' })
  @IsOptional()
  @IsCalendarDate()
  goodsReceivedDate?: string;

  @ApiProperty({ enum: PharmacyPurchaseBillTypeDto })
  @IsEnum(PharmacyPurchaseBillTypeDto)
  billType: PharmacyPurchaseBillTypeDto;

  @ApiPropertyOptional({ example: '2026-04-15' })
  @IsOptional()
  @IsCalendarDate()
  dueDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  eWayBillNo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  casesTransport?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  lrNo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  salesmanName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  salesmanContact?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  buyerCode?: string;

  @ApiPropertyOptional({ description: 'Doctor reference, only when printed on the supplier invoice' })
  @IsOptional()
  @IsString()
  doctorNameOrRegNo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  urcCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  handwrittenNotes?: string;

  @ApiPropertyOptional({
    enum: PharmacyPurchaseInvoiceSourceDto,
    default: PharmacyPurchaseInvoiceSourceDto.MANUAL,
  })
  @IsOptional()
  @IsEnum(PharmacyPurchaseInvoiceSourceDto)
  source?: PharmacyPurchaseInvoiceSourceDto =
    PharmacyPurchaseInvoiceSourceDto.MANUAL;

  @ApiProperty({ example: 1200 })
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  grossAmount: number;

  @ApiPropertyOptional({ example: 100, default: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  tradeDiscount?: number = 0;

  @ApiPropertyOptional({ example: 0, default: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  specialDiscount?: number = 0;

  @ApiPropertyOptional({ example: 0, default: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  cashDiscount?: number = 0;

  @ApiPropertyOptional({ example: 0, default: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  damageAdjustment?: number = 0;

  @ApiPropertyOptional({ example: 0, default: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  visibilityAmount?: number = 0;

  @ApiPropertyOptional({ example: 0, default: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  creditDebitAdjustment?: number = 0;

  @ApiProperty({ example: 1100 })
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  taxableAmount: number;

  @ApiPropertyOptional({ example: 66, default: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  totalCgst?: number = 0;

  @ApiPropertyOptional({ example: 66, default: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  totalSgst?: number = 0;

  @ApiPropertyOptional({ example: 0, default: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  totalIgst?: number = 0;

  @ApiProperty({ example: 132 })
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  totalGst: number;

  @ApiPropertyOptional({ example: 0, default: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  tcsAmount?: number = 0;

  @ApiPropertyOptional({ example: 0, default: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  rounding?: number = 0;

  @ApiProperty({ example: 1232 })
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  netPayable: number;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  ocrFlags?: string[];

  @ApiProperty({ type: [CreatePharmacyPurchaseInvoiceItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreatePharmacyPurchaseInvoiceItemDto)
  items: CreatePharmacyPurchaseInvoiceItemDto[];
}

export class UpdatePharmacyPurchaseInvoiceDraftDto extends CreatePharmacyPurchaseInvoiceDto {
  @ApiProperty({ description: 'The updatedAt value of the draft being edited' })
  @IsDateString()
  expectedUpdatedAt: string;
}

export class QueryPharmacyPurchaseInvoiceDto {
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsIn(['MANUAL','OCR','CSV','GMAIL']) source?: string;
  @IsOptional() @IsString() unposted?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  distributorGstin?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  status?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({ default: 'invoiceDate' })
  @IsOptional()
  @IsIn([
    'invoiceDate',
    'createdAt',
    'updatedAt',
    'netPayable',
    'invoiceNumber',
    'status',
  ])
  sortBy?: string = 'invoiceDate';

  @ApiPropertyOptional({ default: 'desc' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'desc';
}

export class QueryPharmacyPurchaseAnalyticsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  distributorGstin?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  productName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  hsnCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ default: 5 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  @Max(100)
  minDiscountDropPercent?: number = 5;

  @ApiPropertyOptional({ default: 25 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 25;
}

export class ReopenPharmacyPurchaseInvoiceDto {
  @ApiProperty({ description: 'The saved revision being reopened for correction' })
  @IsDateString()
  expectedUpdatedAt: string;

  @ApiProperty({ description: 'Operator reason for correcting the reviewed invoice' })
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason: string;
}

export class ReviewPharmacyPurchaseInvoiceDto {
  @ApiProperty({ description: 'The updatedAt value of the invoice being reviewed' })
  @IsDateString()
  expectedUpdatedAt: string;

  @ApiPropertyOptional({ example: '2026-03-02' })
  @IsOptional()
  @IsCalendarDate()
  goodsReceivedDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  handwrittenNotes?: string;
}

export class SuggestPharmacyPurchaseMasterMatchesDto {
  @ApiProperty({ type: [CreatePharmacyPurchaseInvoiceItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreatePharmacyPurchaseInvoiceItemDto)
  items: CreatePharmacyPurchaseInvoiceItemDto[];

  @ApiPropertyOptional({ description: 'Supplier GSTIN read from the invoice; ranks products chosen earlier for this supplier' })
  @IsOptional()
  @IsString()
  @MaxLength(15)
  supplierGstin?: string;
}

export class QueryPurchaseLearningMetricsDto {
  @IsOptional() @IsDateString({ strict: true }) from?: string;
  @IsOptional() @IsDateString({ strict: true }) to?: string;
}

export class ForgetPurchaseLessonDto {
  @ApiProperty({ description: 'Lesson key from GET learning/lessons' })
  @IsString()
  @MinLength(5)
  @MaxLength(600)
  lessonKey: string;
}

export class PurchaseProductCatalogDto {
  @IsIn(['MEDICINE', 'COSMETIC', 'CONSUMABLE'])
  productKind: 'MEDICINE' | 'COSMETIC' | 'CONSUMABLE';

  @IsOptional()
  @IsString()
  composition1?: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  dosageForm?: string;

  @IsOptional()
  @IsString()
  strength?: string;

  @IsOptional()
  @IsBoolean()
  requiresPrescription?: boolean;
}

export class PurchaseProductKindDto {
  @IsIn(['COSMETIC', 'CONSUMABLE'])
  productKind: 'COSMETIC' | 'CONSUMABLE';
}

export class ConfirmPharmacyPurchaseMasterDto {
  @IsOptional()
  @IsBoolean()
  mismatchAcknowledged?: boolean;

  @ApiProperty({ enum: PharmacyPurchaseMasterActionDto })
  @IsEnum(PharmacyPurchaseMasterActionDto)
  action: PharmacyPurchaseMasterActionDto;

  @ApiPropertyOptional({ example: 'drug-123' })
  @IsOptional()
  @IsString()
  drugId?: string;

  @ApiProperty({ type: CreatePharmacyPurchaseInvoiceItemDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => CreatePharmacyPurchaseInvoiceItemDto)
  item: CreatePharmacyPurchaseInvoiceItemDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => PurchaseProductCatalogDto)
  catalog?: PurchaseProductCatalogDto;
}

export class RejectPharmacyPurchaseInvoiceDto extends ReopenPharmacyPurchaseInvoiceDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  declare reason: string;
}

/**
 * @cc [owner:nareshshah139,label:validation] unlinked-import-evidence
 * Unlinked recovery MUST carry a persisted UUID, explicit legacy intent and a nonempty reason;
 * original references MUST be bounded and validated against the authenticated branch by the service.
 */
export class RecoverUnlinkedPurchaseImportDto {
  @IsUUID() recoveryId: string;
  @IsBoolean() legacy: boolean;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(128) invoiceId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(128, { each: true }) sourceDocumentIds?: string[];
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @MinLength(1) @MaxLength(500) reason: string;
}

export class RecoverDelegatedPurchaseImportDto {
  @IsUUID() attemptId: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(128) originalActorId?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(128) invoiceId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MinLength(1, { each: true }) @MaxLength(128, { each: true }) sourceDocumentIds?: string[];
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @MinLength(1) @MaxLength(500) reason: string;
}
