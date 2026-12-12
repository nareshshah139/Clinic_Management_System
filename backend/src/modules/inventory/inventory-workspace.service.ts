import { PharmacyPurchaseInvoiceStatus } from '@prisma/client';
import { readStockIds, readStockPage } from './inventory-stock-query';
import { saveInventoryItemMetadata } from './inventory-item-metadata';
import { reconcileInventoryLedger } from './inventory-ledger';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PharmacyPurchaseLedgerService } from '../pharmacy/pharmacy-purchase-ledger.service';
import { PharmacyPurchaseRegisterService } from '../pharmacy/pharmacy-purchase-register.service';
import { PharmacyPurchaseReturnsRegisterService } from '../pharmacy/pharmacy-purchase-returns-register.service';
import { PrismaService } from '../../shared/database/prisma.service';
import { InventoryWorkflowService } from './inventory-workflow.service';
import { INVENTORY_APPROVERS, WorkflowActor } from './inventory-workflow.types';
import { batchDeleteBlock, jsonObject, money, movementDelta, writeStockMovement } from './inventory-stock';
import { inventoryNamePresentation, inventoryProductName } from './inventory-names';
import { displayDay } from './supplier-return';
import { clinicDay, peopleById } from '../pharmacy/register-utils';
import { nameVerifiers, stampVerifiers, verifierIds } from './review-verifiers';
import { PharmacySupplierCreditService } from '../pharmacy/pharmacy-supplier-credit.service';
import { EVERY_ALLOCATION, creditBalance } from '../pharmacy/supplier-credit-balance';
import { classifyMovement, loadSourceContext, parseTimelineQuery, readInventoryTimeline, SourceContext } from './inventory-timeline';
import { LEDGER_KIND, runItemLedger } from './inventory-item-ledger';

const finiteOrNull = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

function latestPurchaseLine(purchases: { status: PharmacyPurchaseInvoiceStatus; invoiceDate: Date; items: { inventoryItemId: string | null; discountPercent: number; createdAt: Date }[] }[], batchId: string) {
  return purchases
    .filter(p => p.status !== PharmacyPurchaseInvoiceStatus.CANCELLED)
    .flatMap(p => p.items.filter(line => line.inventoryItemId === batchId).map(line => ({ line, invoiceDate: p.invoiceDate })))
    .sort((a, b) => b.invoiceDate.getTime() - a.invoiceDate.getTime() || b.line.createdAt.getTime() - a.line.createdAt.getTime())[0]?.line;
}

type LedgerMovement = {
  id: string; itemId: string; createdAt: Date; type: string; reference: string | null; reason: string | null; notes: string | null;
  quantity: number; quantityDelta: number | null; supplier: string | null; customer: string | null; batchNumber: string | null;
  user?: { id: string; firstName: string; lastName: string } | null;
};

function itemLedgerRows(
  batches: { id: string; batchNumber: string | null; currentStock: number }[],
  movements: LedgerMovement[],
  sources: SourceContext,
  owners: Map<string, any>,
  correctionAllowed: (m: LedgerMovement) => boolean,
) {
  const run = runItemLedger(batches, movements.map(m => {
    const info = jsonObject(m.notes);
    return { id: m.id, batchId: m.itemId, at: m.createdAt, delta: movementDelta(m), recordedBefore: finiteOrNull(info.beforeStock), recordedAfter: finiteOrNull(info.afterStock) };
  }));
  const byId = new Map(movements.map(m => [m.id, m]));
  const batchNumbers = new Map(batches.map(b => [b.id, b.batchNumber]));
  const rows = run.rows.map(row => {
    const m = byId.get(row.id)!;
    const source = classifyMovement(m, sources);
    return {
      ...row, at: m.createdAt, batchNumber: batchNumbers.get(m.itemId) ?? m.batchNumber ?? null,
      kind: LEDGER_KIND[source.channel], channel: source.channel, channelLabel: source.label,
      reference: m.reference, document: source.document, counterparty: source.counterparty,
      actor: m.user ? { id: m.user.id, name: `${m.user.firstName} ${m.user.lastName}`.trim() } : null,
      reason: m.reason, owner: owners.get(m.id) || null, correctionAllowed: correctionAllowed(m),
    };
  });
  return { rows, closing: run.closing, currentStock: run.currentStock, matches: run.matches, batches: run.batches };
}

@Injectable()
export class InventoryWorkspaceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workflow: InventoryWorkflowService,
    private readonly supplierCredits: PharmacySupplierCreditService,
  ) {}
  async require(actor: WorkflowActor, permission: string) {
    const p = await this.workflow.permissions(actor);
    if (!p.has(permission)) throw new ForbiddenException(`This action requires ${permission}`);
  }
  private present(item: any) {
    const metadata = jsonObject(item.metadata), priceBasis = metadata.purchaseInvoice?.priceBasis || metadata.priceBasis;
    const productName = inventoryProductName(item, metadata);
    const packLabel = metadata.nameNormalization?.sourcePackLabel || metadata.sourcePackLabel || metadata.packLabel || (item.packSize && item.packUnit ? `${item.packSize} ${item.packUnit}` : null);
    const baseFactor = ['STRIPS','PACKS','BOXES'].includes(item.unit) ? item.packSize || null : 1;
    const available = item.currentStock - item.heldStock;
    const packUnits = ['STRIPS','PACKS','BOXES'].includes(item.unit);
    const unitsPerPack = Number(metadata.baseUnitsPerPack || (['TABLETS','CAPSULES'].includes(item.unit) || item.unit==='PIECES' && /strip|pack|box|tablet|capsule|piece/i.test(item.packUnit||'') ? item.packSize : 0));
    const packQuantity = packUnits ? item.currentStock : Number.isSafeInteger(unitsPerPack) && unitsPerPack > 0 ? item.currentStock / unitsPerPack : null;
    const packEquivalentUnit = packUnits ? item.unit : packQuantity != null ? metadata.packLabel || (/strip/i.test(item.packUnit||'')?'STRIPS':`packs of ${unitsPerPack} ${item.unit}`) : null;
    const mappingStatus = metadata.mappingStatus === 'PENDING' || metadata.mappingPending ? 'PENDING' : (item._count?.drugs || item.drugs?.length) ? 'MAPPED' : 'UNMAPPED';
    const naming = inventoryNamePresentation(item, metadata, productName);
    return { ...item, metadata, productName, ...naming, packLabel, available, mappingStatus, packQuantity, packEquivalentUnit, unitsPerPack:packUnits?baseFactor:unitsPerPack||null, baseFactor, baseQuantity: baseFactor ? item.currentStock * baseFactor : null,
      margin: item.mrp > 0 ? money((item.mrp - item.costPrice) / item.mrp * 100) : null,
      priceBasis: priceBasis || 'Historical purchase cost per stock unit; landing-cost allocation unknown',
      issues: [!item.category && 'Category missing', !item.hsnCode && 'HSN missing', item.gstRate == null && 'GST missing', !item.storageLocation && 'Location missing',
        item.minStockLevel == null && 'Minimum missing', item.maxStockLevel == null && 'Maximum missing',
        !item.packSize && 'Pack size missing', !item.batchNumber && 'Batch missing', !item.expiryDate && 'Expiry missing',
        !item.costPrice && 'Purchase price missing', !item.mrp && 'MRP missing', naming.strengthMissing && 'Strength missing'].filter(Boolean),
    };
  }
  /**
   * @cc [owner:nareshshah139,label:product] workspace-filter-complete-population
   * Stock filters and counts MUST use every batch in the authenticated branch before pagination;
   * an absent value MUST remain distinguishable from zero, and holds MUST reduce available stock.
   */
/**
 * @cc [owner:nareshshah139,label:product;target] inventory-quality-complete-scope
 * Location and data-quality queues MUST include every eligible inventory category and page in
 * their stated scope; separately scoped mapping counters MUST NOT be added together as one
 * backlog.
 * Acceptance: INV-05. Validation and open gaps:
 * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
 */
/**
   * @cc [owner:nareshshah139,label:product;target] inventory-valuation-basis
   * Stock valuation MUST state its price and quantity basis and separate current from expired
   * stock; quantities in packs MUST NOT be multiplied by prices per base unit without conversion.
   * Acceptance: INV-07. Validation and open gaps:
   * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
   */
/**
   * @cc [owner:nareshshah139,label:product;target] inventory-expiry-complete-windows
   * Expiry queues MUST support expired and the next 1, 2, 3 and 6 months across all eligible
   * batches; any result cap MUST be visible and navigable rather than presented as a complete
   * total.
   * Acceptance: INV-30. Validation and open gaps:
   * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
   */
  /**
   * @cc [owner:nareshshah139,label:product] inventory-batch-view-scope
   * ON_HAND MUST include every positive physical balance, including held or expired stock;
   * EMPTY MUST include only zero physical balances. An omitted view MUST retain all batches
   * for existing API consumers. View filters MUST apply before pagination and valuation.
   */
  /**
   * @cc [owner:nareshshah139,label:product] inventory-search-not-identity
   * Stock lookup MUST search retained aliases, source and linked names with shared product ranking,
   * keeping every query word and labelled typo suggestions. Lookup MUST NOT merge records or infer
   * product identity. An inventory: code MUST resolve only the exact branch item ID. Explicit filters
   * and sorting MUST remain authoritative; default text-search ordering MUST be relevance first.
   */
  async stock(actor: WorkflowActor, q: Record<string, any> = {}) {
    await this.require(actor, 'inventory:item:read');
    return this.prisma.$transaction(
      tx => readStockPage(tx, actor.branchId, q, item => this.present(item)),
      { isolationLevel: 'RepeatableRead', timeout: 30000 },
    );
  }

async stockIds(actor: WorkflowActor, q: Record<string, any> = {}) {
    await this.require(actor, 'inventory:item:read');
    return this.prisma.$transaction(
      tx => readStockIds(tx, actor.branchId, q, item => this.present(item)),
      { isolationLevel: 'RepeatableRead', timeout: 30000 },
    );
  }

async timeline(actor: WorkflowActor, q: Record<string, any> = {}) {
    await this.require(actor, 'inventory:transaction:read');
    return readInventoryTimeline(this.prisma, actor.branchId, parseTimelineQuery(q));
  }

/**
   * @cc [owner:nareshshah139,label:product;target] inventory-ledger-closing-balance
   * The item/batch ledger MUST expose each movement’s signed stock effect and running close so that
   * opening plus receipts minus outflows plus signed adjustments equals the stored balance.
   * Acceptance: INV-27. Validation and open gaps:
   * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
   */
  /**
   * @cc [owner:nareshshah139,label:product] inventory-sibling-batch-identity
   * Sibling batches MUST share one unambiguous linked product, branch, stock unit and exact pack.
   * Legacy inventory category differences MUST NOT hide a sibling with that verified identity.
   * Unmapped or multiply mapped records MUST remain isolated; similar names are not identity.
   */
  async item(actor: WorkflowActor,id:string) {
    await this.require(actor,'inventory:item:read');
    const item=await this.prisma.inventoryItem.findFirst({where:{id,branchId:actor.branchId},include:{drugs:{select:{id:true,name:true}}}}); if(!item)throw new NotFoundException('Batch not found');
    const batches=await this.prisma.inventoryItem.findMany({where:{branchId:actor.branchId,...(item.drugs.length===1?{drugs:{some:{id:item.drugs[0].id},every:{id:item.drugs[0].id}},unit:item.unit,packSize:item.packSize,packUnit:item.packUnit}:{id:item.id})},include:{drugs:{select:{id:true,name:true}},_count:{select:{drugs:true}}},orderBy:[{expiryDate:'asc'},{id:'asc'}]});
    const batchIds=batches.map(b=>b.id);
    const [movements,effects,purchases]=await Promise.all([
      this.prisma.stockTransaction.findMany({where:{branchId:actor.branchId,itemId:{in:batchIds}},include:{user:{select:{id:true,firstName:true,lastName:true}}},orderBy:[{createdAt:'asc'},{id:'asc'}]}),
      this.prisma.inventoryWorkflowEffect.findMany({where:{branchId:actor.branchId,inventoryId:{in:batchIds}},include:{document:true},orderBy:{createdAt:'desc'}}),
      this.prisma.pharmacyPurchaseInvoice.findMany({where:{branchId:actor.branchId,items:{some:{inventoryItemId:{in:batchIds}}}},include:{documents:{select:{id:true,fileName:true}},items:true},orderBy:{invoiceDate:'desc'}})
    ]);
    const [owners,sources]=await Promise.all([this.movementOwners(actor.branchId,movements),loadSourceContext(this.prisma,actor.branchId,movements)]);
    const legacyPurchaseIds=[...new Set([...owners.values()].filter(o=>o.type==='purchase'&&!purchases.some(p=>p.id===o.id)).map(o=>o.id))];
    if(legacyPurchaseIds.length)purchases.push(...await this.prisma.pharmacyPurchaseInvoice.findMany({where:{branchId:actor.branchId,id:{in:legacyPurchaseIds}},include:{documents:{select:{id:true,fileName:true}},items:true},orderBy:{invoiceDate:'desc'}}));
    const caps=await this.workflow.capabilities(actor);
    const holds=['HOLD','SALES_RETURN'].some(k=>caps.kinds[k]?.read)?await this.holdSources(actor,{itemIds:batchIds,history:'true',internalAll:true}):{rows:[],restricted:true};
    const ledger = reconcileInventoryLedger(item, movements.filter(m=>m.itemId===id));
    const correctionAllowed=(m:{id:string;reference:string|null})=>!owners.has(m.id)&&!/^INV-|^PI-|^PINV-|^PURCHASE-|^WF-/.test(m.reference||'');
    return {holds:holds.rows,holdsPagination:{total:(holds as any).total||0,page:(holds as any).page||1,totalPages:(holds as any).totalPages||0},holdsRestricted:'restricted' in holds&&holds.restricted,identityBasis:item.drugs.length===1?'One linked product identity, stock unit and exact pack':item.drugs.length?'Ambiguous linked products; selected batch only until mapping is reviewed':'Unmapped batch only; link a verified product to group sibling batches',item:this.present(item),
      batches:batches.map(b=>{
        const deleteBlockedReason=batchDeleteBlock(b,{effects:effects.filter(e=>e.inventoryId===b.id).length,transactions:movements.filter(m=>m.itemId===b.id).length});
        return {...this.present(b),purchaseDiscountPercent:latestPurchaseLine(purchases,b.id)?.discountPercent??null,deletable:deleteBlockedReason===null,deleteBlockedReason};
      }),
      product:{batchIds,physical:batches.reduce((n,b)=>n+b.currentStock,0),held:batches.reduce((n,b)=>n+b.heldStock,0),available:batches.reduce((n,b)=>n+b.currentStock-b.heldStock,0)},
      openingBalance:null,
      ledger: { ...ledger, movements: undefined },
      itemLedger:itemLedgerRows(batches,movements,sources,owners,correctionAllowed),
      history:effects.map(e=>({...e,document:{...e.document,totalAmount:Number(e.document.totalAmount)}})),purchases};
  }
  /**
   * @cc [owner:nareshshah139,label:product] batch-label-correction
   * Changing a batch number or expiry MUST require a reason, the current revision and item-update
   * permission. Expiry MUST be a real YYYY-MM-DD date and remain valid through that UTC day.
   * Corrections MUST be audited atomically without changing quantities or original invoice rows.
   */
  /**
   * @cc [owner:nareshshah139,label:product] workspace-item-metadata-audit
   * Metadata edits MUST compare the saved revision, reject conflicting SKU/barcode assignments,
   * and commit an actor/reason/before-after audit atomically. Quantity, pack and historic cost
   * cannot change here. Changed manual targets require an explicit reason.
   */
/**
   * @cc [owner:nareshshah139,label:product;target] inventory-master-not-balance
   * Editing item identity, classification, tax, pack or location MUST NOT implicitly change posted
   * batch quantities or rewrite historical purchase prices.
   * Acceptance: INV-04. Validation and open gaps:
   * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
   */
  async saveItem(actor:WorkflowActor,id:string,input:Record<string,any>) {
    await this.require(actor,'inventory:item:update');
    return this.workflow.transaction(tx => saveInventoryItemMetadata(tx, actor, id, input));
  }
  /**
   * @cc [owner:nareshshah139,label:product] bulk-location-atomic-audit
   * Bulk location changes MUST compare every selected branch batch revision and commit all
   * changes and their reason/actor audit entries together; quantities and costs remain unchanged.
   */
  async bulkLocations(actor:WorkflowActor,input:Record<string,any>) {
    await this.require(actor,'inventory:item:update');
    const location=String(input.location||'').trim(),reason=String(input.reason||'').trim();
    if(!location||!reason||!Array.isArray(input.items)||!input.items.length||input.items.length>1000)throw new BadRequestException('Choose up to 1,000 batches, a location and a reason');
    if(new Set(input.items.map((i:any)=>i.id)).size!==input.items.length)throw new BadRequestException('Choose each batch once');
    return this.workflow.transaction(async tx=>{
      const rows=await tx.inventoryItem.findMany({where:{branchId:actor.branchId,id:{in:input.items.map((i:any)=>i.id)}}});
      if(rows.length!==input.items.length)throw new BadRequestException('A selected batch is not in this branch');
      for(const row of rows){const selected=input.items.find((i:any)=>i.id===row.id);if(selected.updatedAt!==row.updatedAt.toISOString())throw new ConflictException('A selected batch changed. Refresh the selection');}
      for(const row of rows){await tx.inventoryItem.update({where:{id:row.id,branchId:actor.branchId,updatedAt:row.updatedAt},data:{storageLocation:location}});await tx.auditLog.create({data:{userId:actor.id,action:'INVENTORY_BULK_LOCATION',entity:'InventoryItem',entityId:row.id,oldValues:JSON.stringify({branchId:actor.branchId,storageLocation:row.storageLocation}),newValues:JSON.stringify({branchId:actor.branchId,storageLocation:location,reason})}});}
      return {updated:rows.length,location};
    });
  }
  /**
   * @cc [owner:nareshshah139,label:product] inventory-today-pending-edits
   * Today MUST count all pending price/stock requests in the authenticated branch for users
   * allowed to read the approval queue, without pagination or catalog-size limits.
   */
  async overview(actor:WorkflowActor) {
    const caps=await this.workflow.capabilities(actor),p=await this.workflow.permissions(actor),has=(x:string)=>p.has(x);
    const stock=has('inventory:item:read')?await this.stock(actor):null;
    const docs=(await this.workflow.documents(actor,{limit:100}));
    const active=await this.prisma.inventoryWorkflowDocument.groupBy({by:['kind','status'],where:{branchId:actor.branchId,kind:{in:Object.keys(caps.kinds).filter(k=>caps.kinds[k].read)}},_count:true});
    const purchases=has('inventory:po:read')?await this.prisma.pharmacyPurchaseInvoice.groupBy({by:['status'],where:{branchId:actor.branchId},_count:true}):[];
    const unlinked=has('inventory:po:read')?await this.prisma.pharmacyPurchaseInvoiceDocument.count({where:{branchId:actor.branchId,purchaseInvoiceId:null}}):0;
    const low=stock?await this.stock(actor,{stock:'LOW'}):null,expiring=stock?await this.stock(actor,{expiryMonths:'3'}):null;
    const ledger=new PharmacyPurchaseLedgerService(this.prisma),supplierAlerts=has('pharmacy:purchase-ledger:read')?await ledger.getAlerts(actor.branchId):null;
    const supplierOverdue=supplierAlerts?{count:supplierAlerts.overdue.length,amount:money(supplierAlerts.overdue.reduce((n:number,r:any)=>n+r.outstanding,0)),asOf:supplierAlerts.asOfDate}:null;
    const pendingPurchase=has('inventory:po:read')?await new PharmacyPurchaseRegisterService(this.prisma,ledger).toReviewCount(actor):0;
    const creditNotesAwaited=has('inventory:po:read')?await new PharmacyPurchaseReturnsRegisterService(this.prisma).awaitedCount(actor):null;
    const pendingEdits = ['OWNER','ADMIN','DOCTOR','PHARMACIST'].includes(actor.role) && has('pharmacy:drug:inventory-change:read')
      ? await this.prisma.drugInventoryChangeRequest.count({where:{branchId:actor.branchId,status:'PENDING'}}) : null;
    return {pendingEdits,pendingPurchase,creditNotesAwaited,supplierOverdue,branchId:actor.branchId,asOf:new Date().toISOString(),lowStock:low?.total,expiring:expiring?.total,capabilities:caps,stock:stock?{total:stock.total,quality:stock.quality,valuation:stock.valuation}:null,queues:active,purchases,unlinked,recent:docs.rows.slice(0,8)};
  }
  async suppliers(actor:WorkflowActor){await this.require(actor,'inventory:item:read');return this.prisma.supplier.findMany({where:{branchId:actor.branchId},orderBy:{name:'asc'}});}
  async owners(actor:WorkflowActor){await this.workflow.permissions(actor);return this.prisma.user.findMany({where:{branchId:actor.branchId,isActive:true},select:{id:true,firstName:true,lastName:true,role:true},orderBy:{firstName:'asc'}});}

  /**
   * @cc [owner:nareshshah139,label:product] partial-intake-recovery
   * Incomplete invoice fields MUST be savable independently of posting validation. Source links
   * MUST refer to this branch's retained files; saving intake MUST NOT affect stock or payables.
   * A draft under a `review:` key MUST be refused unless its invoice id is a non-empty string and the key is exactly
   * `review:` and that id, so a review record never appears among unfinished intakes.
   */
  async intake(actor:WorkflowActor,input?:Record<string,any>) {
    await this.require(actor,input?'inventory:po:create':'inventory:po:read');
    if(!input)return this.withVerifierNames(await this.prisma.inventoryIntakeDraft.findMany({where:{branchId:actor.branchId,invoiceId:null},orderBy:{updatedAt:'desc'}}));
    if(!input.requestKey||JSON.stringify(input.payload).length>1000000)throw new BadRequestException('A draft key and payload under 1 MB are required');
    if(String(input.requestKey).startsWith('review:')&&(typeof input.invoiceId!=='string'||!input.invoiceId||input.requestKey!==`review:${input.invoiceId}`))throw new BadRequestException('A review record must be saved for its own invoice');
    const ids=[...new Set<string>(input.documentIds||[])];
    if((await this.prisma.pharmacyPurchaseInvoiceDocument.count({where:{branchId:actor.branchId,id:{in:ids}}}))!==ids.length)throw new BadRequestException('Original file does not belong to this branch');
    if(input.invoiceId&&!await this.prisma.pharmacyPurchaseInvoice.findFirst({where:{id:input.invoiceId,branchId:actor.branchId}}))throw new BadRequestException('Invoice does not belong to this branch');
    const saved=await this.workflow.transaction(async tx=>{
      const old=await tx.inventoryIntakeDraft.findUnique({where:{branchId_requestKey:{branchId:actor.branchId,requestKey:input.requestKey}}});
      if(old&&old.version!==input.version)throw new ConflictException('The recovered intake draft changed in another tab. Reload before saving.');
      const linked=input.invoiceId?await tx.inventoryIntakeDraft.findMany({where:{branchId:actor.branchId,invoiceId:input.invoiceId}}):[];
      const payload=stampVerifiers(String(input.requestKey),input.payload,[...(old?[old]:[]),...linked],actor.id);
      const data={payload,documentIds:ids,channel:['MANUAL','OCR','CSV','GMAIL'].includes(input.channel)?input.channel:'MANUAL',invoiceId:input.invoiceId||null};
      return old?tx.inventoryIntakeDraft.update({where:{id:old.id,version:old.version},data:{...data,version:{increment:1}}}):tx.inventoryIntakeDraft.create({data:{...data,branchId:actor.branchId,requestKey:input.requestKey,createdBy:actor.id}});
    });
    return (await this.withVerifierNames([saved]))[0];
  }
  private async withVerifierNames<T extends {requestKey:string;payload:any}>(drafts:T[]):Promise<T[]> {
    const names=await peopleById(this.prisma,verifierIds(drafts));
    return drafts.map(draft=>nameVerifiers(draft,names));
  }
  /**
   * @cc [owner:nareshshah139,label:product] intake-review-evidence-read
   * Reading review evidence MUST require a permission that can read the purchase bill itself
   * (pharmacy:purchase-invoice:read or inventory:po:read), MUST return only this branch's
   * evidence for that invoice (null when none was saved), with each stamped verifier named, and MUST NOT
   * change the invoice, stock or payables.
   */
  async reviewEvidence(actor:WorkflowActor,invoiceId:string) {
    const permissions=await this.workflow.permissions(actor);
    if(!['pharmacy:purchase-invoice:read','inventory:po:read'].some(p=>permissions.has(p)))throw new ForbiddenException('Reading review checks requires purchase bill read access');
    if(!await this.prisma.pharmacyPurchaseInvoice.findFirst({where:{id:invoiceId,branchId:actor.branchId},select:{id:true}}))throw new NotFoundException('Invoice does not belong to this branch');
    const draft=await this.prisma.inventoryIntakeDraft.findUnique({where:{branchId_requestKey:{branchId:actor.branchId,requestKey:`review:${invoiceId}`}}});
    return draft&&draft.invoiceId===invoiceId?(await this.withVerifierNames([draft]))[0]:null;
  }
  /**
   * @cc [owner:nareshshah139,label:product] supplier-credit-current-payment-balance
   * Current invoice balances MUST exclude reversed supplier payments while retaining their
   * allocations for historical reports.
   */
  async credits(actor:WorkflowActor) {
    await this.require(actor,'pharmacy:purchase-ledger:read');
    const [credits,invoices]=await Promise.all([this.prisma.inventorySupplierCredit.findMany({where:{branchId:actor.branchId},include:{allocations:true},orderBy:{createdAt:'desc'}}),this.prisma.pharmacyPurchaseInvoice.findMany({where:{branchId:actor.branchId,status:'STOCK_COMMITTED'},include:{paymentAllocations:{where:{payment:{reversedAt:null}}}},orderBy:{invoiceDate:'desc'}})]);
    return {credits:credits.map(c=>({...c,amount:Number(c.amount),applied:Number(c.applied),available:creditBalance(c,EVERY_ALLOCATION).available,allocations:c.allocations.map(a=>({...a,amount:Number(a.amount)}))})),invoices:invoices.map(i=>({id:i.id,invoiceNumber:i.invoiceNumber,distributorGstin:i.distributorGstin,distributorName:i.distributorName,dueDate:i.dueDate,netPayable:i.netPayable,creditApplied:i.creditApplied,outstanding:money(i.netPayable-i.creditApplied-i.paymentAllocations.reduce((n,a)=>n+a.amount,0))}))};
  }
  /**
   * @cc [owner:nareshshah139,label:product] credit-allocation-atomic
   * Credit allocation MUST atomically reduce one same-supplier posted bill and one available credit;
   * duplicate request keys, over-allocation and cross-branch records cannot create extra credit.
   */
  async allocateCredit(actor: WorkflowActor, input: Record<string, any>) {
    await this.require(actor, 'pharmacy:purchase-ledger:write');
    return this.supplierCredits.allocate(actor, input);
  }
  async setOffOptions(actor: WorkflowActor, input: Record<string, any>) {
    await this.require(actor, 'pharmacy:purchase-ledger:read');
    return this.supplierCredits.setOffOptions(actor, input);
  }
  async setOff(actor: WorkflowActor, input: Record<string, any>) {
    await this.require(actor, 'pharmacy:purchase-ledger:write');
    return this.supplierCredits.setOff(actor, input);
  }
  async reverseSetOff(actor: WorkflowActor, id: string, reason: string) {
    await this.require(actor, 'pharmacy:purchase-ledger:write');
    return this.supplierCredits.reverseSetOff(actor, id, reason);
  }
  async reverseAllocation(actor: WorkflowActor, id: string, reason: string) {
    await this.require(actor, 'pharmacy:purchase-ledger:write');
    return this.supplierCredits.reverseAllocation(actor, id, reason);
  }
  /**
   * @cc [owner:nareshshah139,label:product] on-demand-count-picker
   * The on-demand picker MUST find any batch by item name, batch or rack, zero stock included so a
   * found box can be counted, saying how many matched when it shows fewer. A shelf lists every batch
   * in stock there. Each batch on an undecided count says whose count it is on.
   */
  async countPicker(actor:WorkflowActor,q:Record<string,any>) {
    await this.workflow.authorize(actor,'COUNT',true);
    const text=String(q.q??'').trim(),location=String(q.location??'').trim();
    const [shelves,holders]=await Promise.all([
      this.prisma.inventoryItem.groupBy({by:['storageLocation'],where:{branchId:actor.branchId,currentStock:{gt:0}},_count:{_all:true}}),
      this.workflow.openCountHolders(this.prisma,actor.branchId),
    ]);
    const places=new Map<string,{name:string;batches:number;top:number}>();
    for(const shelf of shelves){const name=shelf.storageLocation?.trim();if(!name)continue;const key=name.toLowerCase(),seen=places.get(key),n=shelf._count._all;
      places.set(key,{name:seen&&seen.top>=n?seen.name:name,top:Math.max(seen?.top??0,n),batches:(seen?.batches??0)+n});}
    const locations=[...places.values()].map(({name,batches})=>({name,batches})).sort((a,b)=>a.name.localeCompare(b.name,'en',{numeric:true,sensitivity:'base'}));
    const select={id:true,name:true,batchNumber:true,expiryDate:true,storageLocation:true,currentStock:true,unit:true};
    let rows:any[]=[],total=0;
    if(location){rows=await this.prisma.inventoryItem.findMany({where:{branchId:actor.branchId,currentStock:{gt:0},storageLocation:{equals:location,mode:'insensitive'}},select,orderBy:[{name:'asc'},{batchNumber:'asc'}]});total=rows.length;}
    else if(text.length>=2){const page=await this.stock(actor,{search:text,limit:20,page:1});rows=page.rows;total=page.total;}
    const holding=rows.map(r=>holders.get(r.id)).filter(Boolean) as any[];
    const people=await peopleById(this.prisma,holding.map(doc=>doc.payload?.assigneeId??doc.createdBy));
    return {
      batches:rows.map(r=>{const doc=holders.get(r.id);const by=doc?(doc.payload?.assigneeId??doc.createdBy):null;
        return {id:r.id,name:r.name,batchNumber:r.batchNumber??'',expiryDate:r.expiryDate??null,storageLocation:r.storageLocation??null,currentStock:r.currentStock,unit:r.unit,
          openCount:doc?{id:doc.id,day:doc.payload?.date??null,person:by===actor.id?null:(people.get(by)?.name??'a former staff member'),signed:doc.status==='AWAITING_APPROVAL'}:null};}),
      total,
      locations:text&&!location?locations.filter(l=>l.name.toLowerCase().includes(text.toLowerCase())):locations,
    };
  }
  /**
   * @cc [owner:nareshshah139,label:product] on-demand-count-scope
   * Picked batches are counted as picked, zero stock included, and a picked batch already on an
   * undecided count is refused by name. Counting everything matching a filter leaves batches on
   * undecided counts out, and is refused only when nothing else is left.
   */
  async createCount(actor:WorkflowActor,input:Record<string,any>) {
    await this.workflow.authorize(actor,'COUNT',true);
    const picked:string[]=Array.isArray(input.itemIds)?[...new Set<string>(input.itemIds.filter((id:unknown):id is string=>typeof id==='string'&&id!==''))]:[];
    let ids:string[];
    if(picked.length){
      const found=new Set((await this.prisma.inventoryItem.findMany({where:{branchId:actor.branchId,id:{in:picked}},select:{id:true}})).map(i=>i.id));
      ids=picked.filter(id=>found.has(id));
    }else{
      const matching=await this.stockIds(actor,input.filters);
      const holders=await this.workflow.openCountHolders(this.prisma,actor.branchId);
      const free=matching.filter(id=>!holders.has(id));
      ids=free.length?free:matching;
    }
    if(!ids.length)throw new BadRequestException('No matching batches to count');
    return this.workflow.saveDocument(actor,{kind:'COUNT',reference:`Stock count ${displayDay(clinicDay(new Date()))} · on demand`,requestKey:input.requestKey||randomUUID(),payload:{reason:'On-demand stock count',lines:ids.map(inventoryId=>({inventoryId,quantity:0}))}});
  }
  async recommendTargets(actor:WorkflowActor,input:Record<string,any>={}) {
    await this.workflow.authorize(actor,'TARGET_REVIEW',true);const settings=await this.workflow.settings(actor);
    const since=new Date(Date.now()-settings.lookbackDays*86400000);
    const items=await this.prisma.inventoryItem.findMany({where:{branchId:actor.branchId,status:'ACTIVE'}});
    const sales=await this.prisma.stockTransaction.findMany({where:{branchId:actor.branchId,type:'SALE',createdAt:{gte:since}}});
    const demand=new Map<string,{quantity:number;orders:Set<string>}>();
    for(const s of sales){const d=demand.get(s.itemId)||{quantity:0,orders:new Set<string>()};d.quantity+=Math.max(0,-(movementDelta(s)||0));d.orders.add(s.reference||s.id);demand.set(s.itemId,d);}
    if(settings.includeBounce || settings.includeRefill){
      const requests=await this.prisma.inventoryWorkflowDocument.findMany({where:{branchId:actor.branchId,kind:'QUOTATION',status:'DRAFT',createdAt:{gte:since}}});
      for(const request of requests){const p=request.payload as any;if(!((settings.includeBounce&&p.source==='BOUNCE')||(settings.includeRefill&&p.source==='REFILL')))continue;for(const l of p.lines){const d=demand.get(l.inventoryId)||{quantity:0,orders:new Set<string>()};d.quantity+=l.quantity;d.orders.add(request.id);demand.set(l.inventoryId,d);}}
    }
    const lines=items.filter(i=>!settings.excludedItemIds.includes(i.id)&&!jsonObject(i.metadata).manualTargets).map(i=>{const d=demand.get(i.id),qualified=(d?.orders.size||0)>=settings.minimumOrders;return {inventoryId:i.id,quantity:1,minStockLevel:qualified?Math.ceil(d!.quantity/settings.lookbackDays*settings.minCoverDays):(i.minStockLevel||0),maxStockLevel:qualified?Math.ceil(d!.quantity/settings.lookbackDays*settings.maxCoverDays):(i.maxStockLevel||0)};});
    if(!lines.length)throw new BadRequestException('No eligible batches. Check manual overrides and excluded items.');
    return this.workflow.saveDocument(actor,{kind:'TARGET_REVIEW',reference:`TARGET-${new Date().toISOString().slice(0,10)}`,requestKey:input.requestKey||randomUUID(),payload:{lines,reason:'Demand-based target proposal',calculation:{lookbackDays:settings.lookbackDays,minCoverDays:settings.minCoverDays,maxCoverDays:settings.maxCoverDays,minimumOrders:settings.minimumOrders,coldStart:'Retain saved targets until minimum order history exists',sales:sales.length}}});
  }
  async replenish(actor:WorkflowActor,input:Record<string,any>={}) {
    await this.workflow.authorize(actor,'SHORTBOOK',true);
    const items=await this.prisma.inventoryItem.findMany({where:{branchId:actor.branchId,status:'ACTIVE'}});
    const active=await this.prisma.inventoryWorkflowDocument.findMany({where:{branchId:actor.branchId,kind:'SHORTBOOK',status:{in:['DRAFT','AWAITING_APPROVAL','APPROVED','ORDERED']}}});
    const present=new Set(active.flatMap(d=>(d.payload as any).lines.map((l:any)=>l.inventoryId)));
    const eligible=items.filter(i=>!present.has(i.id)&&i.currentStock-i.heldStock<=(i.minStockLevel??i.reorderLevel??-1)&&(i.maxStockLevel||0)>i.currentStock-i.heldStock);
    if(!eligible.length)return {created:[],message:'No new shortages. Existing Shortbook entries are retained.'};
    const suppliers=await this.prisma.supplier.findMany({where:{branchId:actor.branchId,isActive:true}});
    const bySupplier=new Map<string,any[]>();for(const i of eligible){const supplier=suppliers.find(s=>s.name.toLowerCase()===i.supplier?.toLowerCase());const key=supplier?.id||'';bySupplier.set(key,[...(bySupplier.get(key)||[]),{inventoryId:i.id,quantity:(i.maxStockLevel||0)-(i.currentStock-i.heldStock)}]);}
    const created:any[]=[];for(const [supplierId,lines]of bySupplier)created.push(await this.workflow.saveDocument(actor,{kind:'SHORTBOOK',reference:`NEED-${new Date().toISOString().slice(0,10)}-${created.length+1}`,supplierId:supplierId||undefined,requestKey:`replenish:${input.requestKey||randomUUID()}:${supplierId}`,payload:{lines,source:'LOW_STOCK',reason:'Below minimum; replenish to maximum'}}));
    return {created};
  }
  /**
   * @cc [owner:nareshshah139,label:product] return-source-complete-history
   * Sale-source lookup MUST search the authenticated branch's complete eligible history before
   * paging, preserve original terms and remaining return capacity, and exclude reversed sales.
   */
  async salesMovements(actor:WorkflowActor,q:Record<string,any>={}) {
    await this.require(actor,'pharmacy:invoice:read');
    const search=String(q.search||'').trim(),where:any={branchId:actor.branchId,type:'SALE',...(q.itemId?{itemId:q.itemId}:{})};
    if(search)where.OR=[{reference:{contains:search,mode:'insensitive'}},{item:{name:{contains:search,mode:'insensitive'}}},{item:{barcode:search}},{item:{sku:search}}];
    const rows=await this.prisma.stockTransaction.findMany({where,include:{item:true},orderBy:[{createdAt:'desc'},{id:'asc'}]});
    const [used,reversed]=await Promise.all([
      this.prisma.inventoryWorkflowEffect.groupBy({by:['sourceLineId'],where:{branchId:actor.branchId,sourceLineId:{in:rows.map(r=>r.id)}},_sum:{sourceQuantity:true}}),
      this.prisma.inventoryWorkflowDocument.findMany({where:{branchId:actor.branchId,kind:'COUNTER_SALE',status:'REVERSED'},select:{id:true}}),
    ]);
    const owners=await this.movementOwners(actor.branchId,rows),reversedIds=new Set(reversed.map(d=>d.id));
    const eligible=rows.map(r=>{const metadata=jsonObject(r.notes),terms=metadata.saleTerms||null;return {...r,item:this.present(r.item),owner:owners.get(r.id)||null,saleTerms:terms,priceBasis:terms?'Recorded original sale terms':'Legacy sale price; tax/discount terms not recorded',availableReturn:r.quantity-(used.find(e=>e.sourceLineId===r.id)?._sum.sourceQuantity||0),reversed:reversedIds.has(metadata.workflowDocumentId)};}).filter(r=>r.availableReturn>0&&!r.reversed&&r.owner?.status!=='CANCELLED');
    if(q.page===undefined)return eligible;
    const page=Math.max(1,Number(q.page)||1),limit=Math.min(100,Math.max(1,Number(q.limit)||30));
    return {rows:eligible.slice((page-1)*limit,page*limit),total:eligible.length,page,limit,totalPages:Math.ceil(eligible.length/limit)};
  }
  private async movementOwners(branchId:string,movements:any[]) {
    const [effects,purchases,sales]=await Promise.all([
      this.prisma.inventoryWorkflowEffect.findMany({where:{branchId,transactionId:{in:movements.map(m=>m.id)}},include:{document:{select:{id:true,kind:true,status:true}}}}),
      this.prisma.pharmacyPurchaseInvoice.findMany({where:{branchId,OR:[{stockCommitReference:{in:movements.map(m=>m.reference).filter(Boolean)}},{invoiceNumber:{in:movements.map(m=>m.reference).filter(Boolean)}}]},select:{id:true,invoiceNumber:true,stockCommitReference:true,status:true}}),
      this.prisma.pharmacyInvoice.findMany({where:{branchId,invoiceNumber:{in:movements.filter(m=>m.reference?.startsWith('INV-')).map(m=>m.reference.slice(4))}},select:{id:true,invoiceNumber:true,status:true}}),
    ]);
    const owners=new Map<string,any>();for(const m of movements){const e=effects.find(e=>e.transactionId===m.id),p=purchases.find(p=>p.stockCommitReference===m.reference)??(m.type==='PURCHASE'?purchases.find(p=>p.invoiceNumber===m.reference):undefined),sale=sales.find(s=>`INV-${s.invoiceNumber}`===m.reference);if(e)owners.set(m.id,{type:'workflow',...e.document});else if(p)owners.set(m.id,{type:'purchase',kind:'PURCHASE_INVOICE',id:p.id,status:p.status});else if(sale)owners.set(m.id,{type:'sale',kind:'PHARMACY_INVOICE',id:sale.id,status:sale.status});}return owners;
  }
  /**
   * @cc [owner:nareshshah139,label:product] eligible-hold-source-balances
   * Hold selection MUST show source-specific remaining held units after active disposals/returns,
   * not the batch's pooled held balance. Released sources remain visible only in history mode.
   */
/**
 * @cc [owner:nareshshah139,label:product;target] inventory-hold-availability-visible
 * Blocked or quarantined quantities MUST be visible separately from on-hand and available-to-sell
 * quantities; releasing a hold MUST NOT manufacture a receipt or erase its reason.
 * Acceptance: INV-33. Validation and open gaps:
 * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
 */
  async holdSources(actor:WorkflowActor,q:Record<string,any>={}) {
    const capabilities=await this.workflow.capabilities(actor),kinds=['HOLD','SALES_RETURN'].filter(k=>capabilities.kinds[k]?.read);
    if(!kinds.length)throw new ForbiddenException('This action requires access to held-stock documents');
    const docs=await this.prisma.inventoryWorkflowDocument.findMany({where:{branchId:actor.branchId,kind:{in:kinds},status:{in:q.history==='true'?['POSTED','RELEASED','REVERSED']:['POSTED']}},include:{effects:true},orderBy:[{createdAt:'desc'},{id:'asc'}]});
    const [consumers,users]=await Promise.all([
      this.prisma.inventoryWorkflowDocument.findMany({where:{branchId:actor.branchId,kind:{in:['LOSS','SUPPLIER_RETURN']},status:{in:['POSTED','CHALLAN']}},include:{effects:true}}),
      this.prisma.user.findMany({where:{branchId:actor.branchId,id:{in:docs.map(d=>d.createdBy)}},select:{id:true,firstName:true,lastName:true}}),
    ]);
    const rows=docs.map(doc=>{const payload:any=doc.payload;const balances=new Map<string,number>();for(const e of doc.effects)if(e.inventoryId)balances.set(e.inventoryId,(balances.get(e.inventoryId)||0)+e.heldDelta);for(const c of consumers)if((c.payload as any).sourceHoldId===doc.id)for(const e of c.effects)if(e.inventoryId)balances.set(e.inventoryId,(balances.get(e.inventoryId)||0)+e.heldDelta);const owner=users.find(u=>u.id===doc.createdBy);const uniqueLines=[...new Map<string,any>((payload.lines||[]).map((l:any)=>[l.inventoryId,l])).values()];const itemIds:string[]|null=Array.isArray(q.itemIds)?q.itemIds:q.itemId?[String(q.itemId)]:null;const lines=uniqueLines.filter((l:any)=>(!itemIds||itemIds.includes(l.inventoryId))&&doc.effects.some(e=>e.inventoryId===l.inventoryId&&e.heldDelta!==0)).map((l:any)=>({...l,remainingHeld:['RELEASED','REVERSED'].includes(doc.status)?0:Math.max(0,balances.get(l.inventoryId)||0)}));return {...doc,payload:{...payload,lines},ownerName:owner?`${owner.firstName} ${owner.lastName}`:doc.createdBy,reason:payload.reason,remainingHeld:lines.reduce((n:number,l:any)=>n+l.remainingHeld,0)};}).filter(doc=>(q.history==='true'?doc.payload.lines.length>0:doc.remainingHeld>0)&&(!q.search||`${doc.reference} ${doc.payload.lines.map((l:any)=>l.name).join(' ')}`.toLowerCase().includes(String(q.search).toLowerCase())));
    const page=q.internalAll===true?1:Math.max(1,Number(q.page)||1),limit=q.internalAll===true?Math.max(1,rows.length):Math.min(100,Math.max(1,Number(q.limit)||30));return {rows:rows.slice((page-1)*limit,page*limit),total:rows.length,page,limit,totalPages:Math.ceil(rows.length/limit)};
  }
  /**
   * @cc [owner:nareshshah139,label:product] correction-respects-document-owner
   * Generic movement correction MUST reject workflow, purchase and sales invoice movements;
   * their owning document must retain control of stock, source limits and monetary effects.
   */
/**
   * @cc [owner:nareshshah139,label:product;target] inventory-adjustment-direction
   * A stock adjustment MUST persist an unambiguous signed delta equal to its stock-balance change;
   * an absolute quantity with type ADJUSTMENT and no direction is insufficient.
   * Acceptance: INV-32. Validation and open gaps:
   * docs/qa/inventory-workflow-contract-review.md. This is a target obligation, not a pass claim.
   */
  async correctMovement(actor:WorkflowActor,input:Record<string,any>) {
    await this.require(actor,'inventory:adjustment:create');if(!INVENTORY_APPROVERS.has(actor.role))throw new ForbiddenException('A manager must correct a posted movement');
    if(!input.reason?.trim()||!input.requestKey)throw new BadRequestException('Reason and request key are required');
    return this.workflow.transaction(async tx=>{
      const duplicate=await tx.inventoryWorkflowDocument.findUnique({where:{branchId_requestKey:{branchId:actor.branchId,requestKey:input.requestKey}}});if(duplicate)return duplicate;
      const source=await tx.stockTransaction.findFirst({where:{id:input.transactionId,branchId:actor.branchId}});if(!source)throw new NotFoundException('Movement not found');
      const info=jsonObject(source.notes);
      if (info.workflowDocumentId || /^INV-|^PI-|^PINV-|^PURCHASE-/.test(source.reference||'') || await tx.inventoryWorkflowEffect.count({where:{branchId:actor.branchId,transactionId:source.id}})) throw new BadRequestException('Correct the source workflow or invoice; direct movement correction would bypass its stock and accounting history');
      const original=movementDelta(source);if(original==null)throw new BadRequestException('Historical direction is unknown; record an approved physical count instead');
      if(!Number.isSafeInteger(input.correctDelta))throw new BadRequestException('Correct quantity must be a signed whole number');
      const prior=await tx.inventoryWorkflowEffect.findMany({where:{branchId:actor.branchId,sourceLineId:source.id}});
      const delta=input.correctDelta-original-prior.reduce((n:number,e:any)=>n+e.quantityDelta,0);if(!delta)throw new BadRequestException('This movement already has the requested corrected quantity');
      const doc=await tx.inventoryWorkflowDocument.create({data:{branchId:actor.branchId,kind:'CORRECTION',status:'POSTED',reference:`COR-${source.reference||source.id}`,requestKey:input.requestKey,createdBy:actor.id,postedBy:actor.id,postedAt:new Date(),payload:{reason:input.reason,lines:[],originalMovementId:source.id,correctDelta:input.correctDelta}}});
      const movement=await writeStockMovement(tx,{branchId:actor.branchId,userId:actor.id,itemId:source.itemId,delta,type:'ADJUSTMENT',unitPrice:source.unitPrice,reason:input.reason,reference:`WF-${doc.reference}`,metadata:{workflowDocumentId:doc.id,originalMovementId:source.id}});
      await tx.inventoryWorkflowEffect.create({data:{documentId:doc.id,branchId:actor.branchId,effectKey:doc.id,lineId:source.id,inventoryId:source.itemId,transactionId:movement.id,sourceLineId:source.id,quantityDelta:delta}});
      await this.workflow.event(tx,doc,actor,'POST',null,{originalMovementId:source.id,delta,reason:input.reason});return doc;
    });
  }
}
