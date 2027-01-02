import { PurchaseImportRecovery, PurchaseImportFence, claimPurchaseImport, bindPurchaseImport, preparePurchaseWrite } from './purchase-import-recovery';
import { checkedProductQuery, matchProductSearch, normalizeProductSearch, ocrProductSearchQuery, partialProductMatch, searchPackKey } from '../../shared/search/product-search';
import { autocompleteDrugCatalog, findDrugSearchCandidates, loadReviewedProductAliases, searchableDrug, DrugSearchCandidate } from '../../shared/search/drug-search';
import { recentViewer } from '../../shared/search/recent-views';
import { calendarDateMessage, isCalendarDate } from '../../shared/dates/calendar-date';
import { hasPurchaseNameEvidence, identityWords, purchaseFormsConflict, purchaseFormsShared, purchaseMatchMismatches, namesCross } from './purchase-match-safety';
import { Prisma } from '@prisma/client';
import { alignPurchaseSource, matchingSourceRows, readPurchaseSourcePages, PurchaseSourceMap } from './purchase-invoice-source';
import { markScan } from './purchase-scan-progress';
import { purchaseCatalogData, purchaseCatalogIssues, purchaseFieldNames, purchaseInventoryClassification, purchaseKindCanBeSet, purchaseKindData, purchaseProductKind } from './purchase-product-catalog';
import { batchUnitLabel, canonicalPurchasePack, isPackContentUnit, normalizedIdentity, purchaseNameKey, purchasePackLabel, siblingUnitLabel, verifyPurchaseRead, type UnitLabelSource } from './purchase-invoice-identity';
import { compactNameMatches, sameNameDifferences } from './purchase-name-lookup';
import { gstinCheckDigitHolds } from './gstin-check-digit';
import { AppliedLesson, applyLessonsToDraft, buildOcrRead, buildOutcomeExamples, CatalogueChange, CatalogueDrug, LearningExampleRow, lessonLookupKeys, Origin, pickOcrRead, productRawKey, PurchaseOcrRead, trustedLessonsEnabled } from './purchase-learning';
import { forgetPurchaseLesson, LearnedBoosts, listPurchaseLessons, loadPurchaseLearnedAliases, loadPurchaseLessons, purchaseLearningMetrics, recordPurchaseOutcome } from './purchase-learning.repository';
import { locatedRowsForKeptLines, REPEATED_COPY_FLAG, repeatedLineSets, totalsCoverOneSet } from './purchase-invoice-copies';
import { PURCHASE_INVOICE_EXTRACTION_PROMPT, PURCHASE_INVOICE_VERIFICATION_PROMPT, PURCHASE_INVOICE_SOURCE_PROMPT, PURCHASE_INVOICE_OCR_PROMPT_VERSION } from './purchase-invoice-ocr.prompts';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { fileTypeFromBuffer } from 'file-type';
import { createHash } from 'crypto';
import { plainToInstance } from 'class-transformer';
import { validate, ValidationError } from 'class-validator';
import { extractWithCodexOAuth, purchaseOcrCodexConfig } from '../../shared/codex/codex-oauth';
import sharp from 'sharp';
import type { Express } from 'express';
import { permissionGrants, userGrants } from '../../shared/access/permission-grants';
import { PrismaService } from '../../shared/database/prisma.service';
import { fitsSavedPack, holdsOneItem, namesOnePiece, recordedPackSize, recordsPackSize } from '../../shared/pack-size';
import { doseRule } from './pharmacy-billing-quantity';
import { STOCK_UNITS, STOCK_UNIT_CHOICES, sameStockUnit, stockUnitChoice, stockUnitFor, stockUnitLabel } from '../../common/stock-unit';
import { clinicDayOf, clinicDayRange, clinicDayStart } from './register-utils';
import { STANDARD_GST_SLABS } from './gst-slabs';
import {
  ConfirmPharmacyPurchaseMasterDto,
  CreatePharmacyPurchaseInvoiceDto,
  CreatePharmacyPurchaseInvoiceItemDto,
  PharmacyPurchaseBillTypeDto,
  PharmacyPurchaseInvoiceSourceDto,
  PharmacyPurchaseMasterActionDto,
  QueryPharmacyPurchaseAnalyticsDto,
  QueryPharmacyPurchaseInvoiceDto,
  ReviewPharmacyPurchaseInvoiceDto,
  UpdatePharmacyPurchaseInvoiceDraftDto,
  ReopenPharmacyPurchaseInvoiceDto,
  SavePharmacyPurchaseSupplierDto,
  CorrectPharmacyPurchaseSupplierGstinDto,
  PurchaseProductCatalogDto,
} from './dto/pharmacy-purchase-invoice.dto';

type PurchaseInvoiceStatus =
  | 'DRAFT'
  | 'OCR_REVIEW_REQUIRED'
  | 'RECONCILIATION_FAILED'
  | 'REVIEWED'
  | 'STOCK_COMMITTED'
  | 'CANCELLED';

type PurchaseValidationResult = {
  status: PurchaseInvoiceStatus;
  unresolvedOcrFlags: number;
  reconciliationIssues: string[];
};

const SOURCE_BUDGET_UNDER_PROXY_TIMEOUT_MS = 240_000;
type OcrPages = { imageDataUrls: string[]; pageCount: number; flags: string[] };
type PreparedOcrUpload = Express.Multer.File & { ocrPages?: OcrPages };
type PurchaseAutomationStatus = 'NOT_SAVED' | 'SAVED_FOR_REVIEW' | 'STOCK_COMMITTED' | 'DUPLICATE';
type PurchaseAutomationResult = { invoice: any; automation: { status: PurchaseAutomationStatus; issues: string[] } };

type PurchaseStockQuantities = {
  purchasedQuantity: number;
  freeQuantity: number;
  totalQuantity: number;
};

type AnalyticsLine = {
  invoice: any;
  item: any;
  discountPercent: number;
  purchasedQuantity: number;
  freeQuantity: number;
  totalQuantity: number;
  taxableAmount: number;
  gstAmount: number;
  lineTotal: number;
};

type GstRates = { cgstPercent: number; sgstPercent: number; igstPercent: number };

type MasterMatchDrug = {
  type?: string;
  requiresPrescription?: boolean | null;
  id: string;
  name: string;
  price: number;
  manufacturerName: string;
  packSizeLabel: string;
  composition1?: string | null;
  composition2?: string | null;
  category?: string | null;
  dosageForm?: string | null;
  strength?: string | null;
};

const PURCHASE_SUPPLIER = { id: true, name: true, gstNumber: true, creditDays: true, updatedAt: true } as const;
const STOCK_UNIT_CONFLICT_ADVICE = 'If it does not, or that unit is wrong, do not add stock; report it. If the review is already saved, reopen it first.';
const PACK_CONFLICT_ADVICE = 'Otherwise do not add stock; report it. If the review is already saved, reopen it first.';

@Injectable()
export class PharmacyPurchaseInvoiceService {
  /**
   * @cc [owner:nareshshah139,label:product] purchase-reconciliation-tolerance
   * Monetary reconciliation MUST accept differences up to and including INR 1 after rounding
   * each amount to paise, comparing whole paise so a difference of exactly INR 1.00 is never read as
   * more. PurchaseReviewSummary MUST use the same limit for its comparison notice.
   */
  private readonly tolerance = 1;
  private readonly logger = new Logger(PharmacyPurchaseInvoiceService.name);
  private readonly documentMetadata = {
    id: true, fileName: true, mimeType: true, sizeBytes: true, sha256: true,
    createdAt: true, purchaseInvoiceId: true, uploadedBy: true,
  } as const;

  constructor(private prisma: PrismaService) {}

  /**
   * @cc [owner:nareshshah139,label:security;product] purchase-scoped-grants
   * Purchase capabilities MUST use the shared permission matcher: a scoped wildcard grants its
   * scope and everything nested under it, and a pharmacist holds the pharmacy and inventory scopes.
   */
  async capabilities(user: { id: string; role: string }) {
    const dbUser = await this.prisma.user.findUnique({ where: { id: user.id }, select: { role: true, permissions: true, revokedPermissions: true } });
    const role = dbUser?.role;
    const universal = user.role === 'OWNER' || role === 'ADMIN' || role === 'DOCTOR';
    const eligible = universal || ['RECEPTION', 'PHARMACIST'].includes(user.role);
    const roleRecord = dbUser ? await this.prisma.role.findFirst({ where: { name: role }, select: { permissions: true } }) : null;
    const permissions = dbUser ? userGrants(dbUser, roleRecord?.permissions) : permissionGrants([]);
    const has = (...keys: string[]) => eligible && (universal || keys.some(key => permissions.has(key)));
    const read = has('pharmacy:purchase-invoice:read', 'inventory:po:read');
    const create = has('pharmacy:purchase-invoice:create', 'inventory:po:create');
    const review = has('pharmacy:purchase-invoice:review', 'inventory:po:update');
    const commit = has('pharmacy:purchase-invoice:commit-stock', 'inventory:transaction:create');
    return { read, create, review, commit, automate: create && review && commit,
      saveSupplier: create && has('inventory:supplier:create'),
      editSupplier: create && has('inventory:supplier:update'),
      sourceHighlights: true, catalogDetails: true, reopenReview: create && review, editProduct: create && has('pharmacy:drug:update') };
  }

  /**
   * @cc [owner:nareshshah139,label:security;product] supplier-directory-revision
   * Invoice supplier choices MUST include only active records in the requested branch and their
   * saved revision so corrections can detect intervening edits.
   */
  async purchaseSuppliers(branchId: string) {
    return this.prisma.supplier.findMany({ where: { branchId, isActive: true },
      select: PURCHASE_SUPPLIER, orderBy: { name: 'asc' } });
  }

  /**
   * @cc [owner:nareshshah139,label:security;product] supplier-gstin-correction-boundary
   * A verified correction MUST affect only the active supplier in the authenticated branch.
   * Stale revisions, GSTINs that fail their check digit, and GSTINs assigned to another branch-local
   * supplier MUST fail before writes. Retrying an already-applied GSTIN MUST NOT write another correction.
   */
  /**
   * @cc [owner:nareshshah139,label:product] supplier-gstin-correction-audit
   * The supplier GSTIN and its actor, reason, previous value and new value audit MUST commit
   * atomically. Existing invoices, payments, balances and stock MUST remain unchanged.
   */
  async correctPurchaseSupplierGstin(id: string, dto: CorrectPharmacyPurchaseSupplierGstinDto, branchId: string, userId: string) {
    const gstNumber = dto.gstNumber?.trim().toUpperCase();
    const reason = dto.reason?.trim();
    const expectedAt = new Date(dto.expectedUpdatedAt);
    if (!userId || !branchId || dto.verified !== true || typeof dto.expectedGstNumber !== 'string' ||
        !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstNumber || '') ||
        !reason || reason.length < 3 || reason.length > 300 || !Number.isFinite(expectedAt.getTime())) {
      throw new BadRequestException('Enter a valid GSTIN and correction reason, then verify the new value against the original invoice.');
    }
    this.requireGstinCheckDigit(gstNumber);
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`purchase-supplier:${branchId}`}))`;
      const supplier = await tx.supplier.findFirst({ where: { id, branchId, isActive: true }, select: PURCHASE_SUPPLIER });
      if (!supplier) throw new NotFoundException('Active supplier not found in this branch.');
      if (supplier.gstNumber === gstNumber) return supplier;
      if (supplier.updatedAt.getTime() !== expectedAt.getTime() || (supplier.gstNumber || '') !== dto.expectedGstNumber) {
        throw new ConflictException('The saved supplier changed. Reload the supplier list and verify the correction again.');
      }
      const suppliers = await tx.supplier.findMany({ where: { branchId, id: { not: id } }, select: { gstNumber: true } });
      if (suppliers.some(other => other.gstNumber?.trim().toUpperCase() === gstNumber)) {
        throw new ConflictException('Another supplier already uses this GSTIN. Select the correct supplier or resolve the duplicate before correcting it.');
      }
      const claim = await tx.supplier.updateMany({
        where: { id, branchId, isActive: true, updatedAt: expectedAt, gstNumber: supplier.gstNumber },
        data: { gstNumber },
      });
      if (claim.count !== 1) throw new ConflictException('The saved supplier changed. Reload the supplier list and verify the correction again.');
      await tx.auditLog.create({ data: {
        entity: 'Supplier', entityId: id, userId, action: 'GSTIN_CORRECTED',
        oldValues: JSON.stringify({ branchId, name: supplier.name, gstNumber: supplier.gstNumber }),
        newValues: JSON.stringify({ branchId, name: supplier.name, gstNumber, reason, verified: true }),
      } });
      return tx.supplier.findFirstOrThrow({ where: { id, branchId }, select: PURCHASE_SUPPLIER });
    });
  }

  /**
   * @cc [owner:nareshshah139,label:product] verified-supplier-save
   * A verified supplier save MUST reuse one exact active identity or create a new branch-local
   * identity, returning its revision. Conflicting or inactive identities, and a GSTIN that fails its
   * check digit, MUST fail without writes; the check-digit failure MUST be a 400 that names the GSTIN.
   */
  async savePurchaseSupplier(dto: SavePharmacyPurchaseSupplierDto, branchId: string) {
    const name = dto.name?.trim();
    const gstNumber = dto.gstNumber?.trim().toUpperCase();
    if (!name || name.length < 2 || !normalizedIdentity(name) ||
        !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstNumber || '') || dto.verified !== true) {
      throw new BadRequestException('Enter a supplier name and valid GSTIN, then confirm both against the original invoice.');
    }
    this.requireGstinCheckDigit(gstNumber);
    return this.prisma.$transaction(async tx => {
      // Serialize invoice-page saves per branch so retries/concurrent reviewers
      // reuse the supplier rather than creating ambiguous duplicate matches.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`purchase-supplier:${branchId}`}))`;
      const suppliers = await tx.supplier.findMany({ where: { branchId },
        select: { ...PURCHASE_SUPPLIER, isActive: true } });
      const related = suppliers.filter(supplier => normalizedIdentity(supplier.name) === normalizedIdentity(name) ||
        supplier.gstNumber?.trim().toUpperCase() === gstNumber);
      const exact = related.filter(supplier => supplier.isActive && normalizedIdentity(supplier.name) === normalizedIdentity(name) &&
        supplier.gstNumber?.trim().toUpperCase() === gstNumber);
      if (exact.length === 1) {
        const { id, name, gstNumber, creditDays, updatedAt } = exact[0];
        return { id, name, gstNumber, creditDays, updatedAt };
      }
      if (related.length) throw new ConflictException(
        'A supplier with this name or GSTIN already exists. Select the matching active supplier here, or ask a supplier administrator to correct or reactivate its record. You can still verify this invoice through manual review.');
      return tx.supplier.create({ data: { branchId, name, gstNumber, isActive: true }, select: PURCHASE_SUPPLIER });
    });
  }

  private requireGstinCheckDigit(gstNumber: string | undefined) {
    if (!gstNumber || !gstinCheckDigitHolds(gstNumber)) {
      throw new BadRequestException(`GSTIN ${gstNumber} fails its check digit. It was probably misread or mistyped: compare it character by character with the original invoice.`);
    }
  }

  private async supplierIssues(tx: any, dto: CreatePharmacyPurchaseInvoiceDto, branchId: string): Promise<string[]> {
    const suppliers = await tx.supplier.findMany({ where: { branchId, isActive: true }, select: { id: true, name: true, gstNumber: true } });
    const matches = suppliers.filter((supplier: any) => normalizedIdentity(supplier.name) === normalizedIdentity(dto.distributorName)
      && supplier.gstNumber?.toUpperCase() === dto.distributorGstin.trim().toUpperCase());
    if (matches.length === 1) return [];
    const sameName = suppliers.filter((supplier: any) => normalizedIdentity(supplier.name) === normalizedIdentity(dto.distributorName));
    return [sameName.length === 1 && sameName[0].gstNumber
      ? `Supplier GSTIN does not match the saved supplier (${sameName[0].gstNumber}). Check the original and select the correct saved supplier.`
      : 'Automatic intake requires one active saved supplier with matching name and GSTIN. Select a saved supplier or review manually.'];
  }

  private async enrichKnownProducts(draft: CreatePharmacyPurchaseInvoiceDto, branchId: string) {
    for (const item of draft.items) {
      const candidates = await this.prisma.drug.findMany({ where: { branchId, isActive: true, isDiscontinued: false,
        name: { equals: item.productName.trim(), mode: 'insensitive' } } });
      let exact = candidates.filter(drug => canonicalPurchasePack(drug.packSizeLabel || '') === canonicalPurchasePack(item.packSize, item.packUnitType)
        && (!item.manufacturer || normalizedIdentity(drug.manufacturerName) === normalizedIdentity(item.manufacturer)));
      if (!exact.length) {
        exact = await compactNameMatches(this.prisma, branchId, item, async ids => (await this.prisma.drug.findMany({ where: { branchId, isActive: true, isDiscontinued: false, id: { in: ids } } }))
          .filter(drug => !item.manufacturer || normalizedIdentity(drug.manufacturerName) === normalizedIdentity(item.manufacturer)));
      }
      if (exact.length !== 1 || !exact[0].packSizeLabel) continue;
      const drug = exact[0];
      item.manufacturer = drug.manufacturerName || '';
      item.packSize = drug.packSizeLabel!;
      if (!item.packUnitType) item.packUnitType = await this.stockedUnit(drug.id, branchId, item) ?? '';
      const settled = ['missing_manufacturer', 'missing_packSize', ...(item.packUnitType ? ['missing_packUnitType'] : [])];
      item.ocrFlags = (item.ocrFlags || []).filter(flag => !settled.includes(flag));
    }
    return draft;
  }

  private async stockedUnit(drugId: string, branchId: string, item: CreatePharmacyPurchaseInvoiceItemDto) {
    const batches: { unit: string; batchNumber: string | null; expiryDate: Date | null; mrp: number | null }[] = await this.prisma.inventoryItem.findMany({
      where: { branchId, drugs: { some: { id: drugId } } }, select: { unit: true, batchNumber: true, expiryDate: true, mrp: true } }) ?? [];
    let expiryDate: Date | undefined;
    try { expiryDate = this.getExpiryDate(item); } catch { expiryDate = undefined; }
    const sameBatch = batches.filter(batch => batch.batchNumber?.trim() === item.batchNumber?.trim() && expiryDate && this.isSamePurchaseBatch(batch, item, expiryDate));
    const units = [...new Set((sameBatch.length ? sameBatch : batches).map(batch => batch.unit))];
    if (!units.length || !units.every(unit => sameStockUnit(unit, units[0]))) return undefined;
    return units.length === 1 ? stockUnitLabel(units[0]) : STOCK_UNIT_CHOICES[1].value;
  }

  /**
   * @cc [owner:nareshshah139,label:product;target] purchase-original-byte-retention
   * An accepted invoice upload MUST retain the exact original bytes with branch, hash and file
   * metadata before extraction; OCR failure MUST NOT discard the archived source.
   * Acceptance: INV-10. Validation and open gaps:
   * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
   */
  async archiveOriginal(file: Express.Multer.File, branchId: string, userId?: string) {
    if (!file?.buffer?.length) throw new BadRequestException('No invoice file provided');
    const configuredMb = Number(process.env.PHARMACY_PURCHASE_OCR_MAX_FILE_MB || 25);
    const maxBytes = (Number.isFinite(configuredMb) && configuredMb > 0 ? configuredMb : 25) * 1024 * 1024;
    if (file.buffer.length > maxBytes) throw new BadRequestException('Invoice file exceeds the upload size limit');
    const detected = await fileTypeFromBuffer(file.buffer).catch(() => undefined);
    if (!detected || !(detected.mime === 'application/pdf' || detected.mime.startsWith('image/'))) {
      throw new BadRequestException('Upload a valid photo or PDF invoice');
    }
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const fileName = (file.originalname || `invoice.${detected.ext}`).split(/[\\/]/).pop()!
      .replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 200) || `invoice.${detected.ext}`;
    return this.prisma.pharmacyPurchaseInvoiceDocument.upsert({
      where: { branchId_sha256: { branchId, sha256 } }, update: {},
      create: { branchId, uploadedBy: userId, fileName, mimeType: detected.mime,
        sizeBytes: file.buffer.length, sha256, data: file.buffer },
      select: this.documentMetadata,
    });
  }

  async listUnlinkedDocuments(branchId: string) {
    return this.prisma.pharmacyPurchaseInvoiceDocument.findMany({
      where: { branchId, purchaseInvoiceId: null }, orderBy: { createdAt: 'desc' }, take: 20,
      select: this.documentMetadata,
    });
  }

  async getOriginalDocument(id: string, branchId: string) {
    const document = await this.prisma.pharmacyPurchaseInvoiceDocument.findFirst({ where: { id, branchId } });
    if (!document) throw new NotFoundException('Original invoice document not found');
    return document;
  }

  async getSourceMap(id: string, branchId: string) {
    const document = await this.getOriginalDocument(id, branchId);
    let pageCount = 1;
    if (document.mimeType === 'application/pdf') {
      const { pdf } = await import('pdf-to-img');
      pageCount = (await pdf(Buffer.from(document.data))).length;
    }
    return { sourceMap: document.sourceMap || null, pageCount };
  }

  private readonly sourceJobs = new Map<string, Promise<unknown>>();
  async locateDocumentSources(id: string, branchId: string) {
    const key = `${branchId}:${id}`;
    const running = this.sourceJobs.get(key);
    if (running) return running;
    const job = (async () => {
      const document = await this.getOriginalDocument(id, branchId);
      if (document.sourceMap) return document.sourceMap;
      // Locate older uploads without changing the saved invoice, review state or stock.
      const result = await this.extractDocumentDraft({ buffer: Buffer.from(document.data), size: document.sizeBytes,
        mimetype: document.mimeType, originalname: document.fileName } as Express.Multer.File, branchId, { verify: false });
      if (!result.sourceMap) throw new ServiceUnavailableException('Source locations could not be read. Retry or review the original without highlights.');
      const updated = await this.prisma.pharmacyPurchaseInvoiceDocument.updateMany({ where: { id, branchId, sourceMap: { equals: Prisma.DbNull } }, data: { sourceMap: result.sourceMap as any } });
      return updated.count === 1 ? result.sourceMap : (await this.getOriginalDocument(id,branchId)).sourceMap;
    })();
    this.sourceJobs.set(key,job);
    try { return await job; } finally { this.sourceJobs.delete(key); }
  }

  async getDocumentPreview(id: string, page: number, branchId: string) {
    if (!Number.isInteger(page) || page < 1 || page > 50) throw new BadRequestException('Invalid invoice page');
    const document = await this.getOriginalDocument(id,branchId);
    let buffer: Buffer | undefined;
    if (document.mimeType === 'application/pdf') {
      const { pdf } = await import('pdf-to-img');
      const rendered = await pdf(Buffer.from(document.data), { scale: 2 });
      if (page <= rendered.length) buffer = await rendered.getPage(page);
    } else if (page === 1) buffer = Buffer.from(document.data);
    if (!buffer) throw new NotFoundException('Invoice page not found');
    return Buffer.from((await this.bufferToVisionDataUrl(buffer)).split(',')[1],'base64');
  }

  private readonly conflictInvoiceMetadata = { id: true, invoiceNumber: true, distributorName: true, status: true, workflowReceiptId: true } as const;

  /**
   * @cc [owner:nareshshah139,label:security;state] purchase-source-conflict-recovery
   * A source already owned by another invoice MUST reject the transaction without moving it.
   * Recovery identity and status MUST be disclosed only with read capability and both records in the current branch;
   * unavailable or inaccessible sources MUST return a conflict without invoice details.
   */
  private async linkOriginal(tx: any, documentId: string, invoiceId: string, branchId: string, canReadExisting = false) {
    const linked = await tx.pharmacyPurchaseInvoiceDocument.updateMany({
      where: { id: documentId, branchId, OR: [{ purchaseInvoiceId: null }, { purchaseInvoiceId: invoiceId }] },
      data: { purchaseInvoiceId: invoiceId },
    });
    if (linked.count === 1) return;
    const document = canReadExisting ? await tx.pharmacyPurchaseInvoiceDocument.findFirst({
      where: { id: documentId, branchId }, select: { purchaseInvoiceId: true },
    }) : null;
    const existing = document?.purchaseInvoiceId ? await tx.pharmacyPurchaseInvoice.findFirst({
      where: { id: document.purchaseInvoiceId, branchId }, select: this.conflictInvoiceMetadata,
    }) : null;
    if (existing) throw new ConflictException({
      code: 'PURCHASE_SOURCE_ALREADY_LINKED',
      message: 'This PDF or image is already attached to an existing invoice. Open that invoice to continue; it cannot be attached to a new invoice.',
      existingInvoiceId: existing.id, existingInvoice: existing,
    });
    throw new ConflictException({ code: 'PURCHASE_SOURCE_UNAVAILABLE', message: 'The original document is unavailable or already attached to another invoice. Ask a colleague with invoice read permission to check it.' });
  }

  private async extractArchivedDocument(file: Express.Multer.File, branchId: string, sourceDocument: Awaited<ReturnType<PharmacyPurchaseInvoiceService['archiveOriginal']>>) {
    try {
      const extracted = await this.extractDocumentDraft(file, branchId);
      markScan('matching');
      let sourceMap = extracted.sourceMap;
      if (sourceMap) {
        const updated = await this.prisma.pharmacyPurchaseInvoiceDocument.updateMany({
          where: { id: sourceDocument.id, branchId, sourceMap: { equals: Prisma.DbNull } }, data: { sourceMap: sourceMap as any },
        });
        if (updated.count !== 1) sourceMap = (await this.getOriginalDocument(sourceDocument.id,branchId)).sourceMap as unknown as PurchaseSourceMap;
      }
      if (sourceMap?.rows) {
        const indexes = matchingSourceRows(extracted.draft.items,sourceMap.rows.map(row=>row.values));
        extracted.draft.items.forEach((item,index)=>{
          item.ocrSourceRef = indexes[index] === undefined ? undefined : `${sourceDocument.id}:${sourceMap!.rows[indexes[index]!].index}`;
        });
      }
      const learned = await this.applyLearnedCorrections(extracted, sourceDocument.id, branchId);
      extracted.draft = learned.draft;
      await this.prisma.auditLog.create({ data: { entity: 'PharmacyPurchaseInvoiceDocument', entityId: sourceDocument.id,
        userId: sourceDocument.uploadedBy, action: 'OCR_EXTRACTED', newValues: JSON.stringify({ branchId, lineCount: extracted.draft.items.length, sourceMapAvailable: !!sourceMap,
          lessonsApplied: learned.learning.applied.map(({ slot, field, tier, lessonKey }) => ({ slot, field, tier, lessonKey })) }) } });
      return { ...extracted, draft: { ...extracted.draft, sourceDocumentId: sourceDocument.id }, sourceDocument, learning: learned.learning };
    } catch (error) {
      await this.prisma.auditLog.create({ data: { entity: 'PharmacyPurchaseInvoiceDocument', entityId: sourceDocument.id,
        userId: sourceDocument.uploadedBy, action: 'OCR_FAILED', newValues: JSON.stringify({ branchId, originalRetained: true, error: error instanceof HttpException ? error.message : 'Extraction unavailable' }) } });
      throw new HttpException({
        message: error instanceof HttpException ? error.message : 'Invoice extraction failed. The original upload is saved; retry or enter the invoice details manually.',
        sourceDocument,
      }, error instanceof HttpException ? error.getStatus() : 500);
    }
  }

  private async applyLearnedCorrections(extracted: Awaited<ReturnType<PharmacyPurchaseInvoiceService['extractDocumentDraft']>>, documentId: string, branchId: string) {
    const learning: { applied: AppliedLesson[]; suggestions: AppliedLesson[] } = { applied: [], suggestions: [] };
    let read: PurchaseOcrRead | undefined;
    let draft = extracted.draft;
    try {
      ({ read, draft } = buildOcrRead(draft, documentId, extracted.extraction?.promptVersion || PURCHASE_INVOICE_OCR_PROMPT_VERSION));
    } catch (error) {
      this.logger.warn(`Purchase OCR learning skipped: ${error instanceof Error ? error.message : 'invalid read'}`);
    }
    const manufacturers = draft.items.map(item => item.manufacturer);
    draft = await this.enrichKnownProducts(draft, branchId);
    if (!read) return { draft, learning };
    const catalogue: CatalogueChange[] = draft.items.flatMap((item, index) => item.ocrLineKey && normalizedIdentity(item.manufacturer) !== normalizedIdentity(manufacturers[index])
      ? [{ slot: item.ocrLineKey, field: 'manufacturer' as const, to: item.manufacturer || '' }] : []);
    try {
      const gstin = draft.distributorGstin?.trim().toUpperCase() || '';
      const [{ lessons, drugs }, suppliers] = await Promise.all([
        loadPurchaseLessons(this.prisma, branchId, gstin, lessonLookupKeys(draft)),
        gstin ? this.prisma.supplier.findMany({ where: { branchId, isActive: true, gstNumber: { equals: gstin, mode: 'insensitive' } }, select: { name: true, gstNumber: true } }) : [],
      ]);
      const outcome = applyLessonsToDraft(draft, lessons, drugs, { branchId, supplier: suppliers.length === 1 ? suppliers[0] : undefined,
        trustedEnabled: trustedLessonsEnabled(process.env.PHARMACY_PURCHASE_TRUSTED_LESSONS) });
      const saved = await this.prisma.pharmacyPurchaseInvoiceDocument.updateMany({
        where: { id: documentId, branchId, purchaseInvoiceId: null },
        data: { ocrRead: { ...read, applied: outcome.applied, catalogue } as unknown as Prisma.InputJsonValue },
      });
      if (saved.count !== 1) return { draft, learning };
      return { draft: outcome.draft, learning: { applied: outcome.applied, suggestions: outcome.suggestions } };
    } catch (error) {
      this.logger.warn(`Purchase OCR lessons unavailable: ${error instanceof Error ? error.message : 'unknown error'}`);
      return { draft, learning };
    }
  }

  /**
   * @cc [owner:nareshshah139,label:state] durable-ocr-import
   * HTTP automatic imports MUST register their client attempt before extraction. Saved invoices
   * MUST bind to that attempt atomically; all retry responses MUST expose its durable outcome.
   */
  async importWithRecovery(files: Express.Multer.File[], attemptId: string, branchId: string, userId: string, receivedDate?: string, canReadExisting = false) {
    if (!files?.length) throw new BadRequestException('Choose an invoice file');
    const fence = { id: attemptId, branchId, userId };
    const requestHash = createHash('sha256').update(JSON.stringify({ receivedDate: receivedDate || null,
      files: files.map(file => ({ hash: createHash('sha256').update(file.buffer).digest('hex'), mime: file.mimetype })) })).digest('hex');
    return new PurchaseImportRecovery(this.prisma).execute(fence, requestHash,
      () => this.extractMany(files, branchId, userId, true, receivedDate, canReadExisting, fence));
  }

  /**
   * @cc [owner:nareshshah139,label:state;atomicity] reject-unposted-purchase
   * Rejection MUST require a current branch-local unposted revision, actor and reason, retain
   * source/line history and audit CANCELLED atomically. Posted purchases MUST never be cancelled here.
   */
  async rejectUnpostedInvoice(id: string, branchId: string, userId: string, expectedUpdatedAt: string, reason: string) {
    const revision = new Date(expectedUpdatedAt);
    if (!userId || !reason?.trim() || reason.trim().length > 500 || !Number.isFinite(revision.getTime())) throw new BadRequestException('Current revision, authenticated actor and rejection reason are required');
    return this.prisma.$transaction(async tx => {
      const before = await tx.pharmacyPurchaseInvoice.findFirst({ where: { id, branchId } });
      if (!before) throw new NotFoundException('Purchase invoice not found');
      if (before.stockCommittedAt || before.status === 'STOCK_COMMITTED') throw new ConflictException('Posted stock cannot be rejected. Use a linked correction or physical reconciliation.');
      const changed = await tx.pharmacyPurchaseInvoice.updateMany({ where: { id, branchId, stockCommittedAt: null, updatedAt: revision,
        status: { in: ['DRAFT', 'OCR_REVIEW_REQUIRED', 'RECONCILIATION_FAILED', 'REVIEWED'] } }, data: { status: 'CANCELLED' } });
      if (changed.count !== 1) throw new ConflictException('Invoice changed or is already cancelled. Reload its saved status.');
      await this.purchaseAudit(tx, id, branchId, userId, 'REJECTED', { status: before.status }, { status: 'CANCELLED', reason: reason.trim() });
      const invoice = await tx.pharmacyPurchaseInvoice.findFirst({ where: { id, branchId }, include: { documents: { select: this.documentMetadata }, items: { orderBy: { lineNumber: 'asc' } } } });
      return this.formatPurchaseInvoice(invoice);
    });
  }

  recoverUnlinkedImport(id: string, branchId: string, userId: string, input: { legacy: boolean; invoiceId?: string; sourceDocumentIds?: string[]; reason: string }) {
    return new PurchaseImportRecovery(this.prisma).recoverUnlinked({ id, branchId, userId }, input);
  }

  recoverDelegatedImport(actor: { branchId: string; userId: string }, input: {
    attemptId: string; originalActorId?: string; invoiceId?: string; sourceDocumentIds?: string[]; reason: string;
  }) {
    return new PurchaseImportRecovery(this.prisma).recoverDelegated(actor, input);
  }

  resolveImportAttempt(id: string, branchId: string, userId: string) {
    return new PurchaseImportRecovery(this.prisma).resolve({ id, branchId, userId });
  }

  /**
   * @cc [owner:nareshshah139,label:product] multi-page-original-retention
   * Multi-file intake MUST retain each original byte stream before OCR. The assembled page order
   * MUST match upload order; all source documents MUST link to the saved invoice before processing.
   */
  async extractMany(files: Express.Multer.File[], branchId: string, userId: string, automate = false, receivedDate?: string, canReadExisting = false, fence?: PurchaseImportFence) {
    if (!files?.length || files.length > 10 || files.reduce((n,f)=>n+f.size,0)>100*1024*1024) throw new BadRequestException('Choose 1–10 files totalling at most 100 MB');
    if (files.length === 1) return automate ? this.importFromDocument(files[0],branchId,userId,receivedDate,[],canReadExisting,fence) : this.extractDraftFromDocument(files[0],branchId,userId);
    const originals=[] as any[];for(const file of files)originals.push(await this.archiveOriginal(file,branchId,userId));
    if(originals.some(d=>d.purchaseInvoiceId))throw new ConflictException('A selected original is already linked to an invoice. Open that invoice from the register.');
    try {
      const rendered=[] as OcrPages[];for(const file of files)rendered.push(await this.buildOcrImageDataUrls(file));
      const imageDataUrls=rendered.flatMap(pages=>pages.imageDataUrls);
      const ocrPages={imageDataUrls,pageCount:imageDataUrls.length,flags:rendered.flatMap(pages=>pages.flags)};
      const maxPages=this.ocrMaxPages();if(ocrPages.pageCount>maxPages)throw this.pageLimitError(ocrPages.pageCount,maxPages);
      const PDFDocument=require('pdfkit');const pdf=new PDFDocument({autoFirstPage:false,info:{Title:'Assembled invoice pages'}}),chunks:Buffer[]=[];
      const complete=new Promise<Buffer>((resolve,reject)=>{pdf.on('data',(c:Buffer)=>chunks.push(c));pdf.on('end',()=>resolve(Buffer.concat(chunks)));pdf.on('error',reject)});
      for(const dataUrl of ocrPages.imageDataUrls){const data=Buffer.from(dataUrl.split(',')[1],'base64'),meta=await sharp(data).metadata();const width=meta.width||1200,height=meta.height||1600;pdf.addPage({size:[width,height],margin:0});pdf.image(data,0,0,{width,height});}
      pdf.end();const buffer=await complete;const combined:PreparedOcrUpload={...files[0],originalname:'Combined invoice pages.pdf',mimetype:'application/pdf',buffer,size:buffer.length,ocrPages};
      const result=automate?await this.importFromDocument(combined,branchId,userId,receivedDate,originals.map(d=>d.id),canReadExisting,fence):await this.extractDraftFromDocument(combined,branchId,userId);
      return {...result,draft:{...result.draft,sourceDocumentIds:originals.map(d=>d.id)},sourceDocuments:originals};
    } catch (error) {
      const response = error instanceof HttpException ? error.getResponse() : null;
      throw new HttpException({ ...(response && typeof response === 'object' ? response : {}),
        message: error instanceof HttpException ? error.message : 'Page extraction failed. Originals are retained for manual review.',
        sourceDocuments: originals }, error instanceof HttpException ? error.getStatus() : 500);
    }
  }

  /**
   * @cc [owner:nareshshah139,label:security;product] purchase-import-duplicate-retained
   * Automatic import MAY return an existing invoice only with current read capability and an exact duplicate identity conflict or already-linked original. When import resolves to an existing invoice, a newly uploaded original MUST remain unlinked until deliberate attachment.
   */
  async importFromDocument(file: Express.Multer.File, branchId: string, userId: string, goodsReceivedDate?: string, sourceDocumentIds: string[] = [], canReadExisting = false, fence?: PurchaseImportFence) {
    const sourceDocument = await this.archiveOriginal(file, branchId, userId);
    // A lost HTTP response must not trigger a new OCR interpretation of the same
    // already-linked bytes. Reopen the persisted invoice, including on retries.
    if (sourceDocument.purchaseInvoiceId) {
      if (!canReadExisting) throw new ConflictException({ code: 'PURCHASE_DUPLICATE_INVOICE', message: 'This original is already linked to a saved invoice. Ask a colleague with invoice read permission to open it.' });
      const invoice = await this.findOne(sourceDocument.purchaseInvoiceId, branchId);
      return { draft: invoice, sourceDocument, ...this.automationResult(invoice, 'DUPLICATE') };
    }
    const extracted = await this.extractArchivedDocument(file, branchId, sourceDocument);
    // Receipt date is supplied by the operator; an invoice date is not proof of receipt.
    const draft = { ...extracted.draft, sourceDocumentIds, goodsReceivedDate: goodsReceivedDate || undefined };
    const dto = plainToInstance(CreatePharmacyPurchaseInvoiceDto, draft);
    const errors = await this.automaticSaveErrors(dto);
    if (errors.length) {
      return { ...extracted, draft, ...this.automationResult(null, 'NOT_SAVED', errors) };
    }

    let invoice: any;
    try {
      invoice = await this.createDraft(dto, branchId, userId, canReadExisting, fence);
    } catch (error) {
      const conflict = error instanceof ConflictException ? error.getResponse() : null;
      if (canReadExisting && conflict && typeof conflict === 'object' && 'code' in conflict && conflict.code === 'PURCHASE_DUPLICATE_INVOICE' && 'existingInvoiceId' in conflict && typeof conflict.existingInvoiceId === 'string') {
        const duplicate = await this.findOne(conflict.existingInvoiceId, branchId);
        return { ...extracted, draft, ...this.automationResult(duplicate, 'DUPLICATE', [
          'This invoice is already saved. Compare it before applying corrections. The new original remains unlinked.',
        ]) };
      }
      return { ...extracted, draft, ...this.automationResult(null, 'NOT_SAVED', [
        error instanceof BadRequestException || error instanceof ConflictException ? error.message : 'Invoice saving failed. Keep this draft open and retry Save Draft.',
      ]) };
    }

    const processed = await this.processInvoice(invoice.id, branchId, userId).catch(() =>
      this.automationResult(invoice, 'SAVED_FOR_REVIEW', ['Automatic stock processing failed. The invoice is saved; retry processing it.']),
    );
    return { ...extracted, draft, ...processed };
  }

  // Both this endpoint and import require create, review AND commit permissions.
  // The saved invoice survives failures; automatic review and stock writes share
  // one transaction so a failed line cannot leave partially received stock.
  async processInvoice(id: string, branchId: string, userId: string) {
    return this.processInvoiceAttempt(id, branchId, userId, 0);
  }

  private async processInvoiceAttempt(id: string, branchId: string, userId: string, attempt: number): Promise<PurchaseAutomationResult> {
    if (!userId) throw new BadRequestException('Authenticated user is required to process purchase stock');
    try {
      return await this.prisma.$transaction(async (tx) => {
        await preparePurchaseWrite(tx, branchId);
        const invoice = await tx.pharmacyPurchaseInvoice.findFirst({
          where: { id, branchId }, include: { documents: { select: this.documentMetadata }, items: { orderBy: { lineNumber: 'asc' } } },
        });
        if (!invoice) throw new NotFoundException('Purchase invoice not found');
        if (invoice.status === 'STOCK_COMMITTED' || invoice.stockCommittedAt) {
          return this.automationResult(this.formatPurchaseInvoice(invoice), 'STOCK_COMMITTED');
        }
        if (invoice.status === 'CANCELLED') {
          return this.automationResult(this.formatPurchaseInvoice(invoice), 'SAVED_FOR_REVIEW', ['Cancelled invoices cannot be processed.']);
        }
        // Lock this exact revision before validating; edits/retries must not race
        // a decision made from different invoice values.
        const claim = await tx.pharmacyPurchaseInvoice.updateMany({
          where: { id, branchId, status: invoice.status, updatedAt: invoice.updatedAt, stockCommittedAt: null },
          data: { updatedAt: new Date() },
        });
        if (claim.count !== 1) throw new ConflictException('Invoice changed during processing. Refresh and retry.');

        const dto = plainToInstance(CreatePharmacyPurchaseInvoiceDto, {
          ...this.formatPurchaseInvoice(invoice),
          invoiceDate: invoice.invoiceDate.toISOString().slice(0, 10),
          goodsReceivedDate: invoice.goodsReceivedDate?.toISOString().slice(0, 10),
          dueDate: invoice.dueDate?.toISOString().slice(0, 10),
        });
        const issues = await this.automaticSaveErrors(dto);
        if (!issues.length) {
          issues.push(...this.validatePurchaseInvoice(dto).reconciliationIssues);
          issues.push(...await this.supplierIssues(tx, dto, branchId));
          if (!dto.goodsReceivedDate) issues.push('Enter the goods received date before adding stock.');
          else if (new Date(dto.goodsReceivedDate) > this.endOfDay(new Date())) issues.push('Goods received date cannot be in the future.');

          for (const [index, item] of dto.items.entries()) {
            const label = `Line ${index + 1}`;
            issues.push(...(item.ocrFlags || []).map((flag) => `${label}: ${flag}`));
            if (['OCR', 'GMAIL'].includes(dto.source || '') && (item.ocrConfidence === undefined || item.ocrConfidence < 0.98)) {
              issues.push(`${label}: OCR confidence must be at least 98% for automatic stock intake; review this line manually.`);
            }
            const expectedTaxable = this.money(item.quantityPurchased * item.purchaseRate *
              (1 - (item.discountPercent + (item.specialDiscountPercent || 0)) / 100) - (item.schemeAmount || 0));
            if (!this.withinTolerance(expectedTaxable, item.taxableAmount)) {
              issues.push(`${label}: quantity, rate and discounts do not reconcile with the taxable amount.`);
            }
            if (item.mrp <= 0 || (item.quantityPurchased > 0 && item.taxableAmount / item.quantityPurchased > item.mrp)) {
              issues.push(`${label}: check MRP and purchase price before adding stock.`);
            }
            try {
              this.getPurchaseStockQuantities(item);
              if (this.isExpired(this.getExpiryDate(item))) issues.push(`${label}: expired batches cannot be added to stock.`);
              await this.resolvePurchaseLineDrug(tx, { ...item, lineNumber: index + 1 }, branchId);
            } catch (error) {
              if (!(error instanceof BadRequestException || error instanceof ConflictException)) throw error;
              issues.push(error.message);
            }
          }
        }

        if (issues.length) {
          const uniqueIssues = [...new Set(issues)];
          const updated = await tx.pharmacyPurchaseInvoice.update({
            where: { id },
            data: {
              status: this.formatPurchaseInvoice(invoice).unresolvedOcrFlags > 0 ? 'OCR_REVIEW_REQUIRED' : 'RECONCILIATION_FAILED',
              reconciliationIssues: this.stringifyIssues([...new Set([
                ...(dto.ocrFlags || []).map((flag) => `OCR: ${flag}`),
                ...uniqueIssues.map((issue) => issue.startsWith('OCR: ') ? issue : `AUTO: ${issue}`),
              ])]),
            },
            include: { documents: { select: this.documentMetadata }, items: { orderBy: { lineNumber: 'asc' } } },
          });
          return this.automationResult(this.formatPurchaseInvoice(updated), 'SAVED_FOR_REVIEW', uniqueIssues);
        }

        await tx.pharmacyPurchaseInvoice.update({
          where: { id }, data: { status: 'REVIEWED', reconciliationIssues: null, unresolvedOcrFlags: 0 },
        });
        const trustedLessons = ((await this.invoiceOcrRead(tx, invoice))?.applied || []).filter(lesson => lesson.tier === 'TRUSTED')
          .map(({ slot, field, from, to, lessonKey, support }) => ({ slot, field, from, to, lessonKey, support }));
        await this.purchaseAudit(tx, id, branchId, userId, 'AUTOMATIC_REVIEWED', { status: invoice.status }, { status: 'REVIEWED', unresolvedOcrFlags: 0, trustedLessons });
        const committed = await this.commitStockInTransaction(tx, id, branchId, userId, 'AUTOMATIC');
        return this.automationResult(committed, 'STOCK_COMMITTED');
      }, { timeout: 30000, isolationLevel: 'Serializable' });
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2034' && attempt < 2) {
        return this.processInvoiceAttempt(id, branchId, userId, attempt + 1);
      }
      if (error instanceof NotFoundException) throw error;
      const invoice = await this.findOne(id, branchId);
      if (invoice.status === 'STOCK_COMMITTED') return this.automationResult(invoice, 'STOCK_COMMITTED');
      return this.automationResult(invoice, 'SAVED_FOR_REVIEW', [
        error instanceof BadRequestException || error instanceof ConflictException
          ? error.message : 'Automatic stock processing failed. The invoice is saved; retry processing it.',
      ]);
    }
  }

  private automationResult(invoice: any, status: PurchaseAutomationStatus, issues: string[] = []): PurchaseAutomationResult {
    return { invoice, automation: { status, issues } };
  }

  private async automaticSaveErrors(dto: CreatePharmacyPurchaseInvoiceDto): Promise<string[]> {
    const flatten = (errors: ValidationError[], prefix = ''): string[] => errors.flatMap((error) => {
      const field = prefix ? `${prefix}.${error.property}` : error.property;
      return [
        ...Object.values(error.constraints || {}).map((message) => `${field}: ${message}`),
        ...flatten(error.children || [], field),
      ];
    });
    const errors = flatten(await validate(dto));
    if (!dto.distributorName?.trim()) errors.push('Distributor name is required.');
    if (!dto.invoiceNumber?.trim()) errors.push('Invoice number is required.');
    if (!errors.length) {
      try { this.draftData(dto, 'validation-only'); }
      catch (error) {
        if (!(error instanceof BadRequestException)) throw error;
        errors.push(error.message);
      }
    }
    return errors;
  }

  async extractDraftFromDocument(
    file: Express.Multer.File,
    branchId: string,
    userId?: string,
  ) {
    const sourceDocument = await this.archiveOriginal(file, branchId, userId);
    const result = await this.extractArchivedDocument(file, branchId, sourceDocument);
    // Matching availability must not discard a successful extraction or its original.
    const masterMatches = await this.suggestMasterMatches(result.draft.items, branchId, result.draft.distributorGstin).catch(() => ({ matches: [] }));
    return {
      ...result,
      masterMatches,
    };
  }

  // Real OCR without database access; matching and writes remain separate steps.
  /**
   * @cc [owner:nareshshah139,label:product;target] purchase-ocr-completeness-before-auto
   * OCR extraction MUST preserve all detected invoice rows and surface unreadable or disagreeing
   * values as review issues; model confidence alone MUST NOT authorize stock posting.
   * Acceptance: INV-11. Validation and open gaps:
   * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
   */
  async extractDocumentDraft(file: Express.Multer.File, branchId: string, { verify = true } = {}) {
    if (!file || !file.buffer || file.size <= 0) {
      throw new BadRequestException('No invoice file provided');
    }
    const startedAt = Date.now();
    const document = await this.buildOcrImageDataUrls(file);
    const { model, reasoningEffort } = purchaseOcrCodexConfig();
    const rawPromise = this.extractPurchaseInvoiceJson(document.imageDataUrls).then(raw => this.keepOneInvoiceCopy(raw));
    const sizes = Promise.all(document.imageDataUrls.map(async url => {
      const metadata = await sharp(Buffer.from(url.split(',')[1], 'base64')).metadata();
      return { width: metadata.width!, height: metadata.height! };
    }));
    // Geometry has no authority over invoice values, confidence or reconciliation.
    // All external passes receive only the original images, never saved invoice data.
    const locations = readPurchaseSourcePages(document.imageDataUrls, async image => {
      try { return this.parseJsonObject(await extractWithCodexOAuth(PURCHASE_INVOICE_SOURCE_PROMPT,[image])); }
      catch (error) {
        this.logger.warn(`Optional invoice source page unavailable: ${error instanceof HttpException ? error.message : 'invalid location response'}`);
        throw error;
      }
    });
    const sourcePromise = Promise.all([rawPromise, locations, sizes]).then(([raw, located, pageSizes]) => {
        const map = alignPurchaseSource(raw, this.copyIgnored(raw) ? locatedRowsForKeptLines(located, raw.items) : located, pageSizes);
        return Object.keys(map.headers).length || map.rows.some(row => Object.keys(row.regions).length) ? map : undefined;
      })
      .catch(error => {
        this.logger.warn(`Optional invoice source locations unavailable: ${error instanceof HttpException ? error.message : 'invalid location response'}`);
        return undefined;
      });
    const raw = await rawPromise;
    let draft = this.normalizeExtractedPurchaseDraft(raw, document.flags);
    if (verify) try {
      markScan('checking');
      const verificationText = await extractWithCodexOAuth(
        PURCHASE_INVOICE_VERIFICATION_PROMPT,
        document.imageDataUrls,
      );
      const secondRead = this.parseJsonObject(verificationText);
      draft = verifyPurchaseRead(draft, this.copyIgnored(raw) ? this.onlyOneCopy(secondRead, draft.items.length) : secondRead);
    } catch (error) {
      this.logger.warn(`Purchase OCR independent read unavailable: ${error instanceof Error ? error.message : 'unknown error'}`);
      draft.ocrFlags = [...(draft.ocrFlags || []), 'independent_read_unavailable_review_critical_fields'];
    }

    return {
      draft,
      sourceMap: await this.withinSourceBudget(sourcePromise, startedAt),
      extraction: {
        source: PharmacyPurchaseInvoiceSourceDto.OCR,
        model,
        reasoningEffort,
        provider: 'codex-oauth',
        promptVersion: PURCHASE_INVOICE_OCR_PROMPT_VERSION,
        branchId,
        fileName: file.originalname || 'purchase-invoice',
        pageCount: document.pageCount,
        includedPageCount: document.imageDataUrls.length,
        flags: draft.ocrFlags || [],
        extractedAt: new Date().toISOString(),
      },
    };
  }

  async learningMetrics(branchId: string, query: { from?: string; to?: string }) {
    const wholeDay = !!query.to && /^\d{4}-\d{2}-\d{2}$/.test(query.to);
    const day = 24 * 60 * 60 * 1000;
    const parsedTo = query.to ? new Date(query.to) : new Date();
    const to = wholeDay ? new Date(parsedTo.getTime() + day) : parsedTo;
    const from = query.from ? new Date(query.from) : new Date(to.getTime() - 56 * day);
    if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || (wholeDay ? from >= to : from > to)) {
      throw new BadRequestException('Choose a valid date range for OCR learning metrics.');
    }
    return purchaseLearningMetrics(this.prisma, branchId, { from, to });
  }

  async learningLessons(branchId: string) {
    return { lessons: await listPurchaseLessons(this.prisma, branchId) };
  }

  async forgetLearningLesson(branchId: string, lessonKey: string, userId: string) {
    const revokedExamples = await forgetPurchaseLesson(this.prisma, branchId, lessonKey, userId);
    if (revokedExamples === null) throw new BadRequestException('Unknown OCR lesson.');
    if (!revokedExamples) throw new NotFoundException('This OCR lesson is already forgotten or was never learned in this branch.');
    return { lessonKey, revokedExamples };
  }

  /**
   * @cc [owner:nareshshah139,label:security] purchase-manual-search-scope
   * Manual selection search MUST return only active products in the caller's branch and MUST NOT
   * mutate catalogue or stock. An empty query MUST return no products.
   */
  async searchMasterProducts(q: string, branchId: string, userId?: string) {
    if (!checkedProductQuery(q).trim()) return [];
    return (await autocompleteDrugCatalog(this.prisma, { q, mode: 'name', limit: 10, partial: true }, branchId, recentViewer(userId, branchId))).map(drug => ({ ...this.masterDrugSummary(drug), closestOnly: drug.searchMatch?.kind === 'nearest' }));
  }

  async suggestMasterMatches(
    items: CreatePharmacyPurchaseInvoiceItemDto[],
    branchId: string,
    supplierGstin?: string,
  ) {
    if (!Array.isArray(items) || items.length === 0) {
      throw new BadRequestException(
        'At least one purchase line is required for drug master matching',
      );
    }

    // Validate before database work; share aliases and repeated-name retrieval across a whole invoice.
    for (const item of items) checkedProductQuery(item.productName);
    const [aliases, learned] = await Promise.all([
      loadReviewedProductAliases(this.prisma, branchId),
      loadPurchaseLearnedAliases(this.prisma, branchId, supplierGstin).catch(error => {
        this.logger.warn(`Learned purchase names unavailable: ${error instanceof Error ? error.message : 'unknown error'}`);
        return { aliases: new Map<string, string[]>(), boosts: new Map() as LearnedBoosts };
      }),
    ]);
    for (const [drugId, names] of learned.aliases) aliases.set(drugId, [...new Set([...(aliases.get(drugId) || []), ...names])]);
    const candidates = new Map<string, Promise<DrugSearchCandidate[]>>();
    const matches: { lineIndex: number; ocr: ReturnType<PharmacyPurchaseInvoiceService['masterLineSummary']>; candidates: any[]; catalogueResolution: Awaited<ReturnType<PharmacyPurchaseInvoiceService['inspectPurchaseLineDrug']>> }[] = [];
    for (let offset = 0; offset < items.length; offset += 4) {
      matches.push(...await Promise.all(items.slice(offset, offset + 4).map(async (item, index) => {
        const { query } = ocrProductSearchQuery(item.productName);
        const key = normalizeProductSearch(query);
        if (!candidates.has(key)) candidates.set(key, findDrugSearchCandidates(this.prisma, query, branchId, 'name', aliases));
        return { lineIndex: offset + index, ocr: this.masterLineSummary(item),
          candidates: this.rankMasterMatchCandidates(item, await candidates.get(key)!, learned.boosts.get(productRawKey(item))),
          catalogueResolution: await this.inspectPurchaseLineDrug(this.prisma, item, branchId) };
      })));
    }

    await this.closeStockedKinds(matches.flatMap(match => [
      ...('product' in match.catalogueResolution ? [match.catalogueResolution.product] : []),
      ...match.candidates.map(candidate => candidate.drug),
    ]), branchId);

    return {
      matches: matches.map((match) => {
        const best = match.candidates[0];
        return {
          ...match,
          catalogueResolution: 'product' in match.catalogueResolution
            ? { state: match.catalogueResolution.state, product: match.catalogueResolution.product, ...('missingFields' in match.catalogueResolution ? { missingFields: match.catalogueResolution.missingFields } : {}) }
            : { state: match.catalogueResolution.state },
          matchLabel: best ? best.mismatches.length === 0 && best.searchMatch.kind === 'exact' ? 'Same product' : 'Possible match' : 'Not in inventory',
          recommendedAction:
            best ? best.score >= 65 ? 'MATCH_EXISTING' : 'REVIEW_MATCHES' : 'CREATE_NEW',
        };
      }),
    };
  }

  /**
   * @cc [owner:nareshshah139,label:product;target] purchase-match-identity-before-stock
   * A purchase line MUST NOT be automatically mapped to a different product strength, form, pack or
   * branch; ambiguous matches MUST require an explicit reviewer selection.
   * Acceptance: INV-13. Validation and open gaps:
   * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
   */
  /**
   * @cc [owner:nareshshah139,label:product] purchase-mismatch-explicit-acknowledgement
   * Matching different names, known kinds, strengths or pack dimensions MUST fail before writes
   * unless mismatchAcknowledged is true. A successful match MUST atomically retain the original
   * line, selected product, mismatch reasons and acknowledgement in audit history with catalogue
   * updates; confirming a match MUST NOT change stock. Recording the bill's pack on a saved product with
   * none MUST wait for the bill save, in its transaction, and MUST need permission to edit products.
   */
  async confirmMasterRecord(
    dto: ConfirmPharmacyPurchaseMasterDto,
    branchId: string,
    userId?: string,
    canEditProduct = false,
  ) {
    if (!dto?.item) {
      throw new BadRequestException(
        'Purchase line item is required to confirm a drug master record',
      );
    }
    const item = dto.item;

    if (dto.action === PharmacyPurchaseMasterActionDto.MATCH_EXISTING) {
      if (!dto.drugId) {
        throw new BadRequestException('drugId is required to confirm a match');
      }
      const existing = await this.prisma.drug.findFirst({
        where: {
          id: dto.drugId,
          branchId,
          isActive: true,
          isDiscontinued: false,
        },
      });
      if (!existing) {
        throw new NotFoundException('Drug master record not found');
      }

      const recordsPack = !existing.packSizeLabel?.trim() && !!item.packSize?.trim();
      if (recordsPack && !canEditProduct) {
        throw new ForbiddenException('This saved product has no pack recorded, and saving the bill would record one. Ask a colleague who can edit products to record its pack, or use another product.');
      }
      const mismatches = purchaseMatchMismatches(item, existing);
      if (mismatches.length && dto.mismatchAcknowledged !== true) {
        throw new ConflictException({ code: 'PURCHASE_PRODUCT_MISMATCH',
          message: 'These look like different products. Confirm anyway?', mismatches });
      }
      const updateData: Record<string, unknown> = {};
      if (this.money(item.mrp) > 0) {
        updateData.price = this.money(item.mrp);
      }
      const updated = await this.prisma.$transaction(async tx => {
        const saved = Object.keys(updateData).length > 0
          ? await tx.drug.update({
              where: { id: existing.id },
              data: updateData,
            })
          : existing;
        const suggestion = this.scoreMasterCandidate(item, { ...existing, aliases: [] });
        await tx.auditLog.create({ data: { entity: 'PurchaseProductMatch', entityId: existing.id,
          action: 'MATCH_CONFIRMED', userId,
          oldValues: JSON.stringify({ branchId, item }),
          newValues: JSON.stringify({ branchId, drug: this.masterDrugSummary(existing), mismatches,
            mismatchAcknowledged: dto.mismatchAcknowledged === true, score: suggestion?.score ?? null,
            reasons: suggestion?.reasons || [], nameEvidence: hasPurchaseNameEvidence(item, existing) }),
        } });
        return saved;
      });

      const drug = this.masterDrugSummary(updated);
      await this.closeStockedKinds([drug], branchId);

      return {
        action: PharmacyPurchaseMasterActionDto.MATCH_EXISTING,
        drug,
        linePatch: { ...this.linePatchFromDrug(updated, item), ...(recordsPack ? { recordPackOnProduct: updated.id } : {}) },
        message: `Matched ${item.productName} to ${updated.name}${recordsPack ? `. Saving the bill records pack ${purchasePackLabel(item.packSize, item.packUnitType)} on this product.` : ''}`,
      };
    }

    if (dto.action !== PharmacyPurchaseMasterActionDto.CREATE_NEW) {
      throw new BadRequestException('Unsupported drug master confirmation action');
    }

    const catalogData = purchaseCatalogData(dto.catalog);

    const existingExact = await this.prisma.drug.findFirst({
      where: {
        branchId,
        isActive: true,
        name: {
          equals: item.productName.trim(),
          mode: 'insensitive',
        },
        ...(item.manufacturer?.trim() ? { manufacturerName: {
          equals: item.manufacturer.trim(),
          mode: 'insensitive' as const,
        } } : {}),
      },
    });
    if (existingExact) {
      throw new ConflictException(
        'A matching drug master record already exists. Confirm that match instead of creating a duplicate.',
      );
    }

    const created = await this.prisma.drug.create({
      data: {
        branchId,
        name: item.productName.trim(),
        price: this.money(item.mrp),
        manufacturerName: this.cleanString(item.manufacturer),
        packSizeLabel: item.packSize.trim(),
        ...catalogData,
        description: 'Created from an invoice with explicitly reviewed product kind and catalog details.',
        minStockLevel: 10,
        maxStockLevel: 1000,
        isActive: true,
        isDiscontinued: false,
      },
    });

    return {
      action: PharmacyPurchaseMasterActionDto.CREATE_NEW,
      drug: this.masterDrugSummary(created),
      linePatch: this.linePatchFromDrug(created, item),
      message: `Created drug master ${created.name}`,
    };
  }

  async updateProductCatalog(id: string, dto: PurchaseProductCatalogDto, branchId: string) {
    const existing = await this.prisma.drug.findFirst({ where: { id, branchId, isActive: true, isDiscontinued: false } });
    if (!existing) throw new NotFoundException('Active product not found in this branch.');
    const data = purchaseCatalogData(dto);
    const updated = await this.prisma.drug.update({ where: { id }, data: {
      ...data,
      // Preserve the existing medicine system (allopathy, ayurveda, etc.).
      type: dto.productKind === 'MEDICINE' && purchaseProductKind(existing.type) === 'MEDICINE' ? existing.type : data.type,
      description: 'Product catalog details explicitly reviewed from the invoice screen.',
    } });
    return this.masterDrugSummary(updated);
  }

  /**
   * @cc [owner:nareshshah139,label:security] purchase-kind-keeps-prescription-stock
   * While any batch with units on hand or held is recorded as prescription-only or controlled, its
   * product's kind MUST NOT be offered to or recorded by the kind-only choice.
   */
  private async prescriptionStocked(db: Pick<Prisma.TransactionClient, 'inventoryItem'>, drugIds: string[], branchId: string) {
    if (!drugIds.length) return new Set<string>();
    const batches = await db.inventoryItem.findMany({
      where: { branchId, drugs: { some: { id: { in: drugIds } } }, AND: [
        { OR: [{ requiresPrescription: true }, { isControlled: true }] },
        { OR: [{ currentStock: { gt: 0 } }, { heldStock: { gt: 0 } }] },
      ] },
      select: { drugs: { select: { id: true } } },
    });
    return new Set(batches.flatMap(batch => batch.drugs.map(drug => drug.id)));
  }

  private async closeStockedKinds(products: Array<{ id: string; canSetKind: boolean }>, branchId: string) {
    const open = products.filter(product => product.canSetKind);
    const flagged = await this.prescriptionStocked(this.prisma, open.map(product => product.id), branchId);
    for (const product of open) product.canSetKind = !flagged.has(product.id);
  }

  /**
   * @cc [owner:nareshshah139,label:security;product] purchase-kind-only-write
   * Recording a kind MUST write only the product type, plus the kind's standard category when none is
   * recorded, together with an audit naming the user and the old and new values. A repeat of the
   * recorded kind MUST succeed without writing. It MUST NOT write stock or invoices.
   */
  async setProductKind(id: string, productKind: 'COSMETIC' | 'CONSUMABLE', branchId: string, userId: string) {
    return this.prisma.$transaction(async tx => {
      const existing = await tx.drug.findFirst({ where: { id, branchId, isActive: true, isDiscontinued: false } });
      if (!existing) throw new NotFoundException('Active product not found in this branch.');
      if (purchaseProductKind(existing.type) === productKind) return this.masterDrugSummary(existing);
      if (!purchaseKindCanBeSet(existing)) {
        throw new ForbiddenException('This product already has recorded details. Ask a colleague who can edit products to change it.');
      }
      if ((await this.prescriptionStocked(tx, [id], branchId)).has(id)) {
        throw new ForbiddenException('Stock of this product is recorded as prescription-only or controlled. Ask a colleague who can edit products to change its kind.');
      }
      const data = purchaseKindData(productKind, existing.category);
      const written = await tx.drug.updateMany({ where: { id, branchId, updatedAt: existing.updatedAt }, data });
      if (written.count !== 1) throw new ConflictException('This product changed while you were saving. Check the invoice products again.');
      await tx.auditLog.create({ data: { entity: 'PurchaseProductMatch', entityId: id, action: 'KIND_SET', userId,
        oldValues: JSON.stringify({ branchId, type: existing.type, category: existing.category }),
        newValues: JSON.stringify({ branchId, ...data }) } });
      return this.masterDrugSummary({ ...existing, ...data });
    });
  }

  async createDraft(
    dto: CreatePharmacyPurchaseInvoiceDto,
    branchId: string,
    userId?: string,
    canReadExisting = false,
    fence?: PurchaseImportFence,
    canEditProduct = false,
  ) {
    const prismaAny = this.prisma as any;
    this.requireProductEditForChosenPacks(dto.items, canEditProduct);
    try {
      const create = async (tx: any) => {
        await preparePurchaseWrite(tx, branchId);
        if (fence) await claimPurchaseImport(tx, fence);
        const created = await tx.pharmacyPurchaseInvoice.create({
          data: this.draftData(dto, branchId, userId),
          include: { documents: { select: this.documentMetadata }, items: { orderBy: { lineNumber: 'asc' } } },
        });
        const sources=[...new Set([dto.sourceDocumentId,...(dto.sourceDocumentIds||[])].filter(Boolean))] as string[];
        if (fence) await bindPurchaseImport(tx, fence, created.id, sources);
        await this.purchaseAudit(tx, created.id, branchId, userId, 'CREATED', null, created);
        await this.recordChosenPacks(tx, dto.items, branchId, userId);
        if(!sources.length)return created;
        for (const sourceId of sources) await this.linkOriginal(tx, sourceId, created.id, branchId, canReadExisting);
        return tx.pharmacyPurchaseInvoice.findFirst({
          where: { id: created.id, branchId },
          include: { documents: { select: this.documentMetadata }, items: { orderBy: { lineNumber: 'asc' } } },
        });
      };
      const created = await this.prisma.$transaction(create);

      return this.formatPurchaseInvoice(created);
    } catch (error: any) {
      if (this.isUniqueConstraintError(error)) {
        throw await this.draftConflict(error, dto, branchId, canReadExisting);
      }
      throw error;
    }
  }

  private draftData(dto: CreatePharmacyPurchaseInvoiceDto, branchId: string, userId?: string) {
    const { invoiceDate, goodsReceivedDate, dueDate } = this.validateHeader(dto);
    const validation = this.validatePurchaseInvoice(dto);
    return {
      branchId,
      createdBy: userId,
      workflowReceiptId: dto.workflowReceiptId || null,
      distributorName: dto.distributorName.trim(),
      distributorAddress: (this.emptyToUndefined(dto.distributorAddress) ?? null),
      distributorGstin: dto.distributorGstin.trim().toUpperCase(),
      distributorDlNo: dto.distributorDlNo.trim(),
      distributorFoodLicense: (this.emptyToUndefined(dto.distributorFoodLicense) ?? null),
      invoiceNumber: dto.invoiceNumber.trim(),
      invoiceDate,
      goodsReceivedDate: goodsReceivedDate ?? null,
      billType: dto.billType,
      dueDate: dueDate ?? null,
      eWayBillNo: (this.emptyToUndefined(dto.eWayBillNo) ?? null),
      casesTransport: (this.emptyToUndefined(dto.casesTransport) ?? null),
      lrNo: (this.emptyToUndefined(dto.lrNo) ?? null),
      salesmanName: (this.emptyToUndefined(dto.salesmanName) ?? null),
      salesmanContact: (this.emptyToUndefined(dto.salesmanContact) ?? null),
      buyerCode: (this.emptyToUndefined(dto.buyerCode) ?? null),
      doctorNameOrRegNo: dto.doctorNameOrRegNo?.trim() || '',
      urcCode: (this.emptyToUndefined(dto.urcCode) ?? null),
      handwrittenNotes: (this.emptyToUndefined(dto.handwrittenNotes) ?? null),
      source: dto.source || 'MANUAL',
      status: validation.status,
      grossAmount: this.money(dto.grossAmount),
      tradeDiscount: this.money(dto.tradeDiscount),
      specialDiscount: this.money(dto.specialDiscount),
      cashDiscount: this.money(dto.cashDiscount),
      damageAdjustment: this.money(dto.damageAdjustment),
      visibilityAmount: this.money(dto.visibilityAmount),
      creditDebitAdjustment: this.money(dto.creditDebitAdjustment),
      taxableAmount: this.money(dto.taxableAmount),
      totalCgst: this.money(dto.totalCgst),
      totalSgst: this.money(dto.totalSgst),
      totalIgst: this.money(dto.totalIgst),
      totalGst: this.money(dto.totalGst),
      tcsAmount: this.money(dto.tcsAmount),
      rounding: this.money(dto.rounding),
      netPayable: this.money(dto.netPayable),
      unresolvedOcrFlags: validation.unresolvedOcrFlags,
      reconciliationIssues: this.stringifyIssues(
        validation.reconciliationIssues,
      ),
      items: {
        create: dto.items.map((item, index) =>
          this.toPurchaseInvoiceItemCreate(item, index + 1),
        ),
      },
    };
  }

  /**
   * @cc [owner:nareshshah139,label:product] purchase-draft-stale-write-rejected
   * An expectedUpdatedAt value MUST match the saved draft before replacing lines; reviewed or
   * posted purchases MUST NOT be edited here. The correction and its audit record commit together.
   */
  async updateDraft(id: string, dto: UpdatePharmacyPurchaseInvoiceDraftDto, branchId: string, userId?: string, canReadExisting = false, canEditProduct = false) {
    this.requireProductEditForChosenPacks(dto.items, canEditProduct);
    const expectedUpdatedAt = this.parseTimestamp(dto.expectedUpdatedAt ?? '', 'expectedUpdatedAt');
    const { createdBy, ...data } = this.draftData(dto, branchId);
    try {
      return await this.prisma.$transaction(async (tx: any) => {
        const before = await tx.pharmacyPurchaseInvoice.findFirst({ where: { id, branchId }, include: { items: true } });
        // Take a row lock before replacing lines; reviewed/committed bills are immutable here.
        const locked = await tx.pharmacyPurchaseInvoice.updateMany({
          where: { id, branchId, status: { in: ['DRAFT', 'OCR_REVIEW_REQUIRED', 'RECONCILIATION_FAILED'] },
            updatedAt: expectedUpdatedAt },
          data: { updatedAt: new Date() },
        });
        if (locked.count !== 1) {
          throw new ConflictException({ code: before && ['DRAFT', 'OCR_REVIEW_REQUIRED', 'RECONCILIATION_FAILED'].includes(before.status) ? 'PURCHASE_STALE_REVISION' : 'PURCHASE_LOCKED', message: 'This invoice changed or is no longer an editable draft. Compare with the saved version before continuing.' });
        }
        const historicalHolds = this.parseIssues(before?.reconciliationIssues).filter(issue => /historical|stock snapshot|inventory backfill/i.test(issue));
        const retainedIssues = [...new Set([...this.parseIssues(data.reconciliationIssues), ...historicalHolds])];
        for (const sourceId of [...new Set([dto.sourceDocumentId,...(dto.sourceDocumentIds||[])].filter(Boolean))] as string[]) await this.linkOriginal(tx, sourceId, id, branchId, canReadExisting);
        const updated = await tx.pharmacyPurchaseInvoice.update({
          where: { id },
          data: { ...data, ...(historicalHolds.length ? { status: 'RECONCILIATION_FAILED' } : {}), workflowReceiptId: before?.workflowReceiptId || dto.workflowReceiptId, reconciliationIssues: this.stringifyIssues(retainedIssues) ?? null, items: { deleteMany: {}, create: data.items.create } },
          include: { documents: { select: this.documentMetadata }, items: { orderBy: { lineNumber: 'asc' } } },
        });
        await this.purchaseAudit(tx, id, branchId, userId, 'DRAFT_CORRECTED', before, updated);
        await this.recordChosenPacks(tx, dto.items, branchId, userId);
        return this.formatPurchaseInvoice(updated);
      });
    } catch (error: any) {
      if (this.isUniqueConstraintError(error)) {
        throw await this.draftConflict(error, dto, branchId, canReadExisting);
      }
      throw error;
    }
  }

  async findAll(query: QueryPharmacyPurchaseInvoiceDto, branchId: string) {
    const prismaAny = this.prisma as any;
    const page = this.toPositiveInt(query.page, 1);
    const limit = Math.min(this.toPositiveInt(query.limit, 20), 100);
    const where = this.purchaseRegisterWhere(query, branchId);
    const orderBy: any = {
      [this.normalizeSortBy(query.sortBy)]: query.sortOrder === 'asc' ? 'asc' : 'desc',
    };
    const [data, total] = await Promise.all([
      prismaAny.pharmacyPurchaseInvoice.findMany({ where, skip: (page - 1) * limit, take: limit,
        orderBy: [orderBy, { id: 'asc' }], include: { documents: { select: this.documentMetadata }, items: { orderBy: { lineNumber: 'asc' } } } }),
      prismaAny.pharmacyPurchaseInvoice.count({ where }),
    ]);
    return { data: data.map((invoice: any) => this.formatPurchaseInvoice(invoice)), pagination: { page, limit, total, pages: Math.ceil(total / limit) } };
  }

  purchaseRegisterWhere(query: QueryPharmacyPurchaseInvoiceDto, branchId: string) {
    const invoiceDate = this.clinicInvoiceDates(query);
    const where: any = { branchId };
    if (query.search?.trim()) {
      const search = query.search.trim();
      where.OR = search.startsWith('purchase:') ? [{ id: search.slice('purchase:'.length) }] :
        [{ invoiceNumber: { contains: search, mode: 'insensitive' } }, { distributorName: { contains: search, mode: 'insensitive' } }];
    }
    if (query.source) where.source = query.source;
    if (query.distributorGstin) {
      where.distributorGstin = query.distributorGstin.trim().toUpperCase();
    }
    if (query.status) { where.status = query.status; }
    if (query.unposted === 'true') where.status = {notIn:['STOCK_COMMITTED','CANCELLED']};
    if (invoiceDate) where.invoiceDate = invoiceDate;

    return where;
  }

  private clinicInvoiceDates(query: { startDate?: string; endDate?: string }) {
    const day = (value: string | undefined, fieldName: string) => {
      if (!value) return undefined;
      const parsed = clinicDayOf(value);
      if (!parsed) throw new BadRequestException(`${fieldName} must be a valid date`);
      return parsed;
    };
    const from = day(query.startDate, 'startDate');
    const to = day(query.endDate, 'endDate');
    if (from && to && from > to) {
      throw new BadRequestException('startDate cannot be after endDate');
    }
    if (!from && !to) return undefined;
    return {
      ...(from && { gte: clinicDayStart(from) }),
      ...(to && { lt: clinicDayRange(to, to).lt }),
    };
  }

  async findOne(id: string, branchId: string) {
    const prismaAny = this.prisma as any;
    const invoice = await prismaAny.pharmacyPurchaseInvoice.findFirst({
      where: { id, branchId },
      include: {
        documents: { select: this.documentMetadata },
        items: {
          orderBy: { lineNumber: 'asc' },
        },
      },
    });

    if (!invoice) {
      throw new NotFoundException('Purchase invoice not found');
    }

    return this.formatPurchaseInvoice(invoice);
  }

  /**
   * @cc [owner:nareshshah139,label:calculation] purchase-analytics-compatible-posted-set
   * Totals and complete rankings MUST use the same filtered posted invoice lines. Product and
   * discount comparisons MUST preserve master identity, pack and declared stock unit. A blended
   * effective unit cost across incompatible product bases MUST be unknown rather than numeric.
   */
  async getDistributorAnalytics(
    query: QueryPharmacyPurchaseAnalyticsDto,
    branchId: string,
  ) {
    const prismaAny = this.prisma as any;
    const startDate = query.startDate
      ? this.parseTimestamp(query.startDate, 'startDate')
      : undefined;
    const endDate = query.endDate
      ? this.endOfDay(this.parseTimestamp(query.endDate, 'endDate'))
      : undefined;

    if (startDate && endDate && startDate > endDate) {
      throw new BadRequestException('startDate cannot be after endDate');
    }

    const itemWhere: any = {};
    if (query.productName?.trim()) {
      itemWhere.productName = {
        contains: query.productName.trim(),
        mode: 'insensitive',
      };
    }
    if (query.hsnCode?.trim()) {
      itemWhere.hsnCode = query.hsnCode.trim();
    }

    const where: any = {
      branchId,
      status: 'STOCK_COMMITTED',
    };
    if (query.distributorGstin?.trim()) {
      where.distributorGstin = query.distributorGstin.trim().toUpperCase();
    }
    if (startDate || endDate) {
      where.invoiceDate = {};
      if (startDate) where.invoiceDate.gte = startDate;
      if (endDate) where.invoiceDate.lte = endDate;
    }
    if (Object.keys(itemWhere).length > 0) {
      where.items = {
        some: itemWhere,
      };
    }

    const invoices = await prismaAny.pharmacyPurchaseInvoice.findMany({
      where,
      orderBy: [{ invoiceDate: 'asc' }, { invoiceNumber: 'asc' }],
      include: {
        documents: { select: this.documentMetadata },
        items: {
          orderBy: { lineNumber: 'asc' },
        },
      },
    });

    // Read identity from the posted mapping, not a fresh name match against today's catalog.
    const invoiceIds = invoices.map((invoice: any) => invoice.id);
    const mappings = invoiceIds.length ? await prismaAny.auditLog.findMany({
      where: { entity: 'PharmacyPurchaseInvoice', entityId: { in: invoiceIds }, action: 'PRODUCT_MAPPED' },
      select: { entityId: true, newValues: true }, orderBy: { timestamp: 'asc' },
    }) : [];
    const masterByLine = new Map<string, string>();
    for (const mapping of mappings) {
      try {
        const value = typeof mapping.newValues === 'string' ? JSON.parse(mapping.newValues) : mapping.newValues;
        if (value?.branchId === branchId && value.lineId && value.drugId) masterByLine.set(`${mapping.entityId}:${value.lineId}`, value.drugId);
      } catch { /* A legacy or malformed mapping cannot establish product identity. */ }
    }
    const inventoryIds = [...new Set(invoices.flatMap((invoice: any) => invoice.items.map((item: any) => item.inventoryItemId).filter(Boolean)))];
    const inventory = inventoryIds.length ? await prismaAny.inventoryItem.findMany({
      where: { branchId, id: { in: inventoryIds } }, select: { id: true, drugs: { select: { id: true } } },
    }) : [];
    const masterByInventory = new Map<string, string>(inventory.filter((item: any) => item.drugs?.length === 1).map((item: any) => [item.id, item.drugs[0].id]));
    for (const invoice of invoices) for (const item of invoice.items || []) {
      const drugId = masterByLine.get(`${invoice.id}:${item.id}`) || masterByInventory.get(item.inventoryItemId);
      item.productIdentityKey = drugId ? `master:${drugId}` : item.inventoryItemId ? `inventory:${item.inventoryItemId}` : `unresolved:${invoice.id}:${item.id}`;
      item.productIdentityKnown = !!drugId;
    }
    const lines = this.toAnalyticsLines(invoices, itemWhere);
    const minDiscountDropPercent = this.money(
      query.minDiscountDropPercent ?? 5,
    );

    return {
      filters: {
        startDate,
        endDate,
        distributorGstin: query.distributorGstin?.trim().toUpperCase(),
        productName: query.productName?.trim(),
        hsnCode: query.hsnCode?.trim(),
        includedStatuses: ['STOCK_COMMITTED'],
        minDiscountDropPercent,
      },
      rankingScope: 'All filtered posted purchase lines; no ranked rows omitted',
      totals: this.buildPurchaseAnalyticsTotals(lines),
      distributors: this.buildDistributorAnalytics(lines),
      products: this.buildProductDistributorAnalytics(lines),
      discountDropAlerts: this.buildDiscountDropAlerts(
        lines,
        minDiscountDropPercent,
      ),
    };
  }

  /**
   * @cc [owner:nareshshah139,label:product;target] purchase-review-blockers-enforced
   * Review MUST reject unresolved OCR flags, unreconciled totals, missing receipt details or unresolved
   * catalogue products (missing, ambiguous or incomplete) before locking the editable draft, even
   * when invoked directly through the API; saving a draft MUST NOT count as resolving those issues.
   * The required expectedUpdatedAt MUST match inside the transaction before any review effects.
   * Acceptance: INV-15. Validation and open gaps:
   * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
   */
  async markReviewed(
    id: string,
    dto: ReviewPharmacyPurchaseInvoiceDto,
    branchId: string,
    userId: string,
  ) {
    if (typeof userId !== 'string' || !userId.trim()) {
      throw new BadRequestException('A reviewer is required to review a purchase invoice');
    }
    const expectedUpdatedAt = this.parseTimestamp(dto.expectedUpdatedAt ?? '', 'expectedUpdatedAt');
    return this.prisma.$transaction(async (prismaAny: any) => {
    const invoice = await prismaAny.pharmacyPurchaseInvoice.findFirst({
      where: { id, branchId },
      include: { documents: { select: this.documentMetadata }, items: true },
    });

    if (!invoice) {
      throw new NotFoundException('Purchase invoice not found');
    }
    if (expectedUpdatedAt.getTime() !== new Date(invoice.updatedAt).getTime()) {
      throw new ConflictException({ code: 'PURCHASE_STALE_REVISION', message: 'The saved invoice changed after you checked it. Compare with the saved version and check the corrections again.' });
    }
    if (invoice.status === 'STOCK_COMMITTED' || invoice.stockCommittedAt) {
      throw new ConflictException({ code: 'PURCHASE_LOCKED', message: 'This purchase is already posted. Use a linked return and replacement bill to correct it.' });
    }
    if (invoice.status === 'CANCELLED') {
      throw new BadRequestException({ code: 'PURCHASE_LOCKED', message: 'Cancelled purchase invoices cannot be reviewed' });
    }

    const goodsReceivedDate = dto.goodsReceivedDate
      ? this.parseCalendarDay(dto.goodsReceivedDate, 'goodsReceivedDate')
      : invoice.goodsReceivedDate;
    if (!goodsReceivedDate) {
      throw new BadRequestException({ code: 'PURCHASE_REVIEW_REQUIRED', message: 'Goods received date is required before a purchase invoice can be reviewed for stock intake', issues: [{ message: 'Goods received date is required', field: 'goodsReceivedDate' }] });
    }
    if (goodsReceivedDate < invoice.invoiceDate) {
      throw new BadRequestException({ code: 'PURCHASE_REVIEW_REQUIRED', message: 'Goods received date cannot be before invoice date', issues: [{ message: 'Goods received date cannot be before invoice date', field: 'goodsReceivedDate' }] });
    }
    if (goodsReceivedDate > this.endOfDay(new Date())) {
      const message = 'Goods received date cannot be in the future';
      throw new BadRequestException({ code: 'PURCHASE_REVIEW_REQUIRED', message, issues: [{ message, field: 'goodsReceivedDate' }] });
    }
    const current = this.formatPurchaseInvoice(invoice);
    if (current.unresolvedOcrFlags > 0) {
      throw new BadRequestException({ code: 'PURCHASE_REVIEW_REQUIRED', message: 'Resolve OCR flags before reviewing this purchase invoice', issues: [...current.ocrFlags.map((message: string) => ({ message })), ...current.items.flatMap((item: any) => item.ocrFlags.map((message: string) => ({ message: `Line ${item.lineNumber}: ${message}`, lineNumber: item.lineNumber })))] });
    }

    const issues = current.reconciliationIssues;
    if (issues.length > 0) {
      throw new BadRequestException({ code: 'PURCHASE_REVIEW_REQUIRED', message: `Resolve reconciliation issues before review: ${issues.join('; ')}`, issues: issues.map((message: string) => ({ message })) });
    }

    const withoutMrp = current.items.filter((item: any) => !(Number(item.mrp) > 0));
    if (withoutMrp.length > 0) {
      const lineIssues: { message: string; lineNumber: number }[] = withoutMrp.map((item: any) => ({ message: `${this.lineLabel(item)}: mrp is required before review`, lineNumber: item.lineNumber }));
      throw new BadRequestException({ code: 'PURCHASE_REVIEW_REQUIRED', message: lineIssues.map(issue => issue.message).join('; '), issues: lineIssues });
    }

    const lines: { item: any; drugId: string }[] = [];
    for (const item of [...invoice.items].sort((a: any, b: any) => a.lineNumber - b.lineNumber)) {
      lines.push({ item, drugId: (await this.resolvePurchaseLineDrug(prismaAny, item, branchId)).id });
    }

    // A bill against an inward challan adds no stock; its units are compared with the challan below.
    const conflicts = invoice.workflowReceiptId ? [] : await this.batchConflicts(prismaAny, lines, branchId);
    if (conflicts.length) {
      const advice = [...new Set(conflicts.map(conflict => conflict.advice))];
      throw new BadRequestException({ code: 'PURCHASE_REVIEW_REQUIRED',
        message: [...conflicts.map(conflict => conflict.message), ...advice].join(' '),
        issues: conflicts.map(({ lineNumber, field, message, advice }) => ({ lineNumber, field, message: `${message} ${advice}` })) });
    }

    await this.validateLinkedReceipt(prismaAny, invoice);
    const updated = await prismaAny.pharmacyPurchaseInvoice.update({
      where: { id, branchId, status: invoice.status, updatedAt: invoice.updatedAt },
      data: {
        goodsReceivedDate,
        handwrittenNotes:
          dto.handwrittenNotes !== undefined
            ? this.emptyToUndefined(dto.handwrittenNotes)
            : invoice.handwrittenNotes,
        status: 'REVIEWED',
        unresolvedOcrFlags: 0,
        reconciliationIssues: null,
      },
      include: {
        documents: { select: this.documentMetadata },
        items: {
          orderBy: { lineNumber: 'asc' },
        },
      },
    });

    await this.purchaseAudit(prismaAny, id, branchId, userId, 'REVIEWED', invoice, updated);
    return this.formatPurchaseInvoice(updated);
    });
  }

  /**
   * @cc [owner:nareshshah139,label:product;security] purchase-review-reopen-before-stock
   * Reopening MUST atomically change only the caller branch's unposted REVIEWED invoice at the
   * supplied revision to DRAFT and record REVIEW_REOPENED with a nonblank operator reason.
   * Stale revisions or a concurrent stock
   * claim MUST fail without changing invoice lines, catalogue records or inventory quantities.
   */
  async reopenReview(id: string, dto: ReopenPharmacyPurchaseInvoiceDto, branchId: string, userId?: string) {
    const reason = typeof dto.reason === 'string' ? dto.reason.trim() : '';
    if (!reason || reason.length > 1000) throw new BadRequestException('Enter a reason of up to 1000 characters for reopening this review.');
    const expectedUpdatedAt = new Date(dto.expectedUpdatedAt);
    if (!dto.expectedUpdatedAt || !Number.isFinite(expectedUpdatedAt.getTime())) {
      throw new BadRequestException('Reload the saved invoice before reopening its review.');
    }
    return this.prisma.$transaction(async (tx: any) => {
      const before = await tx.pharmacyPurchaseInvoice.findFirst({
        where: { id, branchId },
        include: { documents: { select: this.documentMetadata }, items: { orderBy: { lineNumber: 'asc' } } },
      });
      if (!before) throw new NotFoundException('Purchase invoice not found');
      if (before.status !== 'REVIEWED' || before.stockCommittedAt) {
        throw new ConflictException('Only a reviewed invoice whose stock has not been added can be reopened. Reload its saved status.');
      }
      const claimed = await tx.pharmacyPurchaseInvoice.updateMany({
        where: { id, branchId, status: 'REVIEWED', stockCommittedAt: null, updatedAt: expectedUpdatedAt },
        data: { status: 'DRAFT', updatedAt: new Date() },
      });
      if (claimed.count !== 1) {
        throw new ConflictException('This invoice changed while you were reviewing it. Reload the saved invoice before correcting products.');
      }
      const updated = await tx.pharmacyPurchaseInvoice.findFirst({
        where: { id, branchId },
        include: { documents: { select: this.documentMetadata }, items: { orderBy: { lineNumber: 'asc' } } },
      });
      await this.purchaseAudit(tx, id, branchId, userId, 'REVIEW_REOPENED', before, { ...updated, reason });
      return this.formatPurchaseInvoice(updated);
    });
  }

  /**
   * @cc [owner:nareshshah139,label:product;target] purchase-commit-once-atomic
   * A validated purchase receipt MUST atomically create its batch stock effects and posted invoice
   * state at most once; retries or a failure partway through MUST NOT duplicate or partially add
   * stock.
   * Acceptance: INV-17. Validation and open gaps:
   * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
   */
  async commitStock(id: string, branchId: string, userId?: string) {
    if (!userId) {
      throw new BadRequestException(
        'Authenticated user is required to commit purchase stock',
      );
    }

    for (let attempt = 0; ; attempt++) {
      try { return await this.prisma.$transaction((tx) => this.commitStockInTransaction(tx, id, branchId, userId, 'HUMAN_REVIEW'), { isolationLevel: 'Serializable', timeout: 30000 }); }
      catch (error) { if ((error as any)?.code === 'P2034' && attempt < 2) continue; throw error; }
    }
  }

  /**
   * @cc [owner:nareshshah139,label:product] receipt-linked-purchase-bill-only
   * Billing a posted inward challan MUST match each product, batch, expiry, MRP and paid/free
   * stock unit exactly once, add zero additional stock, and retain the verified invoice rate and
   * tax-exclusive cost per received paid-plus-free unit. The original receipt effects stay intact.
   */
  private async commitStockInTransaction(tx: any, id: string, branchId: string, userId: string, origin: Origin) {
    await preparePurchaseWrite(tx, branchId);
    const invoice = await tx.pharmacyPurchaseInvoice.findFirst({
      where: { id, branchId },
      include: {
        documents: { select: this.documentMetadata },
        items: {
          orderBy: { lineNumber: 'asc' },
        },
      },
    });

    if (!invoice) {
      throw new NotFoundException('Purchase invoice not found');
    }
    if (invoice.status === 'STOCK_COMMITTED' || invoice.stockCommittedAt) {
      return this.formatPurchaseInvoice(invoice);
    }

    this.assertPurchaseInvoiceCanCommit(invoice);

    const stockCommittedAt = new Date();
    const stockCommitReference = this.buildStockCommitReference(invoice);
    const claim = await tx.pharmacyPurchaseInvoice.updateMany({
      where: {
        id,
        branchId,
        status: 'REVIEWED',
        stockCommittedAt: null,
      },
      data: {
        status: 'STOCK_COMMITTED',
        stockCommittedAt,
        stockCommittedBy: userId,
        stockCommitReference,
      },
    });

    if (claim.count !== 1) {
      const current = await tx.pharmacyPurchaseInvoice.findFirst({
        where: { id, branchId },
        include: {
          documents: { select: this.documentMetadata },
          items: {
            orderBy: { lineNumber: 'asc' },
          },
        },
      });
      if (
        current &&
        (current.status === 'STOCK_COMMITTED' || current.stockCommittedAt)
      ) {
        return this.formatPurchaseInvoice(current);
      }
      throw new ConflictException(
        'Purchase invoice changed while committing stock. Refresh and retry.',
      );
    }

    const receipt = await this.validateLinkedReceipt(tx, invoice);
    const receivedIds = new Set<string>();
    const committedItems: Array<{
      lineNumber: number;
      productName: string;
      drugId: string;
      inventoryItemId: string;
      quantityCommitted: number;
      purchasedQuantity: number;
      freeQuantity: number;
      batchNumber: string;
      expiryDate: Date;
    }> = [];
    const committedDrugs: Array<{ lineNumber: number; drug: CatalogueDrug }> = [];

    for (const item of invoice.items) {
      const drug = await this.resolvePurchaseLineDrug(tx, item, branchId);
      committedDrugs.push({ lineNumber: item.lineNumber, drug });
      await this.purchaseAudit(tx, id, branchId, userId, 'PRODUCT_MAPPED',
        { lineId: item.id, productName: item.productName, packSize: item.packSize, source: item.ocrSourceRef },
        { lineId: item.id, drugId: drug.id, productName: drug.name, packSize: drug.packSizeLabel });
      let inventoryItem: any;
      if (receipt) {
        const line = receipt.payload.lines.find((l:any)=>!receivedIds.has(l.id) && normalizedIdentity(l.name)===normalizedIdentity(item.productName) && l.batchNumber===item.batchNumber && l.quantity===item.quantityPurchased && (l.freeQuantity||0)===item.freeQuantity);
        if (!line) throw new BadRequestException('Bill product, batch, paid and free quantities must match the inward challan');
        inventoryItem = await tx.inventoryItem.findFirst({where:{id:line.inventoryId,branchId}});
        if (!inventoryItem || !sameStockUnit(inventoryItem.unit,this.mapUnitType(item.packUnitType,item.packSize)) || !this.isSamePurchaseBatch(inventoryItem,item,this.getExpiryDate(item))) throw new BadRequestException('Inward challan expiry, MRP or quantity unit differs from the bill');
        receivedIds.add(line.id);
        const quantity = this.getPurchaseStockQuantities(item).totalQuantity;
        const previousMetadata = (() => { try { return JSON.parse(inventoryItem.metadata || '{}'); } catch { return {}; } })();
        const priceBasis = { invoiceId: id, receiptId: receipt.id, lineId: item.id, quantity,
          purchaseRate: this.money(item.purchaseRate), taxableAmount: this.money(item.taxableAmount),
          landingCostPerStockUnit: quantity ? this.money(item.taxableAmount / quantity) : 0,
          basis: 'Saved bill taxable amount / received paid + free stock units; recoverable GST excluded' };
        await tx.inventoryItem.update({where:{id:inventoryItem.id},data:{drugs:{connect:{id:drug.id}},
          costPrice: this.money(item.purchaseRate), supplier: invoice.distributorName,
          gstRate: this.money(item.cgstPercent + item.sgstPercent + item.igstPercent),
          metadata: JSON.stringify({ ...previousMetadata, priceBasis: 'Purchase rate per stock unit',
            landingCostPerStockUnit: priceBasis.landingCostPerStockUnit, landingCostBasis: priceBasis.basis,
            lastBilledPurchase: priceBasis }),
        }});
        await this.purchaseAudit(tx, id, branchId, userId, 'RECEIPT_BILL_PRICE_APPLIED',
          { inventoryId: inventoryItem.id, costPrice: inventoryItem.costPrice, metadata: previousMetadata },
          { inventoryId: inventoryItem.id, costPrice: item.purchaseRate, priceBasis, stockEffect: 0 });
      } else inventoryItem = await this.applyPurchaseLineToInventory(tx,invoice,item,drug,branchId);
      const quantities = this.getPurchaseStockQuantities(item);
      const expiryDate = this.getExpiryDate(item);

      await tx.pharmacyPurchaseInvoiceItem.update({where:{id:item.id},data:{inventoryItemId:inventoryItem.id}});
      if (!receipt) await this.createPurchaseStockTransaction(
        tx,
        invoice,
        item,
        inventoryItem,
        quantities,
        expiryDate,
        userId,
        branchId,
        stockCommitReference,
      );

      committedItems.push({
        lineNumber: item.lineNumber,
        productName: item.productName,
        drugId: drug.id,
        inventoryItemId: inventoryItem.id,
        quantityCommitted: receipt ? 0 : quantities.totalQuantity,
        purchasedQuantity: quantities.purchasedQuantity,
        freeQuantity: quantities.freeQuantity,
        batchNumber: item.batchNumber,
        expiryDate,
      });
    }

    const updated = await tx.pharmacyPurchaseInvoice.findFirst({
      where: { id, branchId },
      include: {
        documents: { select: this.documentMetadata },
        items: {
          orderBy: { lineNumber: 'asc' },
        },
      },
    });

    if (!updated) {
      throw new ConflictException(
        'Purchase invoice disappeared while committing stock',
      );
    }

    const read = await this.invoiceOcrRead(tx, invoice);
    let outcome: LearningExampleRow[] = [];
    // Only this pure step may fail softly; a failed statement would abort the stock transaction.
    if (read) try {
      outcome = buildOutcomeExamples({ invoice, read, committed: committedDrugs, origin, decidedBy: userId, committedAt: stockCommittedAt });
    } catch (error) {
      this.logger.warn(`Purchase learning outcome skipped for ${id}: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
    await recordPurchaseOutcome(tx, outcome);
    await this.purchaseAudit(tx, id, branchId, userId, 'STOCK_COMMITTED', invoice, { ...updated, committedItems });
    return {
      ...this.formatPurchaseInvoice(updated),
      committedItems,
    };
  }

  /**
   * @cc [owner:nareshshah139] linked-receipt-validation
   * A linked receipt MUST belong to this branch, be posted and unbilled, and match every
   * bill line's batch, quantities, expiry, MRP and stock unit before review or stock commit.
   */
  private async validateLinkedReceipt(tx: any, invoice: any) {
    if (!invoice.workflowReceiptId) return null;
    const receipt = await tx.inventoryWorkflowDocument.findFirst({ where: {
      id: invoice.workflowReceiptId, branchId: invoice.branchId, kind: 'INWARD_CHALLAN', status: 'POSTED',
    } });
    if (!receipt || receipt.supplierGstin !== invoice.distributorGstin) {
      throw new BadRequestException('Select a posted inward challan for this branch and supplier');
    }
    const billed = await tx.pharmacyPurchaseInvoice.count({ where: {
      branchId: invoice.branchId, workflowReceiptId: receipt.id, status: 'STOCK_COMMITTED', id: { not: invoice.id },
    } });
    if (billed) throw new BadRequestException('Inward challan is already billed');
    const lines = receipt.payload?.lines;
    if (!Array.isArray(lines) || lines.length !== invoice.items.length) {
      throw new BadRequestException('Bill lines must match the inward challan');
    }
    const used = new Set<string>();
    for (const item of invoice.items) {
      const line = lines.find((l: any) => !used.has(l.id) && normalizedIdentity(l.name) === normalizedIdentity(item.productName)
        && l.batchNumber === item.batchNumber && l.quantity === item.quantityPurchased && (l.freeQuantity || 0) === item.freeQuantity);
      if (!line) throw new BadRequestException('Bill product, batch, paid and free quantities must match the inward challan');
      const batch = await tx.inventoryItem.findFirst({ where: { id: line.inventoryId, branchId: invoice.branchId } });
      if (!batch || !sameStockUnit(batch.unit, this.mapUnitType(item.packUnitType, item.packSize))
        || !this.isSamePurchaseBatch(batch, item, this.getExpiryDate(item))) {
        throw new BadRequestException('Inward challan expiry, MRP or quantity unit differs from the bill');
      }
      used.add(line.id);
    }
    return receipt;
  }

  private async invoiceOcrRead(tx: any, invoice: { id: string; branchId: string; documents?: unknown[]; items: Array<{ ocrLineKey?: string | null }> }): Promise<PurchaseOcrRead | null> {
    if (!invoice.documents?.length) return null;
    const documents = await tx.pharmacyPurchaseInvoiceDocument.findMany({
      where: { purchaseInvoiceId: invoice.id, branchId: invoice.branchId, NOT: { ocrRead: { equals: Prisma.DbNull } } },
      select: { ocrRead: true }, orderBy: { createdAt: 'desc' },
    });
    return pickOcrRead(documents.map((document: { ocrRead: unknown }) => document.ocrRead as PurchaseOcrRead), invoice.items);
  }

  private async purchaseAudit(tx: any, id: string, branchId: string, userId: string | undefined, action: string, before: any, after: any) {
    const snapshot = (value: any) => value == null ? null : JSON.stringify({ branchId, ...value }, (key, child) => key === 'documents' || key === 'data' ? undefined : child);
    await tx.auditLog.create({ data: { entity: 'PharmacyPurchaseInvoice', entityId: id, action,
      userId, oldValues: snapshot(before), newValues: snapshot(after) } });
  }

  private assertPurchaseInvoiceCanCommit(invoice: any): void {
    invoice = this.formatPurchaseInvoice(invoice);
    if (invoice.status !== 'REVIEWED') {
      throw new BadRequestException(
        `Only reviewed purchase invoices can be committed to stock. Current status: ${invoice.status}`,
      );
    }
    if (!invoice.goodsReceivedDate) {
      throw new BadRequestException(
        'Goods received date is required before stock can be committed',
      );
    }
    if (invoice.unresolvedOcrFlags > 0) {
      throw new BadRequestException(
        'Resolve OCR flags before committing purchase stock',
      );
    }

    const issues = this.parseIssues(invoice.reconciliationIssues);
    if (issues.length > 0) {
      throw new BadRequestException(
        `Resolve reconciliation issues before stock commit: ${issues.join('; ')}`,
      );
    }
    if (!Array.isArray(invoice.items) || invoice.items.length === 0) {
      throw new BadRequestException(
        'Purchase invoice must contain at least one line item before stock commit',
      );
    }

    for (const item of invoice.items) {
      const lineLabel = this.lineLabel(item);
      const itemOcrFlags = this.parseIssues(item.ocrFlags);
      if (itemOcrFlags.length > 0) {
        throw new BadRequestException(
          `${lineLabel}: resolve OCR flags before stock commit`,
        );
      }

      if (!(Number(item.mrp) > 0)) {
        throw new BadRequestException(`${lineLabel}: mrp is required before stock commit`);
      }
      this.getPurchaseStockQuantities(item);
      const expiryDate = this.getExpiryDate(item);
      if (this.isExpired(expiryDate)) {
        throw new BadRequestException(
          `${lineLabel}: expired batches cannot be committed to stock`,
        );
      }
    }
  }

  private toAnalyticsLines(invoices: any[], itemWhere: any): AnalyticsLine[] {
    const lines: AnalyticsLine[] = [];
    for (const invoice of invoices) {
      if (invoice.status !== 'STOCK_COMMITTED') continue;
      for (const item of invoice.items || []) {
        if (!this.matchesAnalyticsItemFilter(item, itemWhere)) continue;
        const purchasedQuantity = Number(item.quantityPurchased);
        const freeQuantity = Number(item.freeQuantity ?? 0);
        const totalQuantity = purchasedQuantity + freeQuantity;
        lines.push({
          invoice,
          item,
          discountPercent: this.money(
            this.money(item.discountPercent) +
              this.money(item.specialDiscountPercent),
          ),
          purchasedQuantity,
          freeQuantity,
          totalQuantity,
          taxableAmount: this.money(item.taxableAmount),
          gstAmount: this.money(item.gstAmount),
          lineTotal: this.money(item.lineTotal),
        });
      }
    }
    return lines;
  }

  private matchesAnalyticsItemFilter(item: any, itemWhere: any): boolean {
    if (itemWhere.productName) {
      const needle = String(itemWhere.productName.contains).toLowerCase();
      if (!String(item.productName || '').toLowerCase().includes(needle)) {
        return false;
      }
    }
    if (itemWhere.hsnCode && item.hsnCode !== itemWhere.hsnCode) {
      return false;
    }
    return true;
  }

  private analyticsProductBasis(item: any): string {
    return JSON.stringify([
      item.productIdentityKey,
      canonicalPurchasePack(item.packSize || '', item.packUnitType || ''),
      stockUnitChoice(item.packUnitType)?.label ?? normalizedIdentity(item.packUnitType || ''),
      item.hsnCode || '',
    ]);
  }

  private buildPurchaseAnalyticsTotals(lines: AnalyticsLine[]) {
    const invoiceIds = new Set(lines.map((line) => line.invoice.id));
    const taxableAmount = this.sum(lines, (line) => line.taxableAmount);
    const gstAmount = this.sum(lines, (line) => line.gstAmount);
    const purchasedQuantity = this.sum(lines, (line) => line.purchasedQuantity);
    const freeQuantity = this.sum(lines, (line) => line.freeQuantity);
    const totalQuantity = this.sum(lines, (line) => line.totalQuantity);

    return {
      invoiceCount: invoiceIds.size,
      lineCount: lines.length,
      taxableAmount,
      gstAmount,
      lineTotal: this.sum(lines, (line) => line.lineTotal),
      purchasedQuantity,
      freeQuantity,
      totalQuantity,
      freeQuantityRatioPercent: this.percent(freeQuantity, totalQuantity),
      effectiveUnitCost: lines.length && lines.every(line => line.item.productIdentityKnown) &&
        new Set(lines.map(line => this.analyticsProductBasis(line.item))).size === 1
          ? this.unitCost(taxableAmount, totalQuantity) : null,
      unitCostBasis: 'Taxable cost / paid plus free declared stock units; only one verified product, pack and unit basis',
      compatibleUnitBasis: lines.length > 0 && lines.every(line => line.item.productIdentityKnown) && new Set(lines.map(line => this.analyticsProductBasis(line.item))).size === 1,
      averageDiscountPercent: this.weightedAverage(
        lines,
        (line) => line.discountPercent,
        (line) => line.purchasedQuantity || line.totalQuantity,
      ),
    };
  }

  private buildDistributorAnalytics(lines: AnalyticsLine[]) {
    const groups = new Map<string, AnalyticsLine[]>();
    for (const line of lines) {
      const key = line.invoice.distributorGstin;
      groups.set(key, [...(groups.get(key) || []), line]);
    }

    return Array.from(groups.values())
      .map((group) => {
        const sample = group[0].invoice;
        const totals = this.buildPurchaseAnalyticsTotals(group);
        const invoiceDates = group.map((line) =>
          new Date(line.invoice.invoiceDate).getTime(),
        );
        return {
          distributorName: sample.distributorName,
          distributorGstin: sample.distributorGstin,
          invoiceCount: totals.invoiceCount,
          lineCount: totals.lineCount,
          taxableAmount: totals.taxableAmount,
          gstAmount: totals.gstAmount,
          lineTotal: totals.lineTotal,
          purchasedQuantity: totals.purchasedQuantity,
          freeQuantity: totals.freeQuantity,
          totalQuantity: totals.totalQuantity,
          freeQuantityRatioPercent: totals.freeQuantityRatioPercent,
          effectiveUnitCost: totals.effectiveUnitCost,
          averageDiscountPercent: totals.averageDiscountPercent,
          lastInvoiceDate: new Date(Math.max(...invoiceDates)),
        };
      })
      .sort((a, b) => b.lineTotal - a.lineTotal);
  }

  private buildProductDistributorAnalytics(lines: AnalyticsLine[]) {
    const groups = new Map<string, AnalyticsLine[]>();
    for (const line of lines) {
      const key = JSON.stringify([line.invoice.distributorGstin, this.analyticsProductBasis(line.item)]);
      groups.set(key, [...(groups.get(key) || []), line]);
    }

    return Array.from(groups.values())
      .map((group) => {
        const sample = group[group.length - 1];
        const totals = this.buildPurchaseAnalyticsTotals(group);
        return {
          distributorName: sample.invoice.distributorName,
          distributorGstin: sample.invoice.distributorGstin,
          productName: sample.item.productName,
          manufacturer: sample.item.manufacturer,
          packSize: sample.item.packSize,
          packUnitType: sample.item.packUnitType,
          productIdentityKey: sample.item.productIdentityKey,
          productIdentityKnown: sample.item.productIdentityKnown,
          hsnCode: sample.item.hsnCode,
          invoiceCount: totals.invoiceCount,
          purchasedQuantity: totals.purchasedQuantity,
          freeQuantity: totals.freeQuantity,
          totalQuantity: totals.totalQuantity,
          taxableAmount: totals.taxableAmount,
          gstAmount: totals.gstAmount,
          lineTotal: totals.lineTotal,
          effectiveUnitCost: totals.effectiveUnitCost,
          averageDiscountPercent: totals.averageDiscountPercent,
          latestPurchaseRate: this.money(sample.item.purchaseRate),
          latestDiscountPercent: sample.discountPercent,
          lastInvoiceDate: sample.invoice.invoiceDate,
        };
      })
      .sort((a, b) => b.lineTotal - a.lineTotal);
  }

  private buildDiscountDropAlerts(
    lines: AnalyticsLine[],
    minDropPercent: number,
  ) {
    const groups = new Map<string, AnalyticsLine[]>();
    for (const line of lines) {
      if (!line.item.productIdentityKnown) continue;
      const key = JSON.stringify([line.invoice.distributorGstin, this.analyticsProductBasis(line.item)]);
      groups.set(key, [...(groups.get(key) || []), line]);
    }

    return Array.from(groups.values())
      .map((group) => {
        const sorted = [...group].sort((a, b) => {
          const dateDiff =
            new Date(a.invoice.invoiceDate).getTime() -
            new Date(b.invoice.invoiceDate).getTime();
          if (dateDiff !== 0) return dateDiff;
          return String(a.invoice.invoiceNumber).localeCompare(
            String(b.invoice.invoiceNumber),
          );
        });
        if (sorted.length < 2) return undefined;

        const previous = sorted[sorted.length - 2];
        const latest = sorted[sorted.length - 1];
        const dropPercent = this.money(
          previous.discountPercent - latest.discountPercent,
        );
        if (dropPercent < minDropPercent) return undefined;

        return {
          distributorName: latest.invoice.distributorName,
          distributorGstin: latest.invoice.distributorGstin,
          productName: latest.item.productName,
          manufacturer: latest.item.manufacturer,
          packSize: latest.item.packSize,
          packUnitType: latest.item.packUnitType,
          productIdentityKey: latest.item.productIdentityKey,
          previousInvoiceNumber: previous.invoice.invoiceNumber,
          latestInvoiceNumber: latest.invoice.invoiceNumber,
          previousInvoiceDate: previous.invoice.invoiceDate,
          latestInvoiceDate: latest.invoice.invoiceDate,
          previousDiscountPercent: previous.discountPercent,
          latestDiscountPercent: latest.discountPercent,
          dropPercent,
        };
      })
      .filter(Boolean)
      .sort((a: any, b: any) => b.dropPercent - a.dropPercent);
  }

  /**
   * @cc [owner:nareshshah139,label:product] exact-catalogue-readiness
   * Inspection MUST use the same active branch, exact name/manufacturer and canonical pack rules
   * as final review, report every missing required field, and perform no catalogue, invoice or stock writes.
   * Ranked suggestions MUST NOT determine readiness.
   */
  private async inspectPurchaseLineDrug(
    tx: any,
    item: any,
    branchId: string,
  ) {
    const sameManufacturer = item.manufacturer?.trim() ? { manufacturerName: {
      equals: item.manufacturer.trim(),
      mode: 'insensitive',
    } } : {};
    const select = {
      id: true,
      name: true,
      price: true,
      manufacturerName: true,
      type: true,
      requiresPrescription: true,
      packSizeLabel: true,
      composition1: true,
      composition2: true,
      category: true,
      dosageForm: true,
      strength: true,
      minStockLevel: true,
      maxStockLevel: true,
    };
    const rawCandidates = await tx.drug.findMany({
      where: {
        branchId,
        isActive: true,
        isDiscontinued: false,
        name: {
          equals: item.productName.trim(),
          mode: 'insensitive',
        },
        ...sameManufacturer,
      },
      select,
    });

    let candidates = rawCandidates.filter((drug: any) => canonicalPurchasePack(drug.packSizeLabel || '') === canonicalPurchasePack(item.packSize, item.packUnitType));
    if (candidates.length === 0) {
      candidates = await compactNameMatches<any>(tx, branchId, item, ids => tx.drug.findMany({
        where: { branchId, isActive: true, isDiscontinued: false, id: { in: ids }, ...sameManufacturer }, select,
      }));
    }
    if (candidates.length === 0) candidates = await this.chosenBlankPackProduct(tx, item, branchId, select);
    if (candidates.length === 0) return { state: 'missing' as const };
    if (candidates.length > 1) return { state: 'ambiguous' as const };
    const drug = candidates[0];
    const missingFields = purchaseCatalogIssues(drug);
    const product = this.masterDrugSummary(drug);
    return missingFields.length
      ? { state: 'incomplete' as const, product, missingFields, drug }
      : { state: 'ready' as const, product, drug };
  }

  private async chosenBlankPackProduct(tx: any, item: any, branchId: string, select?: object): Promise<any[]> {
    if (!item.recordPackOnProduct || !item.packSize?.trim()) return [];
    const drug = await tx.drug.findFirst({ where: { id: item.recordPackOnProduct, branchId, isActive: true, isDiscontinued: false }, ...(select ? { select } : {}) });
    const sameMaker = !item.manufacturer?.trim() || normalizedIdentity(drug?.manufacturerName) === normalizedIdentity(item.manufacturer);
    return drug && !drug.packSizeLabel?.trim() && sameMaker && purchaseNameKey(drug.name) === purchaseNameKey(item.productName) ? [drug] : [];
  }

  private requireProductEditForChosenPacks(items: CreatePharmacyPurchaseInvoiceItemDto[], canEditProduct: boolean) {
    if (!canEditProduct && items.some(item => item.recordPackOnProduct)) {
      throw new ForbiddenException('Recording a pack on a saved product needs permission to edit products.');
    }
  }

  private async recordChosenPacks(tx: any, items: CreatePharmacyPurchaseInvoiceItemDto[], branchId: string, userId?: string) {
    for (const item of items) {
      const [drug] = await this.chosenBlankPackProduct(tx, item, branchId);
      if (!drug) continue;
      const packSizeLabel = purchasePackLabel(item.packSize, item.packUnitType);
      const written = await tx.drug.updateMany({ where: { id: drug.id, branchId, isActive: true, isDiscontinued: false, packSizeLabel: drug.packSizeLabel }, data: { packSizeLabel } });
      if (written.count !== 1) continue;
      await tx.auditLog.create({ data: { entity: 'PurchaseProductMatch', entityId: drug.id, action: 'PACK_RECORDED', userId,
        oldValues: JSON.stringify({ branchId, packSizeLabel: drug.packSizeLabel }),
        newValues: JSON.stringify({ branchId, packSizeLabel, line: item.productName }) } });
    }
  }

  private async resolvePurchaseLineDrug(tx: any, item: any, branchId: string) {
    const resolution = await this.inspectPurchaseLineDrug(tx, item, branchId);
    if (resolution.state === 'missing') {
      throw new BadRequestException({
        code: 'PURCHASE_CATALOG_REVIEW_REQUIRED', reason: 'missing', lineNumber: item.lineNumber,
        message: `${this.lineLabel(item)}: product master is missing or inactive. Correct the invoice name, choose an existing product or add it to the catalogue here before adding stock.`,
      });
    }
    if (resolution.state === 'ambiguous') {
      throw new ConflictException({
        code: 'PURCHASE_CATALOG_REVIEW_REQUIRED', reason: 'ambiguous', lineNumber: item.lineNumber,
        message: `${this.lineLabel(item)}: multiple active product master records match. Correct the name, manufacturer or pack to identify one product, or ask a catalogue editor to resolve duplicates.`,
      });
    }

    if (resolution.state === 'incomplete') {
      const missing = resolution.missingFields;
      throw new BadRequestException({
        code: 'PURCHASE_CATALOG_REVIEW_REQUIRED', reason: 'incomplete', lineNumber: item.lineNumber, missingFields: missing,
        message: `${this.lineLabel(item)}: product master is incomplete; missing ${purchaseFieldNames(missing)}. Complete its catalogue details here before adding stock.`,
      });
    }

    return resolution.drug;
  }

  private async applyPurchaseLineToInventory(
    tx: any,
    invoice: any,
    item: any,
    drug: any,
    branchId: string,
  ) {
    const quantities = this.getPurchaseStockQuantities(item);
    const expiryDate = this.getExpiryDate(item);
    const gstRate = this.money(
      this.money(item.cgstPercent) +
        this.money(item.sgstPercent) +
        this.money(item.igstPercent),
    );

    const existingBatch = await this.savedPurchaseBatch(tx, drug.id, branchId, item);

    if (existingBatch) {
      const unit = this.mapUnitType(item.packUnitType, item.packSize);
      const clash = this.batchClash(item, existingBatch);
      if (clash) throw new BadRequestException(`${clash.message} ${clash.advice}`);
      if (existingBatch.status !== 'ACTIVE') {
        throw new BadRequestException(
          `${this.lineLabel(item)}: matching inventory batch is not active`,
        );
      }

      const newStock =
        Number(existingBatch.currentStock ?? 0) + quantities.totalQuantity;
      return tx.inventoryItem.update({
        where: { id: existingBatch.id },
        data: {
          metadata: JSON.stringify({ ...(() => {try{return JSON.parse(existingBatch.metadata||'{}')}catch{return {}}})(), priceBasis:'Purchase rate per stock unit', landingCostPerStockUnit:quantities.totalQuantity ? this.money(item.taxableAmount/quantities.totalQuantity) : 0 }),
          ...purchaseInventoryClassification(drug),
          category: drug.category,
          genericName: drug.composition1,
          currentStock: {
            increment: quantities.totalQuantity,
          },
          costPrice: this.money(item.purchaseRate),
          sellingPrice: this.money(item.mrp),
          mrp: this.money(item.mrp),
          supplier: invoice.distributorName,
          hsnCode: item.hsnCode.trim(),
          gstRate,
          packUnit: existingBatch.unit === unit ? batchUnitLabel(item.packUnitType, existingBatch.packUnit) : existingBatch.packUnit,
          stockStatus: this.deriveIncomingStockStatus({
            currentStock: newStock,
            minStockLevel: existingBatch.minStockLevel,
            reorderLevel: existingBatch.reorderLevel,
            expiryDate,
          }),
        },
      });
    }

    const minStockLevel = this.toPositiveInt(drug.minStockLevel, 10);
    const currentStock = quantities.totalQuantity;
    const counted = await this.newBatchUnit(tx, drug.id, branchId, item);
    return tx.inventoryItem.create({
      data: {
        branchId,
        name: drug.name,
        metadata: JSON.stringify({priceBasis:'Purchase rate per stock unit',landingCostPerStockUnit:quantities.totalQuantity ? this.money(item.taxableAmount/quantities.totalQuantity) : 0}),
        genericName: drug.composition1,
        brandName: drug.name,
        ...purchaseInventoryClassification(drug),
        category: drug.category,
        manufacturer: drug.manufacturerName,
        supplier: invoice.distributorName,
        costPrice: this.money(item.purchaseRate),
        sellingPrice: this.money(item.mrp),
        mrp: this.money(item.mrp),
        ...counted,
        currentStock,
        minStockLevel,
        maxStockLevel:
          drug.maxStockLevel === null || drug.maxStockLevel === undefined
            ? undefined
            : this.toPositiveInt(drug.maxStockLevel, 1000),
        expiryDate,
        batchNumber: item.batchNumber.trim(),
        hsnCode: item.hsnCode.trim(),
        gstRate,
        status: 'ACTIVE',
        stockStatus: this.deriveIncomingStockStatus({
          currentStock,
          minStockLevel,
          expiryDate,
        }),
        drugs: {
          connect: {
            id: drug.id,
          },
        },
      },
    });
  }

  /**
   * @cc [owner:nareshshah139,label:product;calculation] new-batch-joins-stocked-unit
   * The counter treats two unit kinds or pack sizes of one product as two products, so a new batch MUST take the single
   * unit and pack size its product is already stocked in when that stock records the size the line's pack names
   * (recordsPackSize) and either rule holds. With nothing to join it records the number read from the line
   * (recordedPackSize). A stock that records no size is joined only by a pack that gives no such number.
   * A Bottle line, which is what Bottle/Tube stores, names no way of counting a dose: the batch is counted like the
   * stock beside it, measured packs such as "100 ml" included. A loose Piece is counted below its pack, so it MUST
   * be taken only where the pack names no more than one piece.
   * A line naming another unit that reads the same size MUST take it only where the pack is one thing to dispense or
   * both units count a dose alike.
   */
  private async newBatchUnit(tx: any, drugId: string, branchId: string, item: any) {
    const declared = this.mapUnitType(item.packUnitType, item.packSize);
    const batches: (UnitLabelSource & { unit: string; packSize: number | null })[] = await tx.inventoryItem.findMany({
      where: { branchId, drugs: { some: { id: drugId } } },
      select: { id: true, unit: true, packSize: true, packUnit: true, status: true, createdAt: true },
    });
    const label: string = item.packSize ?? '';
    const records = (size: number | null, unit: string) => size === null
      ? recordedPackSize(label, unit) === undefined
      : recordsPackSize(label, size, unit);
    const countsAs = ({ unit, packSize }: (typeof batches)[number]) => declared === 'BOTTLES'
      ? unit !== 'PIECES' || namesOnePiece(label)
      : records(packSize, declared) && (holdsOneItem(label) || doseRule(unit) === doseRule(declared));
    const alike = batches.filter(batch => sameStockUnit(batch.unit, declared)
      && records(batch.packSize, batch.unit) && countsAs(batch));
    const active = alike.filter(batch => batch.status === 'ACTIVE');
    const [kin] = (active.length ? active : alike).sort((a, b) => Number(b.unit === declared) - Number(a.unit === declared)
      || b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
    const unit = kin?.unit ?? declared;
    return {
      unit,
      packSize: kin ? kin.packSize ?? undefined : recordedPackSize(label, unit),
      packUnit: kin && kin.unit !== declared ? kin.packUnit
        : batchUnitLabel(item.packUnitType, siblingUnitLabel(item.packUnitType, batches.filter(batch => batch.unit === declared))),
    };
  }

  /** The saved batch a purchase line adds to. Review and posting read it here, so they agree. */
  private async savedPurchaseBatch(tx: any, drugId: string, branchId: string, item: any) {
    const candidates = await tx.inventoryItem.findMany({
      where: {
        branchId,
        batchNumber: item.batchNumber.trim(),
        drugs: {
          some: {
            id: drugId,
          },
        },
      },
      select: {
        id: true,
        currentStock: true,
        minStockLevel: true,
        reorderLevel: true,
        expiryDate: true,
        mrp: true,
        status: true,
        metadata: true,
        unit: true,
        packSize: true,
        packUnit: true,
      },
      orderBy: { createdAt: 'asc' },
    });
    const expiryDate = this.getExpiryDate(item);
    return candidates.find((candidate: any) => this.isSamePurchaseBatch(candidate, item, expiryDate));
  }

  /** Lines that cannot add to their batch, as saved in stock or as an earlier line of this bill will start it. */
  private async batchConflicts(tx: any, lines: { item: any; drugId: string }[], branchId: string) {
    const conflicts: ({ lineNumber: number } & NonNullable<ReturnType<PharmacyPurchaseInvoiceService['batchClash']>>)[] = [];
    const billed = new Map<string, any>();
    for (const { item, drugId } of lines) {
      const saved = await this.savedPurchaseBatch(tx, drugId, branchId, item);
      const key = JSON.stringify([drugId, item.batchNumber.trim(), this.getExpiryDate(item).getTime(), this.money(item.mrp)]);
      const earlier = billed.get(key);
      const batch = saved ?? (earlier && await this.newBatchUnit(tx, drugId, branchId, earlier));
      const clash = batch && this.batchClash(item, batch, saved ? undefined : earlier.lineNumber);
      if (clash) conflicts.push({ lineNumber: item.lineNumber, ...clash });
      if (!earlier) billed.set(key, item);
    }
    return conflicts;
  }

  /**
   * @cc [owner:nareshshah139,label:product;calculation] batch-line-counts-same-doses
   * A line MUST NOT add to a batch across Strip and single unit. A Strip, Box or Pack batch counts its pack size as
   * doses. A line MUST NOT add to it when the line's pack disagrees with the size the batch records (fitsSavedPack),
   * or when the line names one container other than Bottle/Tube (Vial, Tube, Piece and the rest) for a pack that holds
   * several things. A batch that records no size MUST NOT refuse a line for its size, but a Box MUST still refuse a
   * one-container line, because it may hold several of that container. A pack that gives no size disagrees only for a
   * line of another unit. Review and posting MUST both apply this.
   */
  private batchClash(item: any, batch: { unit: string; packSize?: number | null }, otherLine?: number) {
    const unit = this.mapUnitType(item.packUnitType, item.packSize);
    if (!sameStockUnit(batch.unit, unit)) {
      return { field: 'packUnitType', message: this.stockUnitConflict(item, batch.unit, otherLine), advice: STOCK_UNIT_CONFLICT_ADVICE };
    }
    if (doseRule(batch.unit) !== 'pack') return undefined;
    const label: string = item.packSize ?? '';
    const saved = batch.packSize;
    const fits = saved ? fitsSavedPack(label, saved, batch.unit) : true;
    const otherSize = fits === false || (fits === undefined && unit !== batch.unit);
    // One container such as a vial, as against the box or pack it may come in.
    const container = doseRule(unit) !== 'pack' && unit !== 'BOTTLES';
    const oneOfSeveral = container && (saved ? saved > 1 && !holdsOneItem(label) : batch.unit === 'BOXES');
    if (!otherSize && !oneOfSeveral) return undefined;
    const already = `${this.lineLabel(item)}: batch ${item.batchNumber.trim()} ${otherLine === undefined ? 'is already in stock' : `on line ${otherLine} is counted`}`;
    const recorded = saved ? `with a pack size of ${saved}` : `as a ${stockUnitLabel(batch.unit)} with no pack count`;
    return otherSize
      ? { field: 'packSize', advice: PACK_CONFLICT_ADVICE,
          message: `${already} ${recorded}, but this line's pack is "${label}". Correct line ${item.lineNumber}'s pack size if it is wrong.` }
      : { field: 'packUnitType', advice: PACK_CONFLICT_ADVICE,
          message: `${already} ${recorded}, but this line says ${stockUnitLabel(unit)}, a single item. If line ${item.lineNumber}'s quantity counts whole packs, set its stock unit to Bottle/Tube (pick "Choose a unit" first if it already shows Bottle/Tube).` };
  }

  private stockUnitConflict(item: any, otherUnit: string, otherLine?: number): string {
    const batch = item.batchNumber.trim();
    const other = stockUnitChoice(otherUnit)?.label ?? otherUnit;
    const own = stockUnitChoice(this.mapUnitType(item.packUnitType, item.packSize))?.label;
    const difference = otherLine === undefined
      ? `batch ${batch} is already in stock counted as ${other}, but this line says ${own}`
      : `batch ${batch} is ${other} on line ${otherLine} but ${own} on this line`;
    return `${this.lineLabel(item)}: ${difference}. Change line ${item.lineNumber}'s stock unit to ${other} if that is what its quantity counts.`;
  }

  private async createPurchaseStockTransaction(
    tx: any,
    invoice: any,
    item: any,
    inventoryItem: any,
    quantities: PurchaseStockQuantities,
    expiryDate: Date,
    userId: string,
    branchId: string,
    stockCommitReference: string,
  ): Promise<void> {
    const taxableAmount = this.money(item.taxableAmount);
    const effectiveUnitCost =
      quantities.totalQuantity > 0
        ? taxableAmount / quantities.totalQuantity
        : 0;

    await tx.stockTransaction.create({
      data: {
        branchId,
        itemId: inventoryItem.id,
        userId,
        type: 'PURCHASE',
        quantity: quantities.totalQuantity,
        quantityDelta: quantities.totalQuantity,
        unitPrice: this.money(effectiveUnitCost),
        totalAmount: this.money(effectiveUnitCost * quantities.totalQuantity),
        reference: stockCommitReference,
        notes: `Purchase invoice ${invoice.invoiceNumber}, line ${item.lineNumber}: purchased ${quantities.purchasedQuantity}, free ${quantities.freeQuantity}; effective cost spread across total stock quantity`,
        batchNumber: item.batchNumber.trim(),
        expiryDate,
        supplier: invoice.distributorName,
      },
    });
  }

  private getPurchaseStockQuantities(item: any): PurchaseStockQuantities {
    const purchasedQuantity = Number(item.quantityPurchased);
    const freeQuantity = Number(item.freeQuantity ?? 0);
    const totalQuantity = purchasedQuantity + freeQuantity;

    if (
      !Number.isInteger(purchasedQuantity) ||
      !Number.isInteger(freeQuantity) ||
      !Number.isInteger(totalQuantity)
    ) {
      throw new BadRequestException(
        `${this.lineLabel(item)}: purchase stock quantities must be whole numbers`,
      );
    }
    if (purchasedQuantity < 0 || freeQuantity < 0 || totalQuantity <= 0) {
      throw new BadRequestException(
        `${this.lineLabel(item)}: purchased quantity plus free quantity must be greater than zero`,
      );
    }

    return { purchasedQuantity, freeQuantity, totalQuantity };
  }

  private getExpiryDate(item: any): Date {
    const expiryMonth = Number(item.expiryMonth);
    const expiryYear = Number(item.expiryYear);
    if (
      !Number.isInteger(expiryMonth) ||
      expiryMonth < 1 ||
      expiryMonth > 12 ||
      !Number.isInteger(expiryYear) ||
      expiryYear < 2020
    ) {
      throw new BadRequestException(
        `${this.lineLabel(item)}: expiry month/year is invalid`,
      );
    }

    return new Date(expiryYear, expiryMonth, 0, 23, 59, 59, 999);
  }

  private isSamePurchaseBatch(
    candidate: any,
    item: any,
    expiryDate: Date,
  ): boolean {
    return (
      this.sameExpiryMonth(candidate.expiryDate, expiryDate) &&
      this.money(candidate.mrp) === this.money(item.mrp)
    );
  }

  private sameExpiryMonth(
    left?: Date | string | null,
    right?: Date | string | null,
  ): boolean {
    if (!left || !right) return false;
    const leftDate = new Date(left);
    const rightDate = new Date(right);
    return (
      leftDate.getFullYear() === rightDate.getFullYear() &&
      leftDate.getMonth() === rightDate.getMonth()
    );
  }

  private deriveIncomingStockStatus(item: {
    currentStock: number;
    minStockLevel?: number | null;
    reorderLevel?: number | null;
    expiryDate?: Date | string | null;
  }): string {
    if (this.isExpired(item.expiryDate)) return 'EXPIRED';
    if (item.currentStock <= 0) return 'OUT_OF_STOCK';
    const threshold = item.reorderLevel ?? item.minStockLevel;
    if (
      threshold !== null &&
      threshold !== undefined &&
      item.currentStock <= threshold
    ) {
      return 'LOW_STOCK';
    }
    return 'IN_STOCK';
  }

  /**
   * @cc [owner:nareshshah139,label:product;calculation] purchase-declared-stock-unit-precedence
   * A recognized explicit stock unit MUST determine the inventory unit before pack-size
   * inference. Pack contents such as ML or GM MUST NOT override Pack, Tube, Vial, Box,
   * or another declared unit, except where a new batch takes the single unit its product is
   * already stocked in (new-batch-joins-stocked-unit). Mapping MUST NOT rescale paid/free
   * quantities or rewrite historical batches; a strip line for a single-unit batch, or the
   * reverse, remains a blocking error.
   */
  private mapUnitType(packUnitType?: string, packSize?: string): string {
    const declared = stockUnitFor(packUnitType);
    if (declared) return declared;

    // Preserve legacy inference only when no recognized stock unit was declared.
    const normalized = `${packUnitType ?? ''} ${packSize ?? ''}`.toLowerCase();
    if (normalized.includes('strip')) return 'STRIPS';
    if (normalized.includes('bottle') || normalized.includes('ml')) {
      return 'BOTTLES';
    }
    if (
      normalized.includes('tube') ||
      normalized.includes('gm') ||
      normalized.includes('gram')
    ) {
      return 'TUBES';
    }
    if (normalized.includes('vial')) return 'VIALS';
    if (normalized.includes('amp')) return 'AMPOULES';
    if (normalized.includes('syringe')) return 'SYRINGES';
    if (normalized.includes('kit')) return 'KITS';
    if (normalized.includes('box')) return 'BOXES';
    if (normalized.includes('pack')) return 'PACKS';
    return 'PIECES';
  }

  private buildStockCommitReference(invoice: any): string {
    const invoiceNumber = String(invoice.invoiceNumber ?? invoice.id).trim();
    return `PINV-${invoiceNumber}-${String(invoice.id).slice(-8)}`;
  }

  private lineLabel(item: any): string {
    return `Line ${item.lineNumber ?? '?'}`;
  }

  /**
   * @cc [owner:nareshshah139,label:product] ocr-shared-search-suggestions-only
   * OCR suggestions MUST use shared name/alias scoring, exclude known strength, dosage-form and
   * pack conflicts (a product with the invoice's own name stays listed, with its differences, unless a
   * same-name product that fits the pack is no worse on maker), and break score ties deterministically. Suggesting a product MUST NOT write
   * catalogue, invoice or stock data or bypass explicit selection and exact commitment checks.
   * A low-confidence candidate MUST request review instead of recommending a duplicate new record.
   * Every candidate MUST have distinguishing name/alias evidence; generic forms or pack metadata
   * alone MUST produce no candidates, regardless of manufacturer, price or combined score. A partial
   * name match MUST NOT be a candidate when the bill line has a distinguishing word that the saved name and every
   * alias lack, and the saved name has one the bill line lacks: that is another product of the same brand, left to
   * pick or create. The exception is a bill line that leaves off the saved product's brand: the saved name has two
   * or more words after its first, that first word is the only one of its words, forms included, that the line lacks,
   * the two have the same numbers once packs and counts are set aside, and every distinguishing word the line adds is
   * a listed sale mark such as NEW or FREE that no retrieved product's name starts with, so that a brand or variant word
   * never counts as one.
   * Two words are the same word when they are spelled alike in proportion to their length (under
   * half of the longer word's letters differ, at most three edits, lengths within two letters, at least four letters), when one is the
   * other's stem or abbreviation, or when one word's letters are the other side's run of fragments ("SUN SCR EEN",
   * "NEWCREAM") and four fifths of them agree, or when a word is the other's vowel-less abbreviation, whichever
   * side abbreviates; a word of three letters or fewer has to be equal. A joined word is its first part plus a
   * generic form ("NEWCRM" is "NEW CREAM"), never a lone generic form ("NEWCREAM" is not "CREAM"), and a
   * distinguishing word is paired with a generic form only when they share their first three letters, or their first two
   * when the words are as long as each other, as a misread is ("CLEAR" and "CRAN" are not "CREAM"; "CREN" and "CRFAN" are). An alias keeps a candidate when it covers the bill line, or
   * when what it leaves out is under a third of the line's distinguishing letters. The check only removes
   * candidates from the closest three and applies to partial matches only: it never offers a product the
   * unfiltered ranking did not, and a strict match is never removed by it.
   */
  private rankMasterMatchCandidates(item: CreatePharmacyPurchaseInvoiceItemDto, candidates: DrugSearchCandidate[], chosen?: Map<string, number>) {
    const strict = candidates.map(drug => this.scoreMasterCandidate(item, drug, chosen?.get(drug.id) || 0))
      .filter((c): c is NonNullable<typeof c> => !!c && c.score >= 35);
    // A bill line always gets its closest saved products, so the reviewer picks instead of searching.
    const scored = strict.length ? strict : candidates.map(drug => this.scorePartialMasterCandidate(item, drug))
      .filter((c): c is NonNullable<typeof c> => !!c);
    const packDiffers = (c: typeof scored[number]) => c.sameName && c.differences.some(difference => difference.startsWith('Pack:'));
    const makerDiffers = (c: typeof scored[number]) => c.differences.some(difference => difference.startsWith('Maker:'));
    const fitting = scored.filter(c => c.sameName && !packDiffers(c));
    const closest = scored.filter(c => !(packDiffers(c) && fitting.some(f => !makerDiffers(f) || makerDiffers(c))))
      .sort((a,b) => b.score-a.score || b.searchMatch.score-a.searchMatch.score || a.drug.name.localeCompare(b.drug.name) || a.drug.id.localeCompare(b.drug.id))
      .slice(0,3);
    if (strict.length) return closest;
    const saved = new Map(candidates.map(drug => [drug.id, drug]));
    const billName = ocrProductSearchQuery(item.productName).query;
    return closest.filter(c => !(c.mismatches.includes('Product names differ') && namesCross(billName, saved.get(c.drug.id)!, candidates)));
  }

  private scoreMasterCandidate(item: CreatePharmacyPurchaseInvoiceItemDto, drug: DrugSearchCandidate, chosen = 0) {
    if (!hasPurchaseNameEvidence(item, drug)) return null;
    const mismatches = purchaseMatchMismatches(item, drug);
    const sameName = !mismatches.includes('Product names differ');
    if (mismatches.includes('Product kinds differ')) return null;
    const { query, notes } = ocrProductSearchQuery(item.productName);
    const name = matchProductSearch(query, searchableDrug(drug), 'name');
    if (!name) return null;
    const pack = searchPackKey(item.packSize || ''), candidatePack = searchPackKey(drug.packSizeLabel || '');
    if (!sameName && pack && candidatePack && pack !== candidatePack) return null;
    if (purchaseFormsConflict(item.productName, drug)) return null;
    const manufacturer = item.manufacturer ? matchProductSearch(item.manufacturer, {names:[drug.manufacturerName || '']}, 'name') : null;
    const score = this.money(Math.min(100, name.quality * 64 + (manufacturer?.quality || 0) * 18 + (pack && candidatePack && pack===candidatePack ? 14 : 0) + (purchaseFormsShared(item.productName, drug) ? 4 : 0) + Math.min(12, 4 * chosen)));
    const reasons = [name.kind==='fuzzy' ? 'similar spelling: '+name.corrections.join(', ') : name.kind==='alias' ? 'reviewed earlier name' : 'name '+name.kind+' match'];
    reasons.push(...notes);
    if (manufacturer) reasons.push('manufacturer match');
    if (pack && pack===candidatePack) reasons.push('pack size match');
    if (chosen) reasons.push(`chosen ${chosen}× for this supplier`);
    return { drug:this.masterDrugSummary(drug), score, confidence:score>=85?'HIGH':score>=65?'MEDIUM':'LOW', reasons, searchMatch:name, mismatches, sameName, differences: sameName ? sameNameDifferences(item, drug) : [] };
  }

  private scorePartialMasterCandidate(item: CreatePharmacyPurchaseInvoiceItemDto, drug: DrugSearchCandidate) {
    if (purchaseFormsConflict(item.productName, drug)) return null;
    const mismatches = purchaseMatchMismatches(item, drug);
    if (mismatches.includes('Product kinds differ')) return null;
    const pack = searchPackKey(item.packSize || ''), candidatePack = searchPackKey(drug.packSizeLabel || '');
    if (pack && candidatePack && pack !== candidatePack) return null;
    // Only distinguishing words count, so a line reading just "Cream" or "50 ml" still suggests nothing.
    const name = partialProductMatch(identityWords(ocrProductSearchQuery(item.productName).query), { names: [identityWords(drug.name)], aliases: drug.aliases.map(identityWords) }, 'name');
    if (!name) return null;
    // Below the 65 that recommends a match, so a partial name is always the reviewer's pick.
    const score = this.money(Math.min(60, name.quality * 64 + (item.manufacturer && drug.manufacturerName && matchProductSearch(item.manufacturer, { names: [drug.manufacturerName] }, 'name') ? 10 : 0)));
    return { drug: this.masterDrugSummary(drug), score, confidence: 'LOW' as const, reasons: ['part of the name matches', ...name.corrections],
      searchMatch: name, mismatches, sameName: false, differences: [] as string[] };
  }

  private masterLineSummary(item: CreatePharmacyPurchaseInvoiceItemDto) {
    return {
      productName: item.productName,
      manufacturer: item.manufacturer,
      packSize: item.packSize,
      packUnitType: item.packUnitType,
      hsnCode: item.hsnCode,
      batchNumber: item.batchNumber,
      mrp: this.money(item.mrp),
      purchaseRate: this.money(item.purchaseRate),
      expiryMonth: item.expiryMonth,
      expiryYear: item.expiryYear,
      ocrConfidence: item.ocrConfidence,
      ocrFlags: item.ocrFlags || [],
    };
  }

  private masterDrugSummary(drug: MasterMatchDrug | any) {
    return {
      id: drug.id,
      name: drug.name,
      type: drug.type,
      productKind: purchaseProductKind(drug.type),
      requiresPrescription: drug.requiresPrescription,
      catalogIssues: purchaseCatalogIssues(drug),
      canSetKind: purchaseKindCanBeSet(drug),
      price: this.money(drug.price),
      manufacturerName: drug.manufacturerName,
      packSizeLabel: drug.packSizeLabel,
      composition1: drug.composition1,
      composition2: drug.composition2,
      category: drug.category,
      dosageForm: drug.dosageForm,
      strength: drug.strength,
    };
  }

  private linePatchFromDrug(
    drug: MasterMatchDrug | any,
    item: CreatePharmacyPurchaseInvoiceItemDto,
  ) {
    return {
      productName: drug.name,
      manufacturer: drug.manufacturerName,
      packSize: drug.packSizeLabel?.trim() ? drug.packSizeLabel : item.packSize,
      packUnitType: item.packUnitType,
      mrp: this.money(item.mrp || drug.price || 0),
      purchaseRate: this.money(item.purchaseRate),
    };
  }

  private async openOcrPdf(buffer: Buffer) {
    const { pdf } = await import('pdf-to-img');
    return pdf(buffer, { scale: 2 });
  }

  /**
   * @cc [owner:nareshshah139,label:product] ocr-never-truncates-pages
   * OCR MUST receive every page or reject before extraction. Over-limit originals MUST remain
   * archived for complete manual transcription; a partial page set MUST NOT be posted as complete.
   */
  private async withinSourceBudget<T>(sourcePromise: Promise<T | undefined>, startedAt: number) {
    const budget = this.toPositiveInt(Number(process.env.PHARMACY_PURCHASE_SOURCE_BUDGET_MS || SOURCE_BUDGET_UNDER_PROXY_TIMEOUT_MS), SOURCE_BUDGET_UNDER_PROXY_TIMEOUT_MS);
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<undefined>(resolve => { timer = setTimeout(() => {
      this.logger.warn('Optional invoice source locations skipped: time budget exceeded');
      resolve(undefined);
    }, Math.max(0, budget - (Date.now() - startedAt))); });
    try { return await Promise.race([sourcePromise, expired]); } finally { clearTimeout(timer); }
  }

  private ocrMaxPages() {
    return this.toPositiveInt(Number(process.env.PHARMACY_PURCHASE_OCR_MAX_PAGES || 5), 5);
  }

  private pageLimitError(pageCount: number, maxPages: number) {
    return new BadRequestException({ code: 'PURCHASE_OCR_PAGE_LIMIT', message: `This invoice has ${pageCount} pages; OCR supports at most ${maxPages}. The complete original is retained. Enter the entire invoice manually or provide a complete document within the limit.`, pageCount, maxPages });
  }

  private async buildOcrImageDataUrls(file: PreparedOcrUpload): Promise<OcrPages> {
    if (file.ocrPages) return file.ocrPages;
    const flags: string[] = [];
    const isPdf =
      file.mimetype === 'application/pdf' ||
      file.originalname?.toLowerCase().endsWith('.pdf');

    if (isPdf) {
      const pages = await this.openOcrPdf(file.buffer);
      const maxPages = this.ocrMaxPages();
      if (pages.length === 0) throw new BadRequestException('PDF contains no pages');
      if (pages.length > maxPages) throw this.pageLimitError(pages.length, maxPages);
      const pageBuffers: Buffer[] = [];
      for await (const image of pages) pageBuffers.push(Buffer.from(image));
      if (pageBuffers.length !== pages.length) throw new BadRequestException('Some invoice pages could not be rendered. Provide a complete readable original.');

      const selectedPages = pageBuffers;
      const imageDataUrls = await Promise.all(
        selectedPages.map((buffer) => this.bufferToVisionDataUrl(buffer)),
      );
      return {
        imageDataUrls,
        pageCount: pageBuffers.length,
        flags,
      };
    }

    const detected = await fileTypeFromBuffer(file.buffer);
    if (!detected || !detected.mime.startsWith('image/')) {
      throw new BadRequestException('Unsupported invoice image type');
    }

    return {
      imageDataUrls: [await this.bufferToVisionDataUrl(file.buffer)],
      pageCount: 1,
      flags,
    };
  }

  private async bufferToVisionDataUrl(buffer: Buffer): Promise<string> {
    const normalized = await sharp(buffer, { failOn: 'error' })
      .rotate()
      .resize({
        width: 1800,
        height: 1800,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer();

    return `data:image/jpeg;base64,${normalized.toString('base64')}`;
  }

  private async extractPurchaseInvoiceJson(
    imageDataUrls: string[],
  ): Promise<Record<string, any>> {
    const contentText = await extractWithCodexOAuth(PURCHASE_INVOICE_EXTRACTION_PROMPT, imageDataUrls);
    try {
      const parsed = this.parseJsonObject(contentText);
      const draft = parsed?.draft;
      if (!draft || typeof draft !== 'object' || !Array.isArray(draft.items)) {
        throw new Error('Missing invoice draft or items');
      }
      return draft;
    } catch (error: any) {
      this.logger.error(
        `purchase-invoices/ocr/extract: failed to parse JSON response: ${error?.message || error}`,
      );
      throw new ServiceUnavailableException(
        'Invoice OCR returned an unreadable result. Try another scan or enter the bill manually.',
      );
    }
  }

  /** Removes the extra rows a read lists when its file holds the same bill printed more than once. */
  private keepOneInvoiceCopy(raw: Record<string, any>): Record<string, any> {
    const lines = raw.items.map((item: any, index: number) => this.normalizeExtractedPurchaseLine(item, index + 1));
    const repeated = repeatedLineSets(lines, raw.items);
    if (!repeated || !totalsCoverOneSet(repeated.rows.map(row => lines[row.index]), repeated.copies, {
      taxableAmount: this.optionalMoney(raw.taxableAmount),
      netPayable: this.optionalMoney(raw.netPayable ?? raw.totalAmount),
      charges: (this.optionalMoney(raw.tcsAmount) ?? 0) + (this.optionalMoney(raw.rounding) ?? 0),
      adjustments: [raw.tradeDiscount, raw.specialDiscount, raw.cashDiscount, raw.damageAdjustment, raw.visibilityAmount, raw.creditDebitAdjustment]
        .map(value => this.optionalMoney(value)),
    }, (expected, actual) => this.withinTolerance(expected, actual))) return raw;
    return {
      ...raw,
      items: repeated.rows.map(({ index, serialNumber }) => ({ ...raw.items[index], serialNumber })),
      ocrFlags: [...this.stringArray(raw.ocrFlags), REPEATED_COPY_FLAG],
    };
  }

  private copyIgnored(raw: Record<string, any>) {
    return this.stringArray(raw?.ocrFlags).includes(REPEATED_COPY_FLAG);
  }

  // The second read is compared row by row. Drop its repeats only when that lines it up with the draft.
  private onlyOneCopy(read: any, kept: number) {
    if (!Array.isArray(read?.items) || read.items.length <= kept) return read;
    const repeated = repeatedLineSets(read.items.map((item: any, index: number) => this.normalizeExtractedPurchaseLine(item, index + 1)), read.items);
    return repeated?.rows.length === kept ? { ...read, items: repeated.rows.map(({ index }) => read.items[index]) } : read;
  }

  private parseJsonObject(content: string): any {
    const trimmed = String(content || '').trim();
    if (!trimmed) return {};
    try {
      return JSON.parse(trimmed);
    } catch {
      const first = trimmed.indexOf('{');
      const last = trimmed.lastIndexOf('}');
      if (first >= 0 && last > first) {
        return JSON.parse(trimmed.slice(first, last + 1));
      }
      throw new Error('No JSON object found');
    }
  }

  private normalizeExtractedPurchaseDraft(
    raw: Record<string, any>,
    documentFlags: string[],
  ): CreatePharmacyPurchaseInvoiceDto {
    const flags = [
      ...documentFlags,
      ...this.stringArray(raw?.ocrFlags),
    ];
    const itemsRaw = Array.isArray(raw?.items) ? raw.items : [];
    const billGst = this.billGstRates(raw, itemsRaw);
    if (billGst) flags.push('gst_rate_inferred_from_bill_total');
    const igstOnlyFooter =
      (this.optionalMoney(raw?.totalIgst) ?? 0) > 0 &&
      (this.optionalMoney(raw?.totalCgst) ?? 0) + (this.optionalMoney(raw?.totalSgst) ?? 0) === 0;
    const items = itemsRaw.map((item, index) =>
      this.normalizeExtractedPurchaseLine(item, index + 1, billGst, igstOnlyFooter),
    );
    if (items.length === 0) flags.push('missing_items');

    const invoiceDate = this.normalizeDateString(raw?.invoiceDate);
    const goodsReceivedDate = this.normalizeDateString(raw?.goodsReceivedDate);
    const dueDate = this.normalizeDateString(raw?.dueDate);
    const billType = this.normalizeBillType(raw?.billType);
    const printedTerms = this.cleanString(raw?.billType).toUpperCase();
    if (printedTerms && !['CASH', 'CREDIT'].includes(printedTerms)) flags.push('uncertain_bill_type');
    const distributorGstin = this.cleanString(raw?.distributorGstin).toUpperCase();

    const required: Array<[string, unknown]> = [
      ['distributorName', raw?.distributorName],
      ['distributorGstin', distributorGstin],
      ['distributorDlNo', raw?.distributorDlNo],
      ['invoiceNumber', raw?.invoiceNumber],
      ['invoiceDate', invoiceDate],
    ];
    for (const [field, value] of required) {
      if (!this.hasValue(value)) flags.push(`missing_${field}`);
    }
    if (!this.hasValue(raw?.netPayable ?? raw?.totalAmount)) flags.push('missing_netPayable');
    if (!this.hasValue(raw?.taxableAmount)) flags.push('missing_taxableAmount');
    if (distributorGstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(distributorGstin)) {
      flags.push('invalid_distributorGstin');
    }

    const lineTaxable = this.sum(items, (item) => item.taxableAmount || 0);
    const lineGst = this.sum(items, (item) => item.gstAmount || 0);
    const lineTotal = this.sum(items, (item) => item.lineTotal || 0);
    const totalCgst = this.optionalMoney(raw?.totalCgst);
    const totalSgst = this.optionalMoney(raw?.totalSgst);
    const totalIgst = this.optionalMoney(raw?.totalIgst);
    const totalGst =
      this.optionalMoney(raw?.totalGst) ??
      this.money((totalCgst || 0) + (totalSgst || 0) + (totalIgst || 0) || lineGst);
    const taxableAmount = this.optionalMoney(raw?.taxableAmount) ?? lineTaxable;
    const tcsAmount = this.optionalMoney(raw?.tcsAmount) ?? 0;
    const rounding = this.optionalMoney(raw?.rounding) ?? 0;
    const netPayable =
      this.optionalMoney(raw?.netPayable) ??
      this.optionalMoney(raw?.totalAmount) ??
      this.money(lineTotal + tcsAmount + rounding);
    const tradeDiscount = this.optionalMoney(raw?.tradeDiscount) ?? 0;
    const specialDiscount = this.optionalMoney(raw?.specialDiscount) ?? 0;
    const cashDiscount = this.optionalMoney(raw?.cashDiscount) ?? 0;
    const damageAdjustment = this.optionalMoney(raw?.damageAdjustment) ?? 0;
    const visibilityAmount = this.optionalMoney(raw?.visibilityAmount) ?? 0;
    const creditDebitAdjustment =
      this.optionalMoney(raw?.creditDebitAdjustment) ?? 0;
    const grossAmount =
      this.optionalMoney(raw?.grossAmount) ??
      this.money(
        taxableAmount +
          tradeDiscount +
          specialDiscount +
          cashDiscount +
          damageAdjustment +
          visibilityAmount +
          creditDebitAdjustment,
      );

    return {
      distributorName: this.cleanString(raw?.distributorName),
      distributorAddress: this.cleanString(raw?.distributorAddress),
      distributorGstin,
      distributorDlNo: this.cleanString(raw?.distributorDlNo),
      distributorFoodLicense: this.cleanString(raw?.distributorFoodLicense),
      invoiceNumber: this.cleanString(raw?.invoiceNumber),
      invoiceDate: invoiceDate || '',
      goodsReceivedDate,
      billType,
      dueDate,
      eWayBillNo: this.cleanString(raw?.eWayBillNo),
      casesTransport: this.cleanString(raw?.casesTransport),
      lrNo: this.cleanString(raw?.lrNo),
      salesmanName: this.cleanString(raw?.salesmanName),
      salesmanContact: this.cleanString(raw?.salesmanContact),
      buyerCode: this.cleanString(raw?.buyerCode),
      doctorNameOrRegNo: this.cleanString(raw?.doctorNameOrRegNo),
      urcCode: this.cleanString(raw?.urcCode),
      handwrittenNotes: this.cleanString(raw?.handwrittenNotes),
      source: PharmacyPurchaseInvoiceSourceDto.OCR,
      grossAmount,
      tradeDiscount,
      specialDiscount,
      cashDiscount,
      damageAdjustment,
      visibilityAmount,
      creditDebitAdjustment,
      taxableAmount,
      totalCgst: totalCgst || 0,
      totalSgst: totalSgst || 0,
      totalIgst: totalIgst || 0,
      totalGst,
      tcsAmount,
      rounding,
      netPayable,
      ocrFlags: this.blockingIssues(Array.from(new Set(flags))),
      items,
    };
  }

  /**
   * @cc [owner:nareshshah139,label:product;calculation] purchase-ocr-combined-row-gst-rate
   * A row's printed combined GST% MUST become equal CGST and SGST halves when the row prints no
   * split rate, or IGST when the bill total prints only IGST; a split read as all zeros MUST
   * count as unprinted beside a positive combined rate.
   * Printed non-zero CGST, SGST or IGST rates MUST win. A combined rate outside the standard slabs
   * MUST leave the row at 0% with the `gst_rate_not_standard_slab` line flag. A row-read rate is
   * read, not inferred, so it MUST NOT add `gst_rate_inferred_from_bill_total`. A row that prints
   * a positive GST amount but ends with no rate MUST get the blocking `gst_rate_missing` flag.
   */
  private rowGstRates(raw: Record<string, any>, igstOnlyFooter = false): GstRates & { combinedRate?: number; flag?: string } {
    const combined = this.optionalMoney(raw?.gstPercent ?? raw?.taxPercent) ?? 0;
    const split = [raw?.cgstPercent, raw?.sgstPercent, raw?.igstPercent].map((value) => this.optionalMoney(value));
    // Models often return 0/0/0 for split columns a combined-GST% bill does not print.
    const splitPrinted = combined > 0 ? split.some((rate) => !!rate) : split.some((rate) => rate !== undefined);
    if (splitPrinted || combined <= 0) {
      const [cgstPercent = 0, sgstPercent = 0, igstPercent = 0] = split;
      return { cgstPercent, sgstPercent, igstPercent };
    }
    if (!(STANDARD_GST_SLABS as readonly number[]).includes(combined)) {
      return { cgstPercent: 0, sgstPercent: 0, igstPercent: 0, flag: 'gst_rate_not_standard_slab' };
    }
    if (igstOnlyFooter) return { cgstPercent: 0, sgstPercent: 0, igstPercent: combined, combinedRate: combined };
    const half = this.money(combined / 2);
    return { cgstPercent: half, sgstPercent: half, igstPercent: 0, combinedRate: combined };
  }

  private billGstRates(
    raw: Record<string, any>,
    itemsRaw: Record<string, any>[],
  ): GstRates | undefined {
    const rowRates = itemsRaw.map((item) => this.rowGstRates(item));
    if (rowRates.some((rates) => rates.cgstPercent + rates.sgstPercent + rates.igstPercent > 0)) {
      return undefined;
    }
    const split = (this.optionalMoney(raw?.totalCgst) ?? 0) + (this.optionalMoney(raw?.totalSgst) ?? 0);
    const integrated = this.optionalMoney(raw?.totalIgst) ?? 0;
    if ((split > 0) === (integrated > 0)) return undefined;
    const taxable = this.sum(itemsRaw, (item) => this.optionalMoney(item?.taxableAmount ?? item?.taxableValue) ?? 0);
    const slabs = STANDARD_GST_SLABS.filter(
      (slab) => slab > 0 && this.withinTolerance((taxable * slab) / 100, split + integrated),
    );
    if (slabs.length !== 1) return undefined;
    return integrated > 0
      ? { cgstPercent: 0, sgstPercent: 0, igstPercent: slabs[0] }
      : { cgstPercent: this.money(slabs[0] / 2), sgstPercent: this.money(slabs[0] / 2), igstPercent: 0 };
  }

  private normalizeExtractedPurchaseLine(
    raw: Record<string, any>,
    serialNumber: number,
    billGst?: GstRates,
    igstOnlyFooter = false,
  ): CreatePharmacyPurchaseInvoiceItemDto {
    const flags = this.stringArray(raw?.ocrFlags);
    const expiry = this.normalizeExpiry(raw);
    const productName = this.cleanString(
      raw?.productName ?? raw?.itemName ?? raw?.drugName ?? raw?.description,
    );
    const manufacturer = this.cleanString(
      raw?.manufacturer ?? raw?.manufacturerName ?? raw?.mfg,
    );
    const packSize = this.cleanString(raw?.packSize ?? raw?.pack);
    const packUnitType = this.cleanString(
      raw?.packUnitType ?? raw?.unitType ?? raw?.unit,
    );
    const hsnCode = this.cleanString(raw?.hsnCode ?? raw?.hsn);
    const batchNumber = this.cleanString(raw?.batchNumber ?? raw?.batchNo);
    const quantityPurchased =
      this.optionalQuantity(
        raw?.quantityPurchased ?? raw?.paidQuantity ?? raw?.quantity ?? raw?.qty,
      ) ?? 0;
    const freeQuantity = this.optionalQuantity(raw?.freeQuantity ?? raw?.freeQty) ?? 0;
    const taxableAmount =
      this.optionalMoney(raw?.taxableAmount ?? raw?.taxableValue) ?? 0;
    const rowGst = this.rowGstRates(raw, igstOnlyFooter);
    if (rowGst.flag) flags.push(rowGst.flag);
    const { cgstPercent, sgstPercent, igstPercent } = billGst ?? rowGst;
    const printedGstAmount = this.optionalMoney(raw?.gstAmount ?? raw?.taxAmount);
    if (
      !billGst &&
      rowGst.combinedRate &&
      printedGstAmount !== undefined &&
      !this.withinTolerance((taxableAmount * rowGst.combinedRate) / 100, printedGstAmount)
    ) {
      flags.push('gst_amount_disagrees_with_rate');
    }
    // A printed GST amount with no established rate must not post at 0%, even when the amount
    // is within the Rs 1 line tolerance of 0% (a small row on a bill whose footer is unsplit).
    if (!rowGst.flag && cgstPercent + sgstPercent + igstPercent === 0 && (printedGstAmount ?? 0) > 0) {
      flags.push('gst_rate_missing');
    }
    const gstAmount =
      printedGstAmount ??
      this.money((taxableAmount * (cgstPercent + sgstPercent + igstPercent)) / 100);
    const lineTotal =
      this.optionalMoney(raw?.lineTotal ?? raw?.totalAmount ?? raw?.amount) ??
      this.money(taxableAmount + gstAmount);
    const purchaseRate =
      this.optionalMoney(raw?.purchaseRate ?? raw?.rate ?? raw?.ptr) ??
      (quantityPurchased > 0 ? this.money(taxableAmount / quantityPurchased) : 0);
    const confidenceValue = raw?.ocrConfidence ?? raw?.confidence;
    const confidence = confidenceValue !== undefined && confidenceValue !== null && confidenceValue !== '' && Number.isFinite(Number(confidenceValue))
      ? Number(confidenceValue) : undefined;

    for (const [field, value] of [
      ['productName', productName],
      ['packSize', packSize],
      ['packUnitType', packUnitType],
      ['hsnCode', hsnCode],
      ['batchNumber', batchNumber],
      ['expiry', expiry.month && expiry.year],
      ['quantityPurchased', raw?.quantityPurchased ?? raw?.paidQuantity ?? raw?.quantity ?? raw?.qty],
      ['mrp', raw?.mrp],
      ['purchaseRate', raw?.purchaseRate ?? raw?.rate ?? raw?.ptr],
      ['taxableAmount', raw?.taxableAmount ?? raw?.taxableValue],
    ]) {
      if (!this.hasValue(value)) flags.push(`missing_${field}`);
    }
    if (confidence !== undefined && confidence < 0.9) {
      flags.push('low_confidence_line');
    }

    return {
      serialNumber:
        this.optionalInteger(raw?.serialNumber ?? raw?.srNo ?? raw?.lineNumber) ??
        serialNumber,
      productName,
      manufacturer,
      packSize,
      packUnitType,
      likelyPackUnitType: STOCK_UNITS.find((unit) => unit.label.toLowerCase() === this.cleanString(raw?.likelyPackUnitType).toLowerCase())?.label,
      hsnCode,
      batchNumber,
      expiryMonth: expiry.month || 0,
      expiryYear: expiry.year || 0,
      quantityPurchased,
      freeQuantity,
      mrp: this.optionalMoney(raw?.mrp) ?? 0,
      oldMrp: this.optionalMoney(raw?.oldMrp),
      discountPercent:
        this.optionalMoney(raw?.discountPercent ?? raw?.discount) ?? 0,
      specialDiscountPercent:
        this.optionalMoney(raw?.specialDiscountPercent) ?? 0,
      schemeAmount: this.optionalMoney(raw?.schemeAmount) ?? 0,
      purchaseRate,
      taxableAmount,
      cgstPercent,
      sgstPercent,
      igstPercent,
      gstAmount,
      lineTotal,
      ocrConfidence: confidence,
      ocrFlags: this.blockingIssues(Array.from(new Set(flags))),
    };
  }

  private normalizeBillType(value: unknown): PharmacyPurchaseBillTypeDto {
    const raw = this.cleanString(value).toUpperCase();
    return raw.includes('CASH') && !raw.includes('CREDIT')
      ? PharmacyPurchaseBillTypeDto.CASH
      : PharmacyPurchaseBillTypeDto.CREDIT;
  }

  private normalizeDateString(value: unknown): string | undefined {
    if (!this.hasValue(value)) return undefined;
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
      return value.toISOString().slice(0, 10);
    }
    const raw = this.cleanString(value)
      .replace(/\b(\d{1,2})(st|nd|rd|th)\b/gi, '$1')
      .replace(/\./g, '/');
    if (!raw) return undefined;
    const iso = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (iso) return this.datePartsToInput(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    const dmy = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
    if (dmy) {
      const year = this.normalizeYear(Number(dmy[3]));
      return this.datePartsToInput(year, Number(dmy[2]), Number(dmy[1]));
    }
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? undefined : this.datePartsToInput(parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate());
  }

  private datePartsToInput(
    year: number,
    month: number,
    day: number,
  ): string | undefined {
    if (
      !Number.isInteger(year) ||
      !Number.isInteger(month) ||
      !Number.isInteger(day) ||
      year < 1900 ||
      month < 1 ||
      month > 12 ||
      day < 1 ||
      day > 31
    ) {
      return undefined;
    }
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return undefined;
    }
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  private normalizeExpiry(raw: Record<string, any>): {
    month?: number;
    year?: number;
  } {
    const month = this.optionalInteger(raw?.expiryMonth);
    const year = this.optionalInteger(raw?.expiryYear);
    if (month && month >= 1 && month <= 12 && year) {
      return { month, year: this.normalizeYear(year) };
    }
    const combined = this.cleanString(
      raw?.expiry ?? raw?.expiryDate ?? raw?.exp ?? raw?.expDate,
    );
    const match = combined.match(/(\d{1,2})\s*[-/]\s*(\d{2,4})/);
    if (!match) return {};
    const parsedMonth = Number(match[1]);
    if (parsedMonth < 1 || parsedMonth > 12) return {};
    return {
      month: parsedMonth,
      year: this.normalizeYear(Number(match[2])),
    };
  }

  private normalizeYear(year: number): number {
    if (year < 100) return year >= 70 ? 1900 + year : 2000 + year;
    return year;
  }

  private cleanString(value: unknown): string {
    if (value === null || value === undefined) return '';
    return String(value).replace(/\s+/g, ' ').trim();
  }

  private stringArray(value: unknown): string[] {
    if (!value) return [];
    if (Array.isArray(value)) {
      return value.map((item) => this.cleanString(item)).filter(Boolean);
    }
    return this.cleanString(value)
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }

  private optionalQuantity(value: unknown): number | undefined {
    if (value === null || value === undefined || value === '') return undefined;
    const parsed = Number(typeof value === 'string' ? value.replace(/,/g, '') : value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  private optionalMoney(value: unknown): number | undefined {
    if (value === null || value === undefined || value === '') return undefined;
    if (typeof value === 'string') {
      const cleaned = value.replace(/[₹,\s]/g, '');
      const parsed = Number(cleaned);
      return Number.isFinite(parsed) ? this.money(parsed) : undefined;
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) ? this.money(parsed) : undefined;
  }

  private optionalInteger(value: unknown): number | undefined {
    const parsed = this.optionalQuantity(value);
    return parsed !== undefined && Number.isInteger(parsed) ? parsed : undefined;
  }

  private hasValue(value: unknown): boolean {
    return value !== null && value !== undefined && String(value).trim() !== '';
  }

  private isExpired(
    expiryDate?: Date | string | null,
    now = new Date(),
  ): boolean {
    if (!expiryDate) return false;
    return new Date(expiryDate).getTime() < now.getTime();
  }

  private validateHeader(dto: CreatePharmacyPurchaseInvoiceDto) {
    const invoiceDate = this.parseCalendarDay(dto.invoiceDate, 'invoiceDate');
    const goodsReceivedDate = dto.goodsReceivedDate
      ? this.parseCalendarDay(dto.goodsReceivedDate, 'goodsReceivedDate')
      : undefined;
    const dueDate = dto.dueDate
      ? this.parseCalendarDay(dto.dueDate, 'dueDate')
      : undefined;

    if (goodsReceivedDate && goodsReceivedDate < invoiceDate) {
      throw new BadRequestException(
        'Goods received date cannot be before invoice date',
      );
    }
    if (dueDate && dueDate < invoiceDate) {
      throw new BadRequestException('Due date cannot be before invoice date');
    }
    if (Math.abs(this.money(dto.rounding)) > 1) {
      throw new BadRequestException(
        'Rounding adjustment cannot exceed +/- Rs. 1',
      );
    }
    return { invoiceDate, goodsReceivedDate, dueDate };
  }

  private validatePurchaseInvoice(
    dto: CreatePharmacyPurchaseInvoiceDto,
  ): PurchaseValidationResult {
    const issues: string[] = [];
    for (const field of ['distributorDlNo'] as const) {
      if (!dto[field]?.trim()) issues.push(`${field} is required before review`);
    }
    if (dto.billType === PharmacyPurchaseBillTypeDto.CREDIT && !dto.dueDate) {
      issues.push('Due date is required for credit purchase bills before review');
    }
    // Retain the actual header flags with review issues so they can be reopened and corrected.
    issues.push(...this.blockingIssues(dto.ocrFlags).map((flag) => `OCR: ${flag}`));
    let unresolvedOcrFlags = this.countOcrFlags(dto.ocrFlags);
    let lineTaxableSum = 0;
    let lineGstSum = 0;
    let lineTotalSum = 0;

    dto.items.forEach((item, index) => {
      const lineLabel = `Line ${index + 1}`;
      const itemFlags = this.validateLineItem(item, lineLabel);
      issues.push(...itemFlags);
      unresolvedOcrFlags += this.countOcrFlags(item.ocrFlags);
      // Confidence gates automatic processing. A human can resolve the explicit
      // low-confidence OCR flag without falsifying the model's original score.
      lineTaxableSum += this.money(item.taxableAmount);
      lineGstSum += this.money(item.gstAmount);
      lineTotalSum += this.money(item.lineTotal);
    });

    const totalDiscount =
      this.money(dto.tradeDiscount) +
      this.money(dto.specialDiscount) +
      this.money(dto.cashDiscount) +
      this.money(dto.damageAdjustment) +
      this.money(dto.visibilityAmount) +
      this.money(dto.creditDebitAdjustment);
    const expectedTaxable = this.money(dto.grossAmount) - totalDiscount;
    if (!this.withinTolerance(expectedTaxable, dto.taxableAmount)) {
      issues.push(
        `Header taxable mismatch: gross minus discounts is ${this.money(expectedTaxable)}, supplied taxable is ${this.money(dto.taxableAmount)}`,
      );
    }

    const expectedTotalGst =
      this.money(dto.totalCgst) +
      this.money(dto.totalSgst) +
      this.money(dto.totalIgst);
    // A bill that prints only a combined GST total stores CGST, SGST and IGST as 0. Those are
    // unprinted, not a printed 0; the GST total is still checked against the rows below.
    const splitUnprinted = expectedTotalGst === 0 && this.money(dto.totalGst) > 0;
    if (!splitUnprinted && !this.withinTolerance(expectedTotalGst, dto.totalGst)) {
      issues.push(
        `Header GST mismatch: CGST+SGST+IGST is ${this.money(expectedTotalGst)}, supplied total GST is ${this.money(dto.totalGst)}`,
      );
    }

    const expectedNetPayable =
      this.money(dto.taxableAmount) +
      this.money(dto.totalGst) +
      this.money(dto.tcsAmount) +
      this.money(dto.rounding);
    if (!this.withinTolerance(expectedNetPayable, dto.netPayable)) {
      issues.push(
        `Header net payable mismatch: taxable+GST+TCS+rounding is ${this.money(expectedNetPayable)}, supplied net payable is ${this.money(dto.netPayable)}`,
      );
    }

    if (!this.withinTolerance(lineTaxableSum, dto.taxableAmount)) {
      issues.push(
        `Line taxable sum ${this.money(lineTaxableSum)} does not match header taxable ${this.money(dto.taxableAmount)}`,
      );
    }
    if (!this.withinTolerance(lineGstSum, dto.totalGst)) {
      issues.push(
        `Line GST sum ${this.money(lineGstSum)} does not match header GST ${this.money(dto.totalGst)}`,
      );
    }
    if (
      !this.withinTolerance(
        lineTotalSum,
        dto.netPayable - this.money(dto.tcsAmount) - this.money(dto.rounding),
      )
    ) {
      issues.push(
        `Line total sum ${this.money(lineTotalSum)} does not match taxable+GST total`,
      );
    }

    const status =
      unresolvedOcrFlags > 0
        ? 'OCR_REVIEW_REQUIRED'
        : issues.length > 0
          ? 'RECONCILIATION_FAILED'
          : 'DRAFT';

    return { status, unresolvedOcrFlags, reconciliationIssues: issues };
  }

  private validateLineItem(
    item: CreatePharmacyPurchaseInvoiceItemDto,
    lineLabel: string,
  ): string[] {
    const issues: string[] = [];
    for (const field of ['productName', 'packSize', 'packUnitType', 'hsnCode', 'batchNumber'] as const) {
      if (!item[field]?.trim()) issues.push(`${lineLabel}: ${field} is required before review`);
    }
    if (item.packUnitType?.trim() && !stockUnitFor(item.packUnitType) && !isPackContentUnit(item.packUnitType.trim())) {
      issues.push(`${lineLabel}: packUnitType must be a stock unit: ${STOCK_UNIT_CHOICES.map(choice => choice.label).join(' or ')}`);
    }
    if (!(Number(item.mrp) > 0)) issues.push(`${lineLabel}: mrp is required before review`);
    const quantityPurchased = Number(item.quantityPurchased);
    const freeQuantity = Number(item.freeQuantity ?? 0);
    if (quantityPurchased + freeQuantity <= 0) {
      throw new BadRequestException(
        `${lineLabel}: purchased quantity plus free quantity must be greater than zero`,
      );
    }

    if (!Number.isInteger(quantityPurchased) || !Number.isInteger(freeQuantity)) {
      issues.push(`${lineLabel}: purchase stock quantities must be whole numbers`);
    }
    const expectedTaxable = this.money(quantityPurchased * item.purchaseRate *
      (1 - (item.discountPercent + (item.specialDiscountPercent || 0)) / 100) - (item.schemeAmount || 0));
    if (!this.withinTolerance(expectedTaxable, item.taxableAmount)) {
      issues.push(`${lineLabel}: quantity, rate and discounts do not reconcile with the taxable amount.`);
    }

    const expiryDate = new Date(
      item.expiryYear,
      item.expiryMonth,
      0,
      23,
      59,
      59,
    );
    if (expiryDate < new Date()) {
      issues.push(`${lineLabel}: batch is already expired`);
    }

    const gstPercent =
      this.money(item.cgstPercent) +
      this.money(item.sgstPercent) +
      this.money(item.igstPercent);
    const expectedGst = (this.money(item.taxableAmount) * gstPercent) / 100;
    if (!this.withinTolerance(expectedGst, item.gstAmount)) {
      issues.push(
        `${lineLabel}: GST mismatch, expected ${this.money(expectedGst)} from taxable and GST rate`,
      );
    }

    const expectedLineTotal =
      this.money(item.taxableAmount) + this.money(item.gstAmount);
    if (!this.withinTolerance(expectedLineTotal, item.lineTotal)) {
      issues.push(
        `${lineLabel}: line total mismatch, taxable plus GST is ${this.money(expectedLineTotal)}`,
      );
    }

    return issues;
  }

  private toPurchaseInvoiceItemCreate(
    item: CreatePharmacyPurchaseInvoiceItemDto,
    lineNumber: number,
  ) {
    return {
      ocrSourceRef: item.ocrSourceRef || null,
      ocrLineKey: item.ocrLineKey || null,
      lineNumber,
      serialNumber: item.serialNumber,
      productName: item.productName.trim(),
      manufacturer: this.cleanString(item.manufacturer),
      packSize: item.packSize.trim(),
      packUnitType: item.packUnitType.trim(),
      likelyPackUnitType: item.likelyPackUnitType ?? null,
      hsnCode: item.hsnCode.trim(),
      batchNumber: item.batchNumber.trim(),
      expiryMonth: item.expiryMonth,
      expiryYear: item.expiryYear,
      quantityPurchased: Number(item.quantityPurchased),
      freeQuantity: Number(item.freeQuantity ?? 0),
      mrp: this.money(item.mrp),
      oldMrp: item.oldMrp === undefined ? undefined : this.money(item.oldMrp),
      discountPercent: this.money(item.discountPercent),
      specialDiscountPercent: this.money(item.specialDiscountPercent),
      schemeAmount: this.money(item.schemeAmount),
      purchaseRate: this.money(item.purchaseRate),
      taxableAmount: this.money(item.taxableAmount),
      cgstPercent: this.money(item.cgstPercent),
      sgstPercent: this.money(item.sgstPercent),
      igstPercent: this.money(item.igstPercent),
      gstAmount: this.money(item.gstAmount),
      lineTotal: this.money(item.lineTotal),
      ocrConfidence: item.ocrConfidence,
      ocrFlags: this.stringifyIssues(this.blockingIssues(item.ocrFlags)),
    };
  }

  private formatPurchaseInvoice(invoice: any) {
    // Old drafts may still contain the retired required-manufacturer check.
    // Apply the current policy without a migration or changing invoice contents.
    const rawIssues = this.parseIssues(invoice.reconciliationIssues);
    const reconciliationIssues = this.blockingIssues(rawIssues);
    const rawHeaderFlags = rawIssues.filter(issue => issue.startsWith('OCR: ')).map(issue => issue.slice(5));
    const ocrFlags = this.blockingIssues(rawHeaderFlags);
    let removedFlags = rawHeaderFlags.length - ocrFlags.length;
    let remainingFlags = ocrFlags.length;
    const items = Array.isArray(invoice.items) ? invoice.items.map((item: any) => {
      const rawFlags = this.parseIssues(item.ocrFlags);
      const flags = this.blockingIssues(rawFlags);
      removedFlags += rawFlags.length - flags.length;
      remainingFlags += flags.length;
      return { ...item, ocrFlags: flags };
    }) : undefined;
    // Preserve any unexplained counter discrepancy as a blocker.
    const unresolvedOcrFlags = Math.max(remainingFlags, (invoice.unresolvedOcrFlags ?? remainingFlags + removedFlags) - removedFlags);
    const retiredChecks = removedFlags > 0 || rawIssues.length !== reconciliationIssues.length;
    const status = retiredChecks && ['DRAFT', 'OCR_REVIEW_REQUIRED', 'RECONCILIATION_FAILED'].includes(invoice.status)
      ? unresolvedOcrFlags > 0 ? 'OCR_REVIEW_REQUIRED' : reconciliationIssues.length ? 'RECONCILIATION_FAILED' : 'DRAFT'
      : invoice.status;
    return {
      ...invoice,
      status,
      unresolvedOcrFlags,
      ocrFlags,
      reconciliationIssues,
      items,
      ...(status === 'STOCK_COMMITTED' && items ? { committedItems: items.filter((item: any) => item.inventoryItemId).map((item: any) => ({
        lineNumber: item.lineNumber, productName: item.productName, drugId: item.matchedDrugId,
        inventoryItemId: item.inventoryItemId, batchNumber: item.batchNumber,
        purchasedQuantity: Number(item.quantityPurchased), freeQuantity: Number(item.freeQuantity || 0),
        quantityCommitted: invoice.workflowReceiptId ? 0 : Number(item.quantityPurchased) + Number(item.freeQuantity || 0),
        expiryDate: item.expiryDate || null,
      })) } : {}),
    };
  }

  private normalizeSortBy(sortBy?: string): string {
    const allowed = new Set([
      'invoiceDate',
      'createdAt',
      'updatedAt',
      'netPayable',
      'invoiceNumber',
      'status',
    ]);
    if (!sortBy) return 'invoiceDate';
    if (!allowed.has(sortBy)) {
      throw new BadRequestException(`Unsupported sortBy field: ${sortBy}`);
    }
    return sortBy;
  }

  private sum<T>(items: T[], pick: (item: T) => number): number {
    return this.money(items.reduce((total, item) => total + pick(item), 0));
  }

  private percent(numerator: number, denominator: number): number {
    if (!denominator) return 0;
    return this.money((numerator / denominator) * 100);
  }

  private unitCost(amount: number, quantity: number): number {
    if (!quantity) return 0;
    return this.money(amount / quantity);
  }

  private weightedAverage<T>(
    items: T[],
    value: (item: T) => number,
    weight: (item: T) => number,
  ): number {
    const totalWeight = items.reduce((total, item) => total + weight(item), 0);
    if (!totalWeight) return 0;
    const weightedTotal = items.reduce(
      (total, item) => total + value(item) * weight(item),
      0,
    );
    return this.money(weightedTotal / totalWeight);
  }

  private parseCalendarDay(value: string, fieldName: string): Date {
    if (!isCalendarDate(value)) {
      throw new BadRequestException(calendarDateMessage(fieldName));
    }
    return new Date(`${value}T00:00:00.000Z`);
  }

  private parseTimestamp(value: string, fieldName: string): Date {
    const day = /^\d{4}-\d{2}-\d{2}(?=$|T)/.exec(value)?.[0];
    if (day && !isCalendarDate(day)) {
      throw new BadRequestException(calendarDateMessage(fieldName));
    }
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${fieldName} must be a valid date`);
    }
    return parsed;
  }

  private endOfDay(date: Date): Date {
    const result = new Date(date);
    result.setUTCHours(23, 59, 59, 999);
    return result;
  }

  private countOcrFlags(flags?: string[]): number {
    return this.blockingIssues(flags).length;
  }

  private blockingIssues(value?: string | string[] | null): string[] {
    return this.parseIssues(value).filter(flag => {
      const body = flag.trim().replace(/^(?:(?:AUTO|OCR):\s*|Line \d+:\s*)+/i, '');
      return !!body && !/^(?:missing[_\s-]+manufacturer|manufacturer (?:is )?(?:missing|required(?: before review)?))\.?$/i.test(body);
    });
  }

  private withinTolerance(expected: number, actual: number): boolean {
    const paise = (value: number) => Math.round(this.money(value) * 100);
    return Math.abs(paise(expected) - paise(actual)) <= this.tolerance * 100;
  }

  private money(value: unknown): number {
    const parsed = Number(value ?? 0);
    return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
  }

  private toPositiveInt(value: unknown, fallback: number): number {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
  }

  private emptyToUndefined(value?: string): string | undefined {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  }

  private stringifyIssues(issues: string[]): string | undefined {
    return issues.length > 0 ? JSON.stringify(issues) : undefined;
  }

  private parseIssues(value?: string | string[] | null): string[] {
    if (!value) return [];
    if (Array.isArray(value)) return value.map(String);
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [String(value)];
    }
  }

  /**
   * @cc [owner:nareshshah139,label:security] purchase-conflict-disclosure
   * Duplicate recovery MUST identify the actual unique key and disclose invoice identity and status only in the authenticated branch after current read capability is checked. Unknown keys and denied reads MUST NOT disclose or guess invoice details.
   */
  private async draftConflict(error: any, dto: CreatePharmacyPurchaseInvoiceDto, branchId: string, canReadExisting: boolean) {
    const target = error?.meta?.target;
    const matches = (fields: string[]) => Array.isArray(target) && target.length === fields.length && fields.every(field => target.includes(field));
    const receipt = matches(['branchId', 'workflowReceiptId']);
    const duplicate = matches(['branchId', 'distributorGstin', 'invoiceNumber']);
    const code = receipt ? 'PURCHASE_RECEIPT_ALREADY_LINKED' : duplicate ? 'PURCHASE_DUPLICATE_INVOICE' : 'PURCHASE_CONFLICT';
    const message = receipt ? 'This inward receipt is already linked to a purchase invoice. Open that bill to check it; stock must not be received again.' : duplicate ? 'An invoice with this supplier GSTIN and invoice number is already saved. Open the existing invoice to continue.' : 'The purchase conflicts with a saved record. Ask an authorized colleague to check it before trying again.';
    const where = duplicate ? { branchId, distributorGstin: dto.distributorGstin.trim().toUpperCase(), invoiceNumber: dto.invoiceNumber.trim() } : receipt && dto.workflowReceiptId ? { branchId, workflowReceiptId: dto.workflowReceiptId } : null;
    const existing = canReadExisting && where ? await (this.prisma as any).pharmacyPurchaseInvoice.findFirst({ where, select: this.conflictInvoiceMetadata }) : null;
    return new ConflictException({ code, message, ...(existing ? { existingInvoiceId: existing.id, existingInvoice: existing } : {}) });
  }

  private isUniqueConstraintError(error: any): boolean {
    return error?.code === 'P2002';
  }
}
