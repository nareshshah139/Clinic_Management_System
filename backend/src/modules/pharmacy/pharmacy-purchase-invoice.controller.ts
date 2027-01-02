import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Request,
  Res,
  StreamableFile,
  UploadedFile,
  UploadedFiles,
  UseInterceptors,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Response } from 'express';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard';
import { Roles } from '../../shared/decorators/roles.decorator';
import { Permissions } from '../../shared/decorators/permissions.decorator';
import { AI_THROTTLE } from '../../shared/http/throttling';
import { PharmacyPurchaseInvoiceService } from './pharmacy-purchase-invoice.service';
import { scanProgress, trackScan } from './purchase-scan-progress';
import {
  ConfirmPharmacyPurchaseMasterDto,
  CreatePharmacyPurchaseInvoiceDto,
  ImportPharmacyPurchaseInvoiceDto,
  RejectPharmacyPurchaseInvoiceDto,
  RecoverUnlinkedPurchaseImportDto,
  RecoverDelegatedPurchaseImportDto,
  QueryPharmacyPurchaseAnalyticsDto,
  QueryPharmacyPurchaseInvoiceDto,
  ReviewPharmacyPurchaseInvoiceDto,
  UpdatePharmacyPurchaseInvoiceDraftDto,
  ReopenPharmacyPurchaseInvoiceDto,
  SavePharmacyPurchaseSupplierDto,
  CorrectPharmacyPurchaseSupplierGstinDto,
  PurchaseProductCatalogDto,
  PurchaseProductKindDto,
  SuggestPharmacyPurchaseMasterMatchesDto,
  QueryPurchaseLearningMetricsDto,
  ForgetPurchaseLessonDto,
} from './dto/pharmacy-purchase-invoice.dto';

const PURCHASE_OCR_UPLOAD_LIMIT_BYTES = (() => {
  const mb = Number(process.env.PHARMACY_PURCHASE_OCR_MAX_FILE_MB || 25);
  const safeMb = Number.isFinite(mb) && mb > 0 ? mb : 25;
  return safeMb * 1024 * 1024;
})();

function purchaseInvoiceDocumentFilter(_req: any, file: any, cb: any) {
  if (!file || !file.mimetype) {
    return cb(new BadRequestException('Invalid file'), false);
  }
  if (!/^image\//i.test(file.mimetype) && file.mimetype !== 'application/pdf') {
    return cb(
      new BadRequestException('Only image or PDF invoice files are allowed'),
      false,
    );
  }
  return cb(null, true);
}

/**
 * @cc [owner:nareshshah139,label:product;target] purchase-role-permission-boundary
 * Invoice endpoints MUST enforce both the allowed role and corresponding existing permission
 * using the authenticated branch; Reception access MUST NOT grant unrelated stock, payment or
 * administrative powers.
 * Acceptance: INV-40. Validation and open gaps:
 * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
 */
@ApiTags('Pharmacy Purchase Invoices')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('pharmacy/purchase-invoices')
export class PharmacyPurchaseInvoiceController {
  constructor(
    private readonly purchaseInvoiceService: PharmacyPurchaseInvoiceService,
  ) {}

  @Get('capabilities')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.DOCTOR, UserRole.RECEPTION)
  @ApiOperation({ summary: 'Return effective purchase permissions for the signed-in user' })
  capabilities(@Request() req: any) {
    return this.purchaseInvoiceService.capabilities(req.user);
  }

  @Get('suppliers')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.DOCTOR, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:create', 'inventory:po:create', 'pharmacy:purchase-invoice:read', 'inventory:po:read'])
  @ApiOperation({ summary: 'List active branch suppliers for invoice identity matching' })
  suppliers(@Request() req: any) {
    return this.purchaseInvoiceService.purchaseSuppliers(req.user.branchId);
  }

  @Post('suppliers')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions('inventory:supplier:create', ['pharmacy:purchase-invoice:create', 'inventory:po:create'])
  @ApiOperation({ summary: 'Save a verified supplier from invoice review without changing invoices or stock' })
  saveSupplier(@Body() dto: SavePharmacyPurchaseSupplierDto, @Request() req: any) {
    return this.purchaseInvoiceService.savePurchaseSupplier(dto, req.user.branchId);
  }

  @Patch('suppliers/:id/gstin')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions('inventory:supplier:update', ['pharmacy:purchase-invoice:create', 'inventory:po:create'])
  @ApiOperation({ summary: 'Correct a verified saved supplier GSTIN without rewriting historical invoices' })
  correctSupplierGstin(@Param('id') id: string, @Body() dto: CorrectPharmacyPurchaseSupplierGstinDto, @Request() req: any) {
    return this.purchaseInvoiceService.correctPurchaseSupplierGstin(id, dto, req.user.branchId, req.user.id);
  }

  @Patch('master-records/:id')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions('pharmacy:drug:update', ['pharmacy:purchase-invoice:create', 'inventory:po:create'])
  @ApiOperation({ summary: 'Correct verified catalog details from the invoice screen' })
  updateProductCatalog(@Param('id') id: string, @Body() dto: PurchaseProductCatalogDto, @Request() req: any) {
    return this.purchaseInvoiceService.updateProductCatalog(id, dto, req.user.branchId);
  }

  /**
   * @cc [owner:nareshshah139,label:security] purchase-kind-only-route
   * Recording a saved product's kind MUST need only invoice intake access, and a request carrying any
   * field besides productKind MUST be refused. Other product changes keep product-edit permission.
   */
  @Patch('master-records/:id/kind')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:create', 'inventory:po:create'])
  @ApiOperation({ summary: 'Record the kind of a saved product that has none, from the invoice screen' })
  @ApiBody({ type: PurchaseProductKindDto })
  setProductKind(
    @Param('id') id: string,
    // Typed as object so the global whitelist pipe leaves extra fields for this pipe to refuse.
    @Body(new ValidationPipe({ expectedType: PurchaseProductKindDto, whitelist: true, forbidNonWhitelisted: true })) body: object,
    @Request() req: any,
  ) {
    return this.purchaseInvoiceService.setProductKind(id, (body as PurchaseProductKindDto).productKind, req.user.branchId, req.user.id);
  }

  @Post('drafts')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:create', 'inventory:po:create'])
  @ApiOperation({
    summary:
      'Create a purchase invoice draft from manual entry or reviewed OCR output',
  })
  @ApiResponse({ status: 201, description: 'Purchase invoice draft created' })
  @ApiResponse({
    status: 409,
    description: 'Distributor GSTIN and invoice number already exist',
  })
  async createDraft(
    @Body() dto: CreatePharmacyPurchaseInvoiceDto,
    @Request() req: any,
  ) {
    const access = await this.purchaseInvoiceService.capabilities(req.user);
    return this.purchaseInvoiceService.createDraft(
      dto,
      req.user.branchId,
      req.user.id,
      access.read,
      undefined,
      access.editProduct,
    );
  }

  @Patch('drafts/:id')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:create', 'inventory:po:create'])
  @ApiOperation({ summary: 'Correct an unreviewed purchase invoice draft' })
  async updateDraft(@Param('id') id: string, @Body() dto: UpdatePharmacyPurchaseInvoiceDraftDto, @Request() req: any) {
    const access = await this.purchaseInvoiceService.capabilities(req.user);
    return this.purchaseInvoiceService.updateDraft(id, dto, req.user.branchId, req.user.id, access.read, access.editProduct);
  }

  @Post('ocr/pages/extract')
  @AI_THROTTLE
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:create', 'inventory:po:create'])
  @UseInterceptors(FilesInterceptor('files',10,{storage:memoryStorage(),limits:{fileSize:PURCHASE_OCR_UPLOAD_LIMIT_BYTES},fileFilter:purchaseInvoiceDocumentFilter}))
  extractPages(@UploadedFiles() files:Express.Multer.File[],@Headers('x-scan-id') scanId:string|undefined,@Request() req:any){return trackScan(scanId,req.user.branchId,req.user.id,()=>this.purchaseInvoiceService.extractMany(files,req.user.branchId,req.user.id));}

  @Post('ocr/pages/import')
  @AI_THROTTLE
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:create','inventory:po:create'],['pharmacy:purchase-invoice:review','inventory:po:update'],['pharmacy:purchase-invoice:commit-stock','inventory:transaction:create'])
  @UseInterceptors(FilesInterceptor('files',10,{storage:memoryStorage(),limits:{fileSize:PURCHASE_OCR_UPLOAD_LIMIT_BYTES},fileFilter:purchaseInvoiceDocumentFilter}))
  async importPages(@UploadedFiles() files:Express.Multer.File[],@Body() dto:ImportPharmacyPurchaseInvoiceDto,@Headers('x-scan-id') scanId:string|undefined,@Request() req:any){const read=(await this.purchaseInvoiceService.capabilities(req.user)).read;return trackScan(scanId,req.user.branchId,req.user.id,()=>this.purchaseInvoiceService.importWithRecovery(files,dto.attemptId,req.user.branchId,req.user.id,dto.goodsReceivedDate,read));}

  @Post('ocr/extract')
  @AI_THROTTLE
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:create', 'inventory:po:create'])
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Extract a purchase invoice draft from an uploaded distributor invoice PDF or image',
  })
  @ApiResponse({
    status: 200,
    description:
      'Original upload archived and invoice details extracted; no invoice or stock rows are created',
  })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      fileFilter: purchaseInvoiceDocumentFilter,
      limits: {
        fileSize: PURCHASE_OCR_UPLOAD_LIMIT_BYTES,
        files: 1,
      },
    }),
  )
  extractFromDocument(
    @UploadedFile() file: Express.Multer.File,
    @Headers('x-scan-id') scanId: string | undefined,
    @Request() req: any,
  ) {
    return trackScan(scanId, req.user.branchId, req.user.id, () => this.purchaseInvoiceService.extractDraftFromDocument(
      file,
      req.user.branchId,
      req.user.id,
    ));
  }

  @Get('ocr/progress/:scanId')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:create', 'inventory:po:create'])
  @ApiOperation({ summary: 'Read which step a running bill scan has reached' })
  scanProgress(@Param('scanId') scanId: string, @Request() req: any) {
    const progress = scanProgress(scanId, req.user.branchId, req.user.id);
    if (!progress) throw new NotFoundException('No running scan with this id');
    return progress;
  }

  @Get('documents')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.DOCTOR, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:read', 'inventory:po:read'])
  @ApiOperation({ summary: 'List recent original uploads awaiting invoice linkage' })
  listUnlinkedDocuments(@Request() req: any) {
    return this.purchaseInvoiceService.listUnlinkedDocuments(req.user.branchId);
  }

  @Get('documents/:documentId/source-map')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.DOCTOR, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:read', 'inventory:po:read'])
  getSourceMap(@Param('documentId') id: string, @Request() req: any) {
    return this.purchaseInvoiceService.getSourceMap(id,req.user.branchId);
  }

  @Post('documents/:documentId/source-map')
  @AI_THROTTLE
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:read', 'inventory:po:read'], ['pharmacy:purchase-invoice:create', 'inventory:po:create'])
  locateSources(@Param('documentId') id: string, @Request() req: any) {
    return this.purchaseInvoiceService.locateDocumentSources(id,req.user.branchId);
  }

  @Get('documents/:documentId/pages/:page')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.DOCTOR, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:read', 'inventory:po:read'])
  async previewPage(@Param('documentId') id: string, @Param('page') page: string, @Request() req: any, @Res({ passthrough:true }) res: Response) {
    const data = await this.purchaseInvoiceService.getDocumentPreview(id,Number(page),req.user.branchId);
    res.set({ 'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff' });
    return new StreamableFile(data,{type:'image/jpeg',length:data.length});
  }

  @Get('documents/:documentId')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.DOCTOR, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:read', 'inventory:po:read'])
  @ApiOperation({ summary: 'Download the exact original invoice photo or PDF' })
  async getOriginalDocument(@Param('documentId') documentId: string, @Request() req: any, @Res({ passthrough: true }) res: Response) {
    const document = await this.purchaseInvoiceService.getOriginalDocument(documentId, req.user.branchId);
    const fileName = encodeURIComponent(document.fileName).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    res.set({
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
    });
    return new StreamableFile(Buffer.from(document.data), {
      type: document.mimeType, length: document.sizeBytes,
      disposition: `attachment; filename="invoice-original"; filename*=UTF-8''${fileName}`,
    });
  }

  @Post(':id/reject')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:create', 'inventory:po:create'], ['pharmacy:purchase-invoice:review', 'inventory:po:update'])
  rejectInvoice(@Param('id') id: string, @Body() dto: RejectPharmacyPurchaseInvoiceDto, @Request() req: any) {
    return this.purchaseInvoiceService.rejectUnpostedInvoice(id, req.user.branchId, req.user.id, dto.expectedUpdatedAt, dto.reason);
  }

  @Post('ocr/recover-unlinked')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:create', 'inventory:po:create'],
    ['pharmacy:purchase-invoice:read', 'inventory:po:read'], ['pharmacy:purchase-invoice:review', 'inventory:po:update'])
  recoverUnlinked(@Body() dto: RecoverUnlinkedPurchaseImportDto, @Request() req: any) {
    return this.purchaseInvoiceService.recoverUnlinkedImport(dto.recoveryId, req.user.branchId, req.user.id, dto);
  }

  /**
   * @cc [owner:nareshshah139,label:security] delegated-recovery-permissions
   * Recovering another operator's import MUST require purchase read, create and review access;
   * the recovering actor and branch MUST come from authentication, never the submitted handoff.
   */
  @Post('ocr/recover-delegated')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:create', 'inventory:po:create'],
    ['pharmacy:purchase-invoice:read', 'inventory:po:read'], ['pharmacy:purchase-invoice:review', 'inventory:po:update'])
  recoverDelegated(@Body() dto: RecoverDelegatedPurchaseImportDto, @Request() req: any) {
    return this.purchaseInvoiceService.recoverDelegatedImport({ branchId: req.user.branchId, userId: req.user.id }, dto);
  }

  @Post('ocr/import-attempts/:attemptId/resolve')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:create', 'inventory:po:create'])
  resolveImport(@Param('attemptId') id: string, @Request() req: any) {
    return this.purchaseInvoiceService.resolveImportAttempt(id, req.user.branchId, req.user.id);
  }

  @Post('ocr/import')
  @AI_THROTTLE
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(
    ['pharmacy:purchase-invoice:create', 'inventory:po:create'],
    ['pharmacy:purchase-invoice:review', 'inventory:po:update'],
    ['pharmacy:purchase-invoice:commit-stock', 'inventory:transaction:create'],
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Extract and save an invoice, then automatically commit stock only when all checks pass' })
  @UseInterceptors(FileInterceptor('file', {
    storage: memoryStorage(), fileFilter: purchaseInvoiceDocumentFilter,
    limits: { fileSize: PURCHASE_OCR_UPLOAD_LIMIT_BYTES, files: 1 },
  }))
  async importFromDocument(@UploadedFile() file: Express.Multer.File, @Body() dto: ImportPharmacyPurchaseInvoiceDto, @Headers('x-scan-id') scanId: string | undefined, @Request() req: any) {
    const read = (await this.purchaseInvoiceService.capabilities(req.user)).read;
    return trackScan(scanId, req.user.branchId, req.user.id, () => this.purchaseInvoiceService.importWithRecovery([file], dto.attemptId, req.user.branchId, req.user.id, dto.goodsReceivedDate, read));
  }

  @Post(':id/process')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(
    ['pharmacy:purchase-invoice:create', 'inventory:po:create'],
    ['pharmacy:purchase-invoice:review', 'inventory:po:update'],
    ['pharmacy:purchase-invoice:commit-stock', 'inventory:transaction:create'],
  )
  @ApiOperation({ summary: 'Recheck a saved invoice and automatically commit fully validated stock' })
  processInvoice(@Param('id') id: string, @Request() req: any) {
    return this.purchaseInvoiceService.processInvoice(id, req.user.branchId, req.user.id);
  }

  /**
   * @cc [owner:nareshshah139,label:security] catalogue-check-reader-permissions
   * Exact catalogue checks MUST accept existing purchase create or review permissions, use the
   * authenticated branch, and grant no catalogue or stock mutation permission.
   */
  @Post('master-matches')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:create', 'inventory:po:create', 'pharmacy:purchase-invoice:review', 'inventory:po:update'])
  @ApiOperation({
    summary:
      'Inspect exact catalogue readiness and suggest products for purchase invoice lines',
  })
  suggestMasterMatches(
    @Body() dto: SuggestPharmacyPurchaseMasterMatchesDto,
    @Request() req: any,
  ) {
    return this.purchaseInvoiceService.suggestMasterMatches(
      dto.items,
      req.user.branchId,
      dto.supplierGstin,
    );
  }

  @Post('master-confirmations')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:create', 'inventory:po:create'])
  @ApiOperation({
    summary:
      'Confirm an OCR purchase line against the drug master or create a reviewed drug master record',
  })
  async confirmMaster(
    @Body() dto: ConfirmPharmacyPurchaseMasterDto,
    @Request() req: any,
  ) {
    return this.purchaseInvoiceService.confirmMasterRecord(
      dto,
      req.user.branchId,
      req.user.id || req.user.sub,
      (await this.purchaseInvoiceService.capabilities(req.user)).editProduct,
    );
  }

  @Get('master-products')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:create', 'inventory:po:create'])
  searchMasterProducts(@Query('q') q: string, @Request() req: any) {
    return this.purchaseInvoiceService.searchMasterProducts(q || '', req.user.branchId, req.user.id);
  }

  @Get()
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.DOCTOR, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:read', 'inventory:po:read'])
  @ApiOperation({ summary: 'List purchase invoice drafts' })
  findAll(
    @Query() query: QueryPharmacyPurchaseInvoiceDto,
    @Request() req: any,
  ) {
    return this.purchaseInvoiceService.findAll(query, req.user.branchId);
  }

  @Get('analytics/distributors')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.DOCTOR, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:read', 'inventory:po:read'])
  @ApiOperation({
    summary: 'Get distributor purchase analytics from reviewed invoices',
  })
  getDistributorAnalytics(
    @Query() query: QueryPharmacyPurchaseAnalyticsDto,
    @Request() req: any,
  ) {
    return this.purchaseInvoiceService.getDistributorAnalytics(
      query,
      req.user.branchId,
    );
  }

  @Get('learning/metrics')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.DOCTOR, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:read', 'inventory:po:read'])
  @ApiOperation({ summary: 'Weekly OCR learning outcomes: reviewer touches per 100 lines, raw correction, automation and override rates' })
  learningMetrics(@Query() query: QueryPurchaseLearningMetricsDto, @Request() req: any) {
    return this.purchaseInvoiceService.learningMetrics(req.user.branchId, query);
  }

  @Get('learning/lessons')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.DOCTOR, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:read', 'inventory:po:read'])
  @ApiOperation({ summary: 'List OCR corrections learned from reviewed bills in this branch' })
  learningLessons(@Request() req: any) {
    return this.purchaseInvoiceService.learningLessons(req.user.branchId);
  }

  @Post('learning/lessons/forget')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:review', 'inventory:po:update'])
  @ApiOperation({ summary: 'Forget a learned OCR correction; it is relearned only from new reviewed bills' })
  forgetLearningLesson(@Body() dto: ForgetPurchaseLessonDto, @Request() req: any) {
    return this.purchaseInvoiceService.forgetLearningLesson(req.user.branchId, dto.lessonKey, req.user.id);
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.DOCTOR, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:read', 'inventory:po:read'])
  @ApiOperation({ summary: 'Get a purchase invoice draft by ID' })
  findOne(@Param('id') id: string, @Request() req: any) {
    return this.purchaseInvoiceService.findOne(id, req.user.branchId);
  }

  @Patch(':id/review')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:review', 'inventory:po:update'])
  @ApiOperation({
    summary:
      'Mark a purchase invoice as reviewed once OCR and reconciliation issues are clear',
  })
  review(
    @Param('id') id: string,
    @Body() dto: ReviewPharmacyPurchaseInvoiceDto,
    @Request() req: any,
  ) {
    return this.purchaseInvoiceService.markReviewed(id, dto, req.user.branchId, req.user.id);
  }

  /**
   * @cc [owner:nareshshah139,label:security] purchase-reopen-permissions
   * Reopening review MUST require both draft-edit and review permissions and use the authenticated branch.
   */
  @Post(':id/reopen-review')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:create', 'inventory:po:create'], ['pharmacy:purchase-invoice:review', 'inventory:po:update'])
  @ApiOperation({ summary: 'Reopen an unposted reviewed invoice for correction and fresh review' })
  reopenReview(@Param('id') id: string, @Body() dto: ReopenPharmacyPurchaseInvoiceDto, @Request() req: any) {
    return this.purchaseInvoiceService.reopenReview(id, dto, req.user.branchId, req.user.id);
  }

  @Post(':id/commit-stock')
  @Roles(UserRole.ADMIN, UserRole.PHARMACIST, UserRole.RECEPTION)
  @Permissions(['pharmacy:purchase-invoice:commit-stock', 'inventory:transaction:create'])
  @ApiOperation({
    summary:
      'Commit reviewed purchase invoice lines into pharmacy inventory stock',
  })
  @ApiResponse({
    status: 201,
    description: 'Purchase stock committed or previously committed invoice returned',
  })
  commitStock(@Param('id') id: string, @Request() req: any) {
    return this.purchaseInvoiceService.commitStock(
      id,
      req.user.branchId,
      req.user.id,
    );
  }
}
