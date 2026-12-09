import { CLINIC_STAFF_ROLES } from '../../shared/decorators/clinic-staff-roles';
/* eslint-disable @typescript-eslint/no-unused-vars */
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  UseGuards,
  Request,
  BadRequestException,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { PrescriptionsService } from './prescriptions.service';
import { 
  CreatePrescriptionDto, 
  UpdatePrescriptionDto, 
  RefillPrescriptionDto, 
  ApproveRefillDto,
  PrescriptionTemplateDto,
  CreatePrescriptionPadDto,
  RecordDrugViewDto,
  } from './dto/prescription.dto';
import { 
  QueryPrescriptionsDto, 
  QueryRefillsDto, 
  PrescriptionHistoryDto, 
  DrugSearchDto,
  PrescriptionStatisticsDto,
  ExpiringPrescriptionsDto,
  PrescriptionTemplateQueryDto,
} from './dto/query-prescription.dto';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard';
import { Roles } from '../../shared/decorators/roles.decorator';
import { UserRole } from '@prisma/client';

interface AuthenticatedRequest {
  user: {
    id: string;
    branchId: string;
    role: string;
  };
}

@Controller('prescriptions')
@Roles(...CLINIC_STAFF_ROLES)
@UseGuards(JwtAuthGuard)
export class PrescriptionsController {
  constructor(private readonly prescriptionsService: PrescriptionsService) {}

  private requireIdempotency(req: { headers?: Record<string, unknown> }) {
    const key = String(req?.headers?.['idempotency-key'] || '').trim();
    if (!key) {
      throw new BadRequestException('Missing Idempotency-Key header');
    }
  }

  // Prescription endpoints
  @Post()
  @Roles(UserRole.DOCTOR, UserRole.ADMIN, UserRole.OWNER)
  createPrescription(
    @Body() createPrescriptionDto: CreatePrescriptionDto,
    @Request() req: AuthenticatedRequest,
  ) {
    this.requireIdempotency(req as any);
    return this.prescriptionsService.createPrescription(createPrescriptionDto, req.user.branchId, req.user.id);
  }

  @Post('pad')
  @Roles(UserRole.DOCTOR, UserRole.ADMIN, UserRole.OWNER)
  createPrescriptionPad(
    @Body() createPrescriptionDto: CreatePrescriptionPadDto,
    @Request() req: AuthenticatedRequest,
  ) {
    this.requireIdempotency(req as any);
    return this.prescriptionsService.createPrescriptionPad(createPrescriptionDto, req.user.branchId, req.user.id);
  }

  @Get()
  findAllPrescriptions(
    @Query() query: QueryPrescriptionsDto,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.findAllPrescriptions(query, req.user.branchId);
  }

  // Specific routes must come before generic :id route
  @Get('history')
  getPrescriptionHistory(
    @Query() query: PrescriptionHistoryDto,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.getPrescriptionHistory(query, req.user.branchId);
  }

  @Get('expiring')
  getExpiringPrescriptions(
    @Query() query: ExpiringPrescriptionsDto,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.getExpiringPrescriptions(query, req.user.branchId);
  }

  @Get('statistics')
  getPrescriptionStatistics(
    @Query() query: PrescriptionStatisticsDto,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.getPrescriptionStatistics(query, req.user.branchId);
  }

  // Refill endpoints
  @Post('refills')
  requestRefill(
    @Body() refillDto: RefillPrescriptionDto,
    @Request() req: AuthenticatedRequest,
  ) {
    this.requireIdempotency(req as any);
    return this.prescriptionsService.requestRefill(refillDto, req.user.branchId);
  }

  /**
   * @cc [owner:nareshshah139,label:security] authoritative-refill-path
   * Approval MUST target the refill ID in the route, regardless of a body ID.
   */
  /**
   * @cc [owner:nareshshah139,label:security] clinician-refill-approval
   * Only DOCTOR, ADMIN and OWNER may approve refills. Other authenticated roles
   * MUST receive 403 before any refill mutation.
   */
  @Post('refills/:id/approve')
  @Roles(UserRole.DOCTOR, UserRole.ADMIN, UserRole.OWNER)
  approveRefill(
    @Param('id') id: string,
    @Body() approveDto: ApproveRefillDto,
    @Request() req: AuthenticatedRequest,
  ) {
    this.requireIdempotency(req as any);
    return this.prescriptionsService.approveRefill({ ...approveDto, refillId: id }, req.user.branchId, req.user.id);
  }

  /**
   * @cc [owner:nareshshah139,label:security] clinician-refill-rejection
   * Only DOCTOR, ADMIN and OWNER may reject refills. Other authenticated roles
   * MUST receive 403 before any refill mutation.
   */
  @Post('refills/:id/reject')
  @Roles(UserRole.DOCTOR, UserRole.ADMIN, UserRole.OWNER)
  rejectRefill(
    @Param('id') id: string,
    @Body() body: { reason: string },
    @Request() req: AuthenticatedRequest,
  ) {
    this.requireIdempotency(req as any);
    return this.prescriptionsService.rejectRefill(id, req.user.branchId, body.reason, req.user.id);
  }

  @Get('refills')
  findAllRefills(
    @Query() query: QueryRefillsDto,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.findAllRefills(query, req.user.branchId);
  }

  // Drug search endpoint
  @Get('drugs/search')
  searchDrugs(@Query() query: DrugSearchDto) {
    return this.prescriptionsService.searchDrugs(query);
  }

  // Drug import (admin-only ideally; guarded by JWT here)
  @Post('drugs/import')
  importDrugs(
    @Body() body: { drugs: Array<Record<string, any>> },
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.importDrugs(body?.drugs || [], req.user.branchId);
  }

  @Post('drugs/recent-views')
  async recordDrugView(@Body() body: RecordDrugViewDto, @Request() req: AuthenticatedRequest) {
    await this.prescriptionsService.recordDrugView(body.id, req.user.branchId, req.user.id);
    return { recorded: true };
  }

  // Drug autocomplete optimized for UI
  @Get('drugs/autocomplete')
  autocompleteDrugs(
    @Query('q') q: string,
    @Request() req: AuthenticatedRequest,
    @Query('limit') limit?: number,
  ) {
    return this.prescriptionsService.autocompleteDrugs(q || '', Number(limit) || 15, req.user.branchId, req.user.id);
  }

  @Get('drugs/:drugId/regimen-defaults')
  medicineRegimenDefaults(
    @Param('drugId') drugId: string,
    @Request() req: AuthenticatedRequest,
    @Query('visitId') visitId?: string,
  ) {
    return this.prescriptionsService.getMedicineRegimenDefaults(drugId, req.user.branchId, req.user.id, visitId);
  }

  // Clinical field autocomplete (DB-backed)
  @Get('fields/autocomplete')
  autocompleteField(
    @Query('field') field: string,
    @Query('patientId') patientId: string,
    @Request() req: AuthenticatedRequest,
    @Query('visitId') visitId?: string,
    @Query('q') q?: string,
    @Query('limit') limit?: number,
  ) {
    return this.prescriptionsService.autocompleteClinicalField(
      field,
      patientId,
      q || '',
      Number(limit) || 10,
      req.user.branchId,
      visitId,
    );
  }

  // Template endpoints
  @Post('templates')
  @Roles(UserRole.DOCTOR, UserRole.ADMIN, UserRole.OWNER)
  createPrescriptionTemplate(
    @Body() templateDto: PrescriptionTemplateDto,
    @Request() req: AuthenticatedRequest,
  ) {
    try {
      // Optional: enforce idempotency for create template operations
      const idem = String((req as any)?.headers?.['idempotency-key'] || '').trim();
      if (!idem) {
        // Keep it soft for now to avoid breaking clients; consider hard-enforcing later
      }
      const userId = (req as any)?.user?.id || (req as any)?.user?.userId;
      const branchId = (req as any)?.user?.branchId;
      if (!userId || !branchId) {
        throw new BadRequestException('Authentication context missing. Please sign in again.');
      }
      // Normalize empty description to undefined to avoid storing empty strings
      if (templateDto && typeof (templateDto as any).description === 'string' && (templateDto as any).description.trim() === '') {
        (templateDto as any).description = undefined as any;
      }
      return this.prescriptionsService.createPrescriptionTemplate(templateDto, branchId, userId);
    } catch (err) {
      // Surface useful message while preserving original error for logs
      // eslint-disable-next-line no-console
      console.error('❌ Failed to create prescription template:', err);
      throw err;
    }
  }

  @Get('templates')
  findAllPrescriptionTemplates(
    @Query() query: PrescriptionTemplateQueryDto,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.findAllPrescriptionTemplates(query, req.user.branchId);
  }

  @Delete('templates/:templateId')
  @Roles(UserRole.DOCTOR, UserRole.ADMIN, UserRole.OWNER)
  deletePrescriptionTemplate(
    @Param('templateId') templateId: string,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.deletePrescriptionTemplate(templateId, req.user.branchId);
  }

  // Template versioning & approvals
  @Get('templates/:templateId/versions')
  listTemplateVersions(
    @Param('templateId') templateId: string,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.listTemplateVersions(templateId, req.user.branchId);
  }

  @Post('templates/:templateId/versions')
  createTemplateVersion(
    @Param('templateId') templateId: string,
    @Body() body: { language?: string; content: any; changeNotes?: string },
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.createTemplateVersion(templateId, body, req.user.branchId, req.user.id);
  }

  @Post('templates/:templateId/versions/:versionId/submit')
  submitTemplateVersion(
    @Param('templateId') templateId: string,
    @Param('versionId') versionId: string,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.submitTemplateVersion(templateId, versionId, req.user.branchId, req.user.id);
  }

  @Post('templates/:templateId/versions/:versionId/approve')
  approveTemplateVersion(
    @Param('templateId') templateId: string,
    @Param('versionId') versionId: string,
    @Body() body: { note?: string },
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.approveTemplateVersion(templateId, versionId, req.user.branchId, req.user.id, body?.note);
  }

  @Post('templates/:templateId/versions/:versionId/reject')
  rejectTemplateVersion(
    @Param('templateId') templateId: string,
    @Param('versionId') versionId: string,
    @Body() body: { note?: string },
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.rejectTemplateVersion(templateId, versionId, req.user.branchId, req.user.id, body?.note);
  }

  // Asset library
  @Get('assets')
  listAssets(
    @Query('type') type: string,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.listClinicAssets(req.user.branchId, type);
  }

  @Post('assets')
  upsertAsset(
    @Body() body: { id?: string; type: 'LOGO'|'STAMP'|'SIGNATURE'; name: string; url: string; opacity?: number; scale?: number; rotationDeg?: number; crop?: any; placement?: any; isActive?: boolean },
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.upsertClinicAsset(req.user.branchId, req.user.id, body);
  }

  @Delete('assets/:id')
  deleteAsset(
    @Param('id') id: string,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.deleteClinicAsset(req.user.branchId, id);
  }

  // Printer profiles
  @Get('printer-profiles')
  listPrinterProfiles(
    @Request() req: AuthenticatedRequest,
    @Query('doctorId') doctorId?: string,
  ) {
    return this.prescriptionsService.listPrinterProfiles(req.user.branchId, req.user.id, doctorId?.trim() || undefined);
  }

  @Post('printer-profiles')
  upsertPrinterProfile(
    @Body() body: { id?: string; name: string; paperPreset?: string; topMarginPx?: number; leftMarginPx?: number; rightMarginPx?: number; bottomMarginPx?: number; contentOffsetXPx?: number; contentOffsetYPx?: number; grayscale?: boolean; bleedSafeMm?: number; metadata?: any; isDefault?: boolean },
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.upsertPrinterProfile(req.user.branchId, req.user.id, body);
  }

  @Post('printer-profiles/:id/default')
  setDefaultPrinterProfile(
    @Param('id') id: string,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.setDefaultPrinterProfile(req.user.branchId, req.user.id, id);
  }

  @Delete('printer-profiles/:id')
  deletePrinterProfile(
    @Param('id') id: string,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.deletePrinterProfile(req.user.branchId, req.user.id, id);
  }

  // Server-side PDF rendering and sharing
  @Post(':id/pdf')
  generatePdf(
    @Param('id') id: string,
    @Request() req: AuthenticatedRequest,
    @Body() body: { profileId?: string; includeAssets?: boolean; grayscale?: boolean; showSignature?: boolean },
  ) {
    return this.prescriptionsService.generatePrescriptionPdf(id, req.user.branchId, body);
  }

  @Post(':id/share')
  sharePrescription(
    @Param('id') id: string,
    @Request() req: AuthenticatedRequest,
    @Body() body: { channel: 'EMAIL'|'WHATSAPP'; to: string; message?: string; includePdf?: boolean; showSignature?: boolean },
  ) {
    return this.prescriptionsService.sharePrescription(id, req.user.branchId, req.user.id, body);
  }

  @Post(':id/share-preview')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 15 * 1024 * 1024, files: 1 } }))
  sharePrescriptionPreview(
    @Param('id') id: string,
    @Request() req: AuthenticatedRequest,
    @Body() body: { channel: 'EMAIL'|'WHATSAPP'; to: string; message?: string },
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.prescriptionsService.sharePrescriptionPreview(id, req.user.branchId, body, file);
  }

  // Print/Share tracking event
  @Post(':id/print-events')
  recordPrintEvent(
    @Param('id') id: string,
    @Request() req: AuthenticatedRequest,
    @Body() body: { eventType: string; channel?: string; count?: number; metadata?: any },
  ) {
    return this.prescriptionsService.recordPrintEvent(id, req.user.branchId, body);
  }

  @Get(':id/print-events')
  getPrintEvents(
    @Param('id') id: string,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.getPrintEvents(id, req.user.branchId);
  }

  // Translation memory
  @Get('translations')
  listTranslations(
    @Request() req: AuthenticatedRequest,
    @Query('fieldKey') fieldKey?: string,
    @Query('q') q?: string,
    @Query('targetLanguage') targetLanguage?: string,
  ) {
    return this.prescriptionsService.listTranslationMemory(req.user.branchId, { fieldKey, q, targetLanguage });
  }

  @Post('translations')
  upsertTranslation(
    @Request() req: AuthenticatedRequest,
    @Body() body: { fieldKey: string; sourceText: string; targetLanguage: string; targetText: string; confidence?: number },
  ) {
    return this.prescriptionsService.upsertTranslationMemory(req.user.branchId, body);
  }

  // Drug interactions preview (no persistence)
  @Post('interactions/preview')
  previewInteractions(
    @Body() body: { items: any[] },
  ) {
    return this.prescriptionsService.previewDrugInteractions(Array.isArray(body?.items) ? body.items : []);
  }

  // Template usage analytics
  @Post('templates/:templateId/usage')
  recordTemplateUsage(
    @Param('templateId') templateId: string,
    @Body() body: { prescriptionId?: string; variant?: string; alignmentDx?: any },
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.recordTemplateUsage(templateId, req.user.branchId, req.user.id, body);
  }

  // A/B experiments
  @Get('experiments')
  listExperiments(@Request() req: AuthenticatedRequest) {
    return this.prescriptionsService.listLayoutExperiments(req.user.branchId);
  }

  @Post('experiments/:experimentKey/assign')
  assignExperimentVariant(
    @Param('experimentKey') experimentKey: string,
    @Body() body: { patientId?: string },
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.assignLayoutVariant(req.user.branchId, experimentKey, req.user.id, body?.patientId);
  }

  // Patient-specific endpoints
  @Get('patient/:patientId')
  getPatientPrescriptions(
    @Param('patientId') patientId: string,
    @Request() req: AuthenticatedRequest,
    @Query('limit') limit?: number,
  ) {
    return this.prescriptionsService.findAllPrescriptions(
      { patientId, limit: limit || 20 },
      req.user.branchId,
    );
  }

  @Get('patient/:patientId/history')
  getPatientPrescriptionHistory(
    @Param('patientId') patientId: string,
    @Request() req: AuthenticatedRequest,
    @Query('limit') limit?: number,
  ) {
    return this.prescriptionsService.getPrescriptionHistory(
      { patientId, limit: limit || 50 },
      req.user.branchId,
    );
  }

  // Doctor-specific endpoints
  @Get('doctor/:doctorId')
  getDoctorPrescriptions(
    @Param('doctorId') doctorId: string,
    @Request() req: AuthenticatedRequest,
    @Query('limit') limit?: number,
  ) {
    return this.prescriptionsService.findAllPrescriptions(
      { doctorId, limit: limit || 20 },
      req.user.branchId,
    );
  }

  @Get('doctor/:doctorId/statistics')
  getDoctorPrescriptionStatistics(
    @Param('doctorId') doctorId: string,
    @Query() query: PrescriptionStatisticsDto,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.prescriptionsService.getPrescriptionStatistics(
      { ...query, doctorId },
      req.user.branchId,
    );
  }

  // Generic routes must come last
  @Get(':id')
  findPrescriptionById(@Param('id') id: string, @Request() req: AuthenticatedRequest) {
    return this.prescriptionsService.findPrescriptionById(id, req.user.branchId);
  }

  @Patch(':id')
  @Roles(UserRole.DOCTOR, UserRole.ADMIN, UserRole.OWNER)
  updatePrescription(
    @Param('id') id: string,
    @Body() updatePrescriptionDto: UpdatePrescriptionDto,
    @Request() req: AuthenticatedRequest,
  ) {
    this.requireIdempotency(req as any);
    return this.prescriptionsService.updatePrescription(id, updatePrescriptionDto, req.user.branchId, req.user.id);
  }

  @Delete(':id')
  @Roles(UserRole.DOCTOR, UserRole.ADMIN, UserRole.OWNER)
  cancelPrescription(
    @Param('id') id: string,
    @Request() req: AuthenticatedRequest,
    @Query('reason') reason?: string,
  ) {
    this.requireIdempotency(req as any);
    return this.prescriptionsService.cancelPrescription(id, req.user.branchId, reason, req.user.id);
  }
}
