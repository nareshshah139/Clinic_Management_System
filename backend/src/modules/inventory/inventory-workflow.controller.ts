import { Roles } from '../../shared/decorators/roles.decorator';
import { CLINIC_STAFF_ROLES } from '../../shared/decorators/clinic-staff-roles';
import { InventoryReplenishmentService } from './inventory-replenishment.service';
import { InventoryLabelService } from './inventory-label.service';
import { Res } from '@nestjs/common';
import { InventoryIntakeService } from './inventory-intake.service';
import { FileInterceptor } from '@nestjs/platform-express';
import { UploadedFile, UseInterceptors } from '@nestjs/common';
import { InventoryWorkflowScheduler } from './inventory-workflow-scheduler.service';
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard';
import { SPREADSHEET_MAX_BYTES } from '../../shared/spreadsheet/read-spreadsheet';
import { InventoryWorkflowService } from './inventory-workflow.service';
import { InventoryWorkspaceService } from './inventory-workspace.service';
import { InventoryReconciliationService } from './reconciliation/inventory-reconciliation.service';
import { InventoryOptimizationService } from './stock-optimization.service';
import {
  SaveWorkflowDocumentDto,
  TransitionWorkflowDto,
} from './inventory-workflow.types';

/**
 * @cc [owner:nareshshah139,label:security] inventory-workspace-access
 * Every /inventory/workspace route MUST admit only clinic staff roles and a signed-in user whose
 * token role and branch match the stored user. OWNER, ADMIN and DOCTOR hold every workspace
 * permission and PHARMACIST holds every inventory and pharmacy permission. Approving documents and
 * correcting posted movements also need OWNER, ADMIN, MANAGER or DOCTOR, and deciding a stock count
 * needs OWNER, ADMIN or DOCTOR. Other clinic staff MUST hold the permission the service names for
 * the action, so reading stock never allows a change and staff with no grants MUST get 403. The
 * controller MUST NOT expose a delete route.
 */
@Controller('inventory/workspace')
@Roles(...CLINIC_STAFF_ROLES)
@UseGuards(JwtAuthGuard)
export class InventoryWorkflowController {
  constructor(
    private readonly replenishment: InventoryReplenishmentService,
    private readonly workflow: InventoryWorkflowService,
    private readonly workspace: InventoryWorkspaceService,
    private readonly scheduler: InventoryWorkflowScheduler,
    private readonly intakeService: InventoryIntakeService,
    private readonly labels: InventoryLabelService,
    private readonly reconciliation: InventoryReconciliationService,
    private readonly optimization: InventoryOptimizationService,
  ) {}
  @Get('replenishment/manual-targets') manualTargets(
    @Request() r: any,
    @Query() q: any,
  ) {
    return this.replenishment.manualTargets(r.user, q);
  }
  @Post('replenishment/manual-targets') saveManualTargets(
    @Request() r: any,
    @Body() b: Record<string, any>,
  ) {
    return this.replenishment.saveManualTargets(r.user, b);
  }
  @Get('replenishment/status') replenishmentStatus(@Request() r: any) {
    return this.replenishment.automationStatus(r.user);
  }
  @Get('replenishment/monitor') monitor(@Request() r: any, @Query() q: any) {
    return this.replenishment.monitor(r.user, q);
  }
  @Get('replenishment/suppliers/:id') suggestions(
    @Request() r: any,
    @Param('id') id: string,
  ) {
    return this.replenishment.supplierSuggestions(r.user, id);
  }
  @Post('replenishment/shortbook/:id/supplier') chooseSupplier(
    @Request() r: any,
    @Param('id') id: string,
    @Body() b: Record<string, any>,
  ) {
    return this.replenishment.saveSupplierChoice(r.user, id, b);
  }
  @Post('replenishment/targets/:id/review') reviewTargets(
    @Request() r: any,
    @Param('id') id: string,
    @Body() b: Record<string, any>,
  ) {
    return this.replenishment.reviewTargets(r.user, id, b);
  }
  @Get('replenishment/orders/:id/receipt') receiptContext(
    @Request() r: any,
    @Param('id') id: string,
  ) {
    return this.replenishment.receiptContext(r.user, id);
  }
  @Post('replenishment/orders/:id/dispatch') dispatchOrder(
    @Request() r: any,
    @Param('id') id: string,
    @Body() b: Record<string, any>,
  ) {
    return this.replenishment.dispatchOrder(r.user, id, b);
  }
  @Post('replenishment/orders/:id/cancel-remaining') cancelRemaining(
    @Request() r: any,
    @Param('id') id: string,
    @Body() b: Record<string, any>,
  ) {
    return this.replenishment.cancelRemaining(r.user, id, b);
  }
  @Post('automation/run') run(@Request() r: any) {
    return this.scheduler.run(r.user);
  }
  @Post('intake/csv')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: SPREADSHEET_MAX_BYTES } }),
  )
  csv(@Request() r: any, @UploadedFile() file: Express.Multer.File) {
    return this.intakeService.csv(r.user, file);
  }
  @Get('gmail/status') gmailStatus(@Request() r: any) {
    return this.intakeService.mailboxStatus(r.user);
  }
  @Post('gmail/connect') gmailConnect(@Request() r: any) {
    return this.intakeService.connect(r.user);
  }
  @Post('gmail/exchange') gmailExchange(
    @Request() r: any,
    @Body() b: Record<string, any>,
  ) {
    return this.intakeService.exchange(r.user, b.code, b.state);
  }
  @Post('gmail/disconnect') gmailDisconnect(@Request() r: any) {
    return this.intakeService.disconnect(r.user);
  }
  @Get('gmail/messages') gmailMessages(@Request() r: any, @Query() q: any) {
    return this.intakeService.messages(r.user, q.search, q.pageToken);
  }
  @Post('gmail/import') gmailImport(
    @Request() r: any,
    @Body() b: Record<string, any>,
  ) {
    return this.intakeService.importAttachment(r.user, b);
  }
  @Get('labels/:id') async label(
    @Request() r: any,
    @Param('id') id: string,
    @Query('document') document: string,
    @Res() response: any,
  ) {
    const pdf = await this.labels.label(r.user, id, document === 'true');
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader(
      'Content-Disposition',
      'inline; filename=inventory-label.pdf',
    );
    response.send(pdf);
  }
  @Get('capabilities') capabilities(@Request() r: any) {
    return this.workflow.capabilities(r.user);
  }
  @Get('overview') async overview(@Request() r: any) {
    const [overview, reconciliation] = await Promise.all([
      this.workspace.overview(r.user),
      this.reconciliation.todayCards(r.user),
    ]);
    return { ...overview, reconciliation };
  }
  @Post('stock/bulk-location') bulkLocations(
    @Request() r: any,
    @Body() b: Record<string, any>,
  ) {
    return this.workspace.bulkLocations(r.user, b);
  }
  @Get('timeline') timeline(@Request() r: any, @Query() q: any) {
    return this.workspace.timeline(r.user, q);
  }
  @Get('stock/gaps') stockGaps(@Request() r: any) {
    return this.optimization.gaps(r.user);
  }
  @Get('optimization/rules') optimizationRules(@Request() r: any) {
    return this.optimization.rules(r.user);
  }
  @Patch('optimization/rules') saveOptimizationRules(
    @Request() r: any,
    @Body() b: Record<string, any>,
  ) {
    return this.optimization.saveRules(r.user, b);
  }
  @Post('optimization/run') runOptimization(@Request() r: any) {
    return this.optimization.run(r.user);
  }
  @Post('optimization/return-drafts') optimizationReturnDraft(
    @Request() r: any,
    @Body() b: Record<string, any>,
  ) {
    return this.optimization.createReturnDraft(r.user, b);
  }
  @Get('stock') stock(@Request() r: any, @Query() q: any) {
    return this.workspace.stock(r.user, q);
  }
  @Get('stock/:id') item(@Request() r: any, @Param('id') id: string) {
    return this.workspace.item(r.user, id);
  }
  @Patch('stock/:id') saveItem(
    @Request() r: any,
    @Param('id') id: string,
    @Body() b: Record<string, any>,
  ) {
    return this.workspace.saveItem(r.user, id, b);
  }
  @Get('suppliers') suppliers(@Request() r: any) {
    return this.workspace.suppliers(r.user);
  }
  @Get('owners') owners(@Request() r: any) {
    return this.workspace.owners(r.user);
  }
  @Get('settings') settings(@Request() r: any) {
    return this.workflow.settings(r.user);
  }
  @Patch('settings') saveSettings(
    @Request() r: any,
    @Body() b: Record<string, any>,
  ) {
    return this.workflow.saveSettings(r.user, b);
  }
  @Get('documents') documents(@Request() r: any, @Query() q: any) {
    return this.workflow.documents(r.user, q);
  }
  @Get('documents/by-request/:requestKey') documentByRequest(
    @Request() r: any,
    @Param('requestKey') requestKey: string,
  ) {
    return this.workflow.documentByRequest(r.user, requestKey);
  }
  @Post('documents/:id/resolve') resolveOutcome(
    @Request() r: any,
    @Param('id') id: string,
    @Body() input: { version: number },
  ) {
    return this.workflow.resolveOutcome(r.user, id, input);
  }
  @Get('documents/:id') document(@Request() r: any, @Param('id') id: string) {
    return this.workflow.document(r.user, id);
  }
  @Post('documents') create(
    @Request() r: any,
    @Body() b: SaveWorkflowDocumentDto,
  ) {
    return this.workflow.saveDocument(r.user, b);
  }
  @Patch('documents/:id') save(
    @Request() r: any,
    @Param('id') id: string,
    @Body() b: SaveWorkflowDocumentDto,
  ) {
    return this.workflow.saveDocument(r.user, b, id);
  }
  @Post('documents/:id/transition') transition(
    @Request() r: any,
    @Param('id') id: string,
    @Body() b: TransitionWorkflowDto,
  ) {
    return this.workflow.transition(r.user, id, b);
  }
  @Post('documents/:id/credit-note') recordCreditNote(
    @Request() r: any,
    @Param('id') id: string,
    @Body() b: Record<string, any>,
  ) {
    return this.workflow.recordCreditNote(r.user, id, b);
  }
  @Get('intake') intakeList(@Request() r: any) {
    return this.workspace.intake(r.user);
  }
  /**
   * @cc [owner:nareshshah139,label:product] intake-review-evidence-json
   * The review evidence route MUST answer JSON `{ record }`, with `record: null` when none was saved,
   * because a bare null reaches the client as an empty body it cannot tell from a failed read.
   */
  @Get('intake/review/:invoiceId') async intakeReview(@Request() r: any, @Param('invoiceId') invoiceId: string) {
    return { record: await this.workspace.reviewEvidence(r.user, invoiceId) };
  }
  @Post('intake') intake(@Request() r: any, @Body() b: Record<string, any>) {
    return this.workspace.intake(r.user, b);
  }
  @Get('credits') credits(@Request() r: any) {
    return this.workspace.credits(r.user);
  }
  @Post('credits/allocate') allocate(
    @Request() r: any,
    @Body() b: Record<string, any>,
  ) {
    return this.workspace.allocateCredit(r.user, b);
  }
  @Get('credits/set-off') setOffOptions(@Request() r: any, @Query() q: any) {
    return this.workspace.setOffOptions(r.user, q);
  }
  @Post('credits/set-off') setOff(
    @Request() r: any,
    @Body() b: Record<string, any>,
  ) {
    return this.workspace.setOff(r.user, b);
  }
  @Post('credits/set-off/:id/reverse') reverseSetOff(
    @Request() r: any,
    @Param('id') id: string,
    @Body() b: Record<string, any>,
  ) {
    return this.workspace.reverseSetOff(r.user, id, b.reason);
  }
  @Post('credits/allocations/:id/reverse') reverseCredit(
    @Request() r: any,
    @Param('id') id: string,
    @Body() b: Record<string, any>,
  ) {
    return this.workspace.reverseAllocation(r.user, id, b.reason);
  }
  @Post('counts') count(@Request() r: any, @Body() b: Record<string, any>) {
    return this.workspace.createCount(r.user, b);
  }
  @Get('reconciliation') reconciliationSummary(@Request() r: any) {
    return this.reconciliation.summary(r.user);
  }
  @Get('reconciliation/batches') countPicker(@Request() r: any, @Query() q: any) {
    return this.workspace.countPicker(r.user, q);
  }
  @Get('reconciliation/counts') reconciliationRegister(@Request() r: any, @Query() q: any) {
    return this.reconciliation.register(r.user, q);
  }
  @Get('reconciliation/counts/:id') reconciliationCount(@Request() r: any, @Param('id') id: string) {
    return this.reconciliation.detail(r.user, id);
  }
  @Patch('reconciliation/counts/:id') saveCountProgress(@Request() r: any, @Param('id') id: string, @Body() b: Record<string, any>) {
    return this.reconciliation.saveProgress(r.user, id, b);
  }
  @Post('reconciliation/counts/:id/sign-off') signOffCount(@Request() r: any, @Param('id') id: string, @Body() b: Record<string, any>) {
    return this.reconciliation.signOff(r.user, id, b);
  }
  @Post('reconciliation/counts/:id/approve') approveCount(@Request() r: any, @Param('id') id: string, @Body() b: Record<string, any>) {
    return this.reconciliation.decide(r.user, id, 'APPROVE', b);
  }
  @Post('reconciliation/counts/:id/reject') rejectCount(@Request() r: any, @Param('id') id: string, @Body() b: Record<string, any>) {
    return this.reconciliation.decide(r.user, id, 'REJECT', b);
  }
  @Post('targets/propose') targets(
    @Request() r: any,
    @Body() b: Record<string, any>,
  ) {
    return this.replenishment.proposeTargets(r.user, b);
  }
  @Post('shortbook/refresh') replenish(
    @Request() r: any,
    @Body() b: Record<string, any>,
  ) {
    return this.replenishment.refreshShortbook(r.user, b);
  }
  @Get('hold-sources') holdSources(@Request() r: any, @Query() q: any) {
    return this.workspace.holdSources(r.user, q);
  }
  @Get('sale-movements') sales(@Request() r: any, @Query() q: any) {
    return this.workspace.salesMovements(r.user, q);
  }
  @Post('movement-corrections') correct(
    @Request() r: any,
    @Body() b: Record<string, any>,
  ) {
    return this.workspace.correctMovement(r.user, b);
  }
}
