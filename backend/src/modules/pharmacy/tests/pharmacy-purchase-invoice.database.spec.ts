import { exposeTestTrigramOperator, replayOcrLearningMigration } from '../../../shared/testing/local-database';
import {normalizePurchaseSource} from '../purchase-invoice-source';
import { PrismaClient } from '@prisma/client';
import { randomUUID, createHash } from 'crypto';
import { execFileSync } from 'child_process';
import * as path from 'path';
import sharp from 'sharp';
import { readFileSync } from 'fs';
import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { ReviewPharmacyPurchaseInvoiceDto } from '../dto/pharmacy-purchase-invoice.dto';
import { PharmacyPurchaseInvoiceService } from '../pharmacy-purchase-invoice.service';
import { resolvePrescriptionInventory } from '../pharmacy-stock-identity';
import { PrismaService } from '../../../shared/database/prisma.service';

// Opt-in real PostgreSQL tests. Only OCR is replaced with synthetic extraction.
// Creates and removes its OWN random schema; never uses application credentials.
const databaseTests = process.env.PURCHASE_AUTOMATION_TEST_DATABASE_URL ? describe : describe.skip;
databaseTests('Automatic purchase intake with real PostgreSQL', () => {
  let admin: PrismaClient;
  let prisma: PrismaClient;
  const orphanAttemptId = randomUUID();
  const orphanInvoiceId = `missing-${randomUUID()}`;
  let service: PharmacyPurchaseInvoiceService;
  let branchId: string;
  let userId: string;
  let draft: any;
  let schemaCreated = false;
  const schema = `ocr_automation_test_${randomUUID().replaceAll('-', '')}`;
  let upload: Express.Multer.File;

  beforeAll(async () => {
    const url = new URL(process.env.PURCHASE_AUTOMATION_TEST_DATABASE_URL!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Database tests require local PostgreSQL');
    url.searchParams.set('schema', 'public');
    admin = new PrismaClient({ datasourceUrl: url.toString() });
    await admin.$executeRawUnsafe('CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public');
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    schemaCreated = true;
    url.searchParams.set('schema', schema);
    execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'db', 'push', '--skip-generate', '--schema', path.resolve('prisma/schema.prisma')], {
      env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe',
    });
    prisma = new PrismaClient({ datasourceUrl: url.toString() });
    await exposeTestTrigramOperator(prisma);
    // Exercise the additive deployment migration, rather than relying only on db push.
    await prisma.$executeRawUnsafe('DROP TABLE "pharmacy_purchase_invoice_documents"');
    const migration = readFileSync(path.resolve('prisma/migrations/20260912_add_purchase_invoice_documents/migration.sql'), 'utf8');
    for (const statement of migration.split(';').filter((sql) => sql.trim())) await prisma.$executeRawUnsafe(statement);
    await prisma.$executeRawUnsafe('ALTER TABLE "pharmacy_purchase_invoice_items" DROP COLUMN "ocrSourceRef"');
    const sourceMigration=readFileSync(path.resolve('prisma/migrations/20260914100000_purchase_source_highlights/migration.sql'),'utf8');
    for(const statement of sourceMigration.split(';').filter(sql=>sql.trim())) await prisma.$executeRawUnsafe(statement);
    await prisma.$executeRawUnsafe('DROP TABLE "pharmacy_purchase_import_attempts"');
    const attemptMigration = readFileSync(path.resolve('prisma/migrations/20261024120000_purchase_import_recovery/migration.sql'), 'utf8');
    for (const sql of attemptMigration.split(';').filter(sql => sql.trim())) await prisma.$executeRawUnsafe(sql);
    await replayOcrLearningMigration(prisma);
    branchId = (await prisma.branch.create({ data: { name: 'Synthetic OCR Test', address: 'Synthetic' } })).id;
    userId = (await prisma.user.create({ data: {
      firstName: 'Synthetic', lastName: 'Operator', email: 'ocr-test@example.invalid', password: 'no-login-test-only',
      role: 'PHARMACIST', branchId,
    } })).id;
    await prisma.supplier.create({ data: { branchId, name:'Synthetic Supplier', gstNumber:'36ABCDE1234F1Z5' } });
    await prisma.drug.create({ data: {
      branchId, name: 'Synthetic Cream', manufacturerName: 'Synthetic Pharma', packSizeLabel: '20g', price: 150,
      composition1: 'Synthetic', category: 'Topical', dosageForm: 'Cream', strength: '1%',
    } });
    // Apply the new migration to a legacy row and verify its values are untouched.
    const legacyBefore = await prisma.drug.findFirstOrThrow();
    await prisma.$executeRawUnsafe('ALTER TABLE "drugs" DROP COLUMN "requiresPrescription"');
    await prisma.$executeRawUnsafe(readFileSync(path.resolve('prisma/migrations/20260914080000_drug_prescription_requirement/migration.sql'), 'utf8'));
    expect(await prisma.drug.findUniqueOrThrow({ where: { id: legacyBefore.id } })).toEqual(legacyBefore);
    // Existing orphan survives the NOT VALID migration; new orphan links are forbidden.
    await prisma.pharmacyPurchaseImportAttempt.create({ data: { id: orphanAttemptId, branchId, userId,
      status: 'INVOICE_SAVED', purchaseInvoiceId: orphanInvoiceId } });
    const recoveryMigration = readFileSync(path.resolve('prisma/migrations/20261024150000_unlinked_purchase_recovery/migration.sql'), 'utf8');
    for (const sql of recoveryMigration.split('-- statement-breakpoint').filter(sql => sql.trim())) await prisma.$executeRawUnsafe(sql);
    service = new PharmacyPurchaseInvoiceService(prisma as PrismaService);
    jest.spyOn(service, 'extractDocumentDraft').mockImplementation(async () => ({ draft, extraction: { provider: 'synthetic-database-test' } } as any));
  }, 60000);

  beforeEach(async () => {
    draft = {
      distributorName: 'Synthetic Supplier', distributorGstin: '36ABCDE1234F1Z5', distributorDlNo: 'SYNTHETIC',
      invoiceNumber: randomUUID(), invoiceDate: '2026-01-01', goodsReceivedDate: '2026-01-02',
      billType: 'CASH', doctorNameOrRegNo: 'Synthetic Clinic', source: 'OCR',
      grossAmount: 1000, taxableAmount: 1000, totalCgst: 60, totalSgst: 60, totalIgst: 0, totalGst: 120, netPayable: 1120,
      items: [{
        productName: 'Synthetic Cream', manufacturer: 'Synthetic Pharma', packSize: '20g', packUnitType: 'Tube',
        hsnCode: '3004', batchNumber: randomUUID(), expiryMonth: 12, expiryYear: 2099,
        quantityPurchased: 10, freeQuantity: 2, mrp: 150, purchaseRate: 100, discountPercent: 0,
        taxableAmount: 1000, cgstPercent: 6, sgstPercent: 6, igstPercent: 0, gstAmount: 120, lineTotal: 1120, ocrConfidence: 0.99,
      }],
    };
    const buffer = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="60"><text x="10" y="30">Synthetic ${draft.invoiceNumber}</text></svg>`)).png().toBuffer();
    upload = { buffer, size: buffer.length, originalname: 'synthetic-original.png', mimetype: 'image/png' } as Express.Multer.File;
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    if (schemaCreated) await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin?.$disconnect();
  });

  it('saves, reviews and commits 20 legacy invoice rows with no manufacturer and retains the original', async () => {
    const sourceDocument = await service.archiveOriginal(upload, branchId, userId);
    draft.sourceDocumentId = sourceDocument.id;
    draft.items = Array.from({ length: 20 }, (_, index) => ({ ...draft.items[0],
      manufacturer: undefined, batchNumber: `OPTIONAL-${randomUUID()}`, serialNumber: index + 1, ocrSourceRef: `${sourceDocument.id}:${index}`,
    }));
    for (const field of ['grossAmount', 'taxableAmount', 'totalCgst', 'totalSgst', 'totalGst', 'netPayable']) draft[field] *= 20;
    const map=normalizePurchaseSource({items:draft.items.map((item:any,index:number)=>({...item,sourceRegions:{batchNumber:[1,10,index*40,100,index*40+20]}}))},[{width:800,height:1000}]);
    await prisma.pharmacyPurchaseInvoiceDocument.update({where:{id:sourceDocument.id},data:{sourceMap:map}});
    const saved = await service.createDraft(draft, branchId, userId);
    expect(saved.items).toHaveLength(20);
    const reversed=await service.updateDraft(saved.id,{...draft,expectedUpdatedAt:saved.updatedAt.toISOString(),items:[...draft.items].reverse()},branchId);
    expect(reversed.items[0].ocrSourceRef).toBe(`${sourceDocument.id}:19`);
    expect(reversed.items[19].ocrSourceRef).toBe(`${sourceDocument.id}:0`);
    expect((await service.getSourceMap(sourceDocument.id,branchId)).sourceMap).toEqual(map);
    expect(saved.items.every(item => item.manufacturer === '')).toBe(true);
    expect(await prisma.stockTransaction.count({ where: { branchId } })).toBe(0);

    // Simulate existing drafts from the previous required-manufacturer policy.
    await prisma.pharmacyPurchaseInvoiceItem.updateMany({ where: { purchaseInvoiceId: saved.id },
      data: { ocrFlags: JSON.stringify(['missing_manufacturer']) } });
    await prisma.pharmacyPurchaseInvoice.update({ where: { id: saved.id }, data: {
      status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 20,
      reconciliationIssues: JSON.stringify(draft.items.flatMap((_: any, index: number) => [
        `AUTO: Line ${index + 1}: manufacturer is required before review`, `AUTO: Line ${index + 1}: missing_manufacturer`,
      ])),
    } });
    const reopened = await service.findOne(saved.id, branchId);
    expect(reopened).toMatchObject({ status: 'DRAFT', unresolvedOcrFlags: 0, reconciliationIssues: [] });
    await service.markReviewed(saved.id, { expectedUpdatedAt: reopened.updatedAt.toISOString() }, branchId, userId);
    expect(await prisma.stockTransaction.count({ where: { branchId } })).toBe(0);
    const committed = await service.commitStock(saved.id, branchId, userId);
    expect(committed.status).toBe('STOCK_COMMITTED');
    expect(await prisma.stockTransaction.count({ where: { reference: committed.stockCommitReference } })).toBe(20);
    const stock = await prisma.inventoryItem.findMany({ where: { batchNumber: { in: draft.items.map((item: any) => item.batchNumber) } } });
    expect(stock).toHaveLength(20);
    expect(stock.every(item => item.currentStock === 12)).toBe(true);
    const original = await service.getOriginalDocument(sourceDocument.id, branchId);
    expect(original.purchaseInvoiceId).toBe(saved.id);
    expect(Buffer.from(original.data)).toEqual(upload.buffer);
    await service.commitStock(saved.id, branchId, userId);
    expect(await prisma.stockTransaction.count({ where: { reference: committed.stockCommitReference } })).toBe(20);
  });

  it('requires the observed revision for manual review', async () => {
    const saved = await service.createDraft(draft, branchId, userId);

    await expect(service.markReviewed(saved.id, {} as ReviewPharmacyPurchaseInvoiceDto, branchId, userId)).rejects.toBeInstanceOf(BadRequestException);
    expect(await service.findOne(saved.id, branchId)).toMatchObject({ status: 'DRAFT', updatedAt: saved.updatedAt });

    await expect(service.markReviewed(saved.id, {
      expectedUpdatedAt: saved.updatedAt.toISOString(),
    }, branchId, userId)).resolves.toMatchObject({ status: 'REVIEWED' });
  });

  it.each(['saved', 'submitted'])('rejects a future %s goods-received date during manual review', async (source) => {
    const future = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const saved = await service.createDraft({
      ...draft, goodsReceivedDate: source === 'saved' ? future : draft.goodsReceivedDate,
    }, branchId, userId);

    await expect(service.markReviewed(saved.id, {
      expectedUpdatedAt: saved.updatedAt.toISOString(),
      ...(source === 'submitted' ? { goodsReceivedDate: future } : {}),
    }, branchId, userId)).rejects.toMatchObject({
      response: { code: 'PURCHASE_REVIEW_REQUIRED', issues: [{ field: 'goodsReceivedDate', message: 'Goods received date cannot be in the future' }] },
    });
    expect(await service.findOne(saved.id, branchId)).toMatchObject({
      status: 'DRAFT', updatedAt: saved.updatedAt, goodsReceivedDate: saved.goodsReceivedDate,
    });
  });

  it('preserves a newer draft edit when the next save omits its revision', async () => {
    const saved = await service.createDraft(draft, branchId, userId);
    const original = await prisma.pharmacyPurchaseInvoice.update({
      where: { id: saved.id }, data: { updatedAt: new Date('2026-01-03T00:00:00Z') },
    });
    const corrected = await service.updateDraft(saved.id, {
      ...draft, expectedUpdatedAt: original.updatedAt.toISOString(),
      items: [{ ...draft.items[0], batchNumber: 'CORRECTED' }],
    }, branchId, userId);

    await expect(service.updateDraft(saved.id, {
      ...draft, expectedUpdatedAt: original.updatedAt.toISOString(),
    }, branchId, userId)).rejects.toMatchObject({ response: { code: 'PURCHASE_STALE_REVISION' } });
    await expect(service.updateDraft(saved.id, draft, branchId, userId)).rejects.toBeInstanceOf(BadRequestException);
    expect(await service.findOne(saved.id, branchId)).toMatchObject({
      status: 'DRAFT', updatedAt: corrected.updatedAt, items: [{ batchNumber: 'CORRECTED' }],
    });
  });

  it('treats a saved name that differs from the invoice only in spacing or case as the same exact product', async () => {
    const saved = await prisma.drug.create({ data: { branchId, name: 'Max Rich Yu Cream', manufacturerName: 'Sidac Pharma',
      packSizeLabel: '100 g', price: 499, composition1: 'Urea', category: 'Skin care', dosageForm: 'Cream', strength: '10%',
    } });
    const line = (productName: string, packSize = '100 G') => ({ ...draft.items[0], productName, manufacturer: '', packSize, packUnitType: 'Tube', hsnCode: '33049930', mrp: 499 });
    const lines = [line('MAXRICH YU CREAM'), line('maxrich  yu  cream '), line('Maxich Yu Cream'), line('Max Rich Yu Lotion'), line('MAXRICH YU CREAM', '50 G')];
    const { matches } = await service.suggestMasterMatches(lines, branchId);
    expect(matches.map(match => match.catalogueResolution.state)).toEqual(['ready', 'ready', 'missing', 'missing', 'missing']);
    expect(matches[0].catalogueResolution).toMatchObject({ product: { id: saved.id, name: 'Max Rich Yu Cream' } });
    await expect((service as any).resolvePurchaseLineDrug(prisma, { ...lines[0], lineNumber: 1 }, branchId)).resolves.toMatchObject({ id: saved.id });
    await expect((service as any).resolvePurchaseLineDrug(prisma, { ...lines[2], lineNumber: 3 }, branchId)).rejects.toMatchObject({ response: { reason: 'missing' } });
    await prisma.drug.delete({ where: { id: saved.id } });
  });

  it('keeps a split decimal and a fraction apart from the products they would collapse into, and prefers the spelling on the invoice', async () => {
    const make = (name: string) => prisma.drug.create({ data: { branchId, name, manufacturerName: 'Sidac Pharma', packSizeLabel: '100 g', price: 499,
      composition1: 'Urea', category: 'Skin care', dosageForm: 'Cream', strength: '10%' } });
    const saved = { thyronorm: await make('Thyronorm 125 mcg'), syringe: await make('Syringe 12 mL'), spaced: await make('Max Rich Yu Cream'), literal: await make('MaxRich Yu Cream') };
    try {
      const line = (productName: string) => ({ ...draft.items[0], productName, manufacturer: '', packSize: '100 G', packUnitType: 'Tube', hsnCode: '33049930', mrp: 499 });
      const lines = ['Thyronorm 12 5 mcg', 'Syringe 1/2 mL', 'MAXRICH YU CREAM', 'Max Rich Yu Cream', 'MAX  RICH YU CREAM', 'THYRONORM 125 MCG'].map(line);
      const { matches } = await service.suggestMasterMatches(lines, branchId);
      expect(matches.map(match => match.catalogueResolution.state)).toEqual(['missing', 'missing', 'ready', 'ready', 'ambiguous', 'ready']);
      expect(matches[2].catalogueResolution).toMatchObject({ product: { id: saved.literal.id } });
      expect(matches[3].catalogueResolution).toMatchObject({ product: { id: saved.spaced.id } });
      expect(matches[5].catalogueResolution).toMatchObject({ product: { id: saved.thyronorm.id } });
      await expect((service as any).resolvePurchaseLineDrug(prisma, { ...lines[0], lineNumber: 1 }, branchId)).rejects.toMatchObject({ response: { reason: 'missing' } });
      await expect((service as any).resolvePurchaseLineDrug(prisma, { ...lines[2], lineNumber: 3 }, branchId)).resolves.toMatchObject({ id: saved.literal.id });
    } finally {
      await prisma.drug.deleteMany({ where: { id: { in: Object.values(saved).map(drug => drug.id) } } });
    }
  });

  it('matches as before when a spelled-exactly product exists, and treats makers as ambiguous only for looser matches', async () => {
    const make = (name: string, manufacturerName: string, packSizeLabel: string) => prisma.drug.create({ data: { branchId, name, manufacturerName, packSizeLabel, price: 120,
      composition1: 'Urea', category: 'Skin care', dosageForm: 'Cream', strength: '10%' } });
    const saved = [await make('Derma Care Cream', 'Maker A', '100 g'), await make('Dermacare Cream', 'Maker B', '100 g')];
    try {
      const line = (productName: string, manufacturer = '') => ({ ...draft.items[0], productName, manufacturer, packSize: '100 G', packUnitType: 'Tube', hsnCode: '33049930', mrp: 120 });
      const { matches } = await service.suggestMasterMatches([line('DERMACARE CREAM'), line('DERMA  CARE CREAM'), line('DERMACARE CREAM', 'Maker A'), line('DERMACARE CREAM', 'Maker B')], branchId);
      expect(matches.map(match => match.catalogueResolution.state)).toEqual(['ready', 'ambiguous', 'ready', 'ready']);
      expect(matches[0].catalogueResolution).toMatchObject({ product: { id: saved[1].id } });
      expect(matches[2].catalogueResolution).toMatchObject({ product: { id: saved[0].id } });
      expect(matches[3].catalogueResolution).toMatchObject({ product: { id: saved[1].id } });
      const enriched = await (service as any).enrichKnownProducts({ items: [line('DERMACARE CREAM'), line('DERMA  CARE CREAM')] }, branchId);
      expect(enriched.items.map((item: any) => item.manufacturer)).toEqual(['Maker B', '']);
      await expect((service as any).resolvePurchaseLineDrug(prisma, { ...line('DERMA  CARE CREAM'), lineNumber: 2 }, branchId)).rejects.toMatchObject({ response: { reason: 'ambiguous' } });
    } finally {
      await prisma.drug.deleteMany({ where: { id: { in: saved.map(drug => drug.id) } } });
    }
  });

  it('leaves the pack comparison as it was, and tolerates a stray space in a saved name', async () => {
    const make = (name: string, packSizeLabel: string) => prisma.drug.create({ data: { branchId, name, manufacturerName: 'Sidac Pharma', packSizeLabel, price: 120,
      composition1: 'Urea', category: 'Skin care', dosageForm: 'Cream', strength: '10%' } });
    const saved = [await make('Dermacare Cream ', '100 g'), await make('Derma Care Cream', '100 g'), await make('Max Rich Yu Cream', 'Tube of 100 g'), await make('Aqua Pure Gel', '5 mL vial')];
    try {
      const line = (productName: string, packSize = '100 G') => ({ ...draft.items[0], productName, manufacturer: '', packSize, packUnitType: 'Tube', hsnCode: '33049930', mrp: 120 });
      const lines = [line('DERMACARE CREAM'), line('MAXRICH YU CREAM'), line('MAXRICH YU CREAM', 'Tube of 100 g'), line('Aquapure Gel', '5 mL ampoule'), line('Aquapure Gel', '5 mL'), line('Aquapure Gel', '.5 mL')];
      const { matches } = await service.suggestMasterMatches(lines, branchId);
      expect(matches.map(match => match.catalogueResolution.state)).toEqual(['ready', 'missing', 'ready', 'missing', 'missing', 'missing']);
      expect(matches[0].catalogueResolution).toMatchObject({ product: { id: saved[0].id } });
      expect(matches[1].candidates[0]).toMatchObject({ drug: { id: saved[2].id }, mismatches: [] });
      await expect((service as any).resolvePurchaseLineDrug(prisma, { ...lines[1], lineNumber: 2 }, branchId)).rejects.toMatchObject({ response: { reason: 'missing' } });
      const confirmed = await service.confirmMasterRecord({ action: 'MATCH_EXISTING' as any, drugId: saved[2].id, item: lines[1] }, branchId);
      expect(confirmed.linePatch).toMatchObject({ productName: 'Max Rich Yu Cream', packSize: 'Tube of 100 g' });
      await expect((service as any).resolvePurchaseLineDrug(prisma, { ...lines[1], ...confirmed.linePatch, lineNumber: 2 }, branchId)).resolves.toMatchObject({ id: saved[2].id });
    } finally {
      await prisma.drug.deleteMany({ where: { id: { in: saved.map(drug => drug.id) } } });
    }
  });

  it('offers a same-name product that differs only in pack wording, blank pack, maker or kind, and lets staff use it without a duplicate (#316, #318)', async () => {
    const make = (name: string, data: Record<string, unknown>) => prisma.drug.create({ data: { branchId, name, manufacturerName: 'Rega Pharma', packSizeLabel: '30 ml', price: 559, type: 'cosmetic', category: 'Skin care', ...data } });
    const saved = { blank: await make('Rega Np Serum', { packSizeLabel: '' }), other: await make('Anaboom Pro Serum', { packSizeLabel: '60 ml' }), kind: await make('Kind Serum', { type: 'allopathy', composition1: 'Niacinamide', dosageForm: 'Serum', strength: '5%' }), maker: await make('Maker Serum', {}) };
    try {
      const line = (productName: string, overrides: Record<string, unknown> = {}) => ({ ...draft.items[0], productName, manufacturer: '', packSize: '30ML', packUnitType: 'Bottle', hsnCode: '33049930', mrp: 559, ...overrides });
      const lines = [line('REGA NP SERUM'), line('ANABOOM PRO SERUM', { packSize: '30ML' }), line('ANABOOM PRO SERUM', { packSize: '60 Ml', productKind: 'MEDICINE' }), line('KIND SERUM', { productKind: 'COSMETIC' }), line('MAKER SERUM', { manufacturer: 'Rega Labs' })];
      const { matches } = await service.suggestMasterMatches(lines, branchId);
      expect(matches.map(match => match.catalogueResolution.state)).toEqual(['missing', 'missing', 'ready', 'ready', 'missing']);
      expect(matches[0].candidates[0]).toMatchObject({ drug: { id: saved.blank.id }, sameName: true, differences: ['Pack: saved product has none recorded, bill says 30ML'] });
      expect(matches[1].candidates[0]).toMatchObject({ drug: { id: saved.other.id }, sameName: true, differences: ['Pack: bill 30ML, saved 60 ml'], mismatches: ['Pack sizes or types differ'] });
      expect(matches[4].candidates[0]).toMatchObject({ drug: { id: saved.maker.id }, sameName: true, differences: ['Maker: bill Rega Labs, saved Rega Pharma'] });
      const confirmed = await service.confirmMasterRecord({ action: 'MATCH_EXISTING' as any, drugId: saved.blank.id, item: lines[0] }, branchId, userId, true);
      expect(confirmed.linePatch).toMatchObject({ productName: 'Rega Np Serum', packSize: '30ML', recordPackOnProduct: saved.blank.id });
      expect((await prisma.drug.findUniqueOrThrow({ where: { id: saved.blank.id } })).packSizeLabel).toBe('');
      await expect(service.confirmMasterRecord({ action: 'MATCH_EXISTING' as any, drugId: saved.other.id, item: lines[1] }, branchId)).rejects.toMatchObject({ response: { code: 'PURCHASE_PRODUCT_MISMATCH' } });
      await expect(service.confirmMasterRecord({ action: 'MATCH_EXISTING' as any, drugId: saved.kind.id, item: lines[3] }, branchId)).resolves.toMatchObject({ drug: { id: saved.kind.id } });
      expect(await prisma.drug.count({ where: { branchId, name: { in: ['Rega Np Serum', 'Anaboom Pro Serum', 'Kind Serum', 'Maker Serum'] } } })).toBe(4);
    } finally {
      await prisma.drug.deleteMany({ where: { id: { in: Object.values(saved).map(drug => drug.id) } } });
    }
  });

  it('lets the kind-only path reclassify a saved product that has no recorded kind, changing nothing else (#370, #371, #374)', async () => {
    const make = (name: string, data: Record<string, unknown> = {}) => prisma.drug.create({ data: { branchId, name, manufacturerName: 'Oaknet', packSizeLabel: '30 Gm', price: 100, ...data } });
    const open = await make('Cosglo New Cream');
    const noted = await make('Noted Category Cream', { category: 'Skin care', dosageForm: 'Cream' });
    const closed = {
      completeMedicine: await make('Complete Cream', { composition1: 'Urea', category: 'Skin care', dosageForm: 'Cream', strength: '10%' }),
      prescription: await make('Prescription Cream', { requiresPrescription: true }),
      otherSystem: await make('Herbal Cream', { type: 'ayurveda' }),
      recordedKind: await make('Recorded Cream', { type: 'cosmetic', category: 'Cosmetic' }),
    };
    const ids = [open, noted, ...Object.values(closed)].map(drug => drug.id);
    const row = (id: string) => prisma.drug.findUniqueOrThrow({ where: { id } });
    const audits = () => prisma.auditLog.findMany({ where: { entityId: { in: ids }, action: 'KIND_SET' } });
    try {
      const line = { ...draft.items[0], productName: 'Cosglo New Cream', manufacturer: 'Oaknet', packSize: '30 Gm', packUnitType: 'Tube' };
      const resolution = async () => (await service.suggestMasterMatches([line], branchId)).matches[0].catalogueResolution;
      expect(await resolution()).toMatchObject({ state: 'incomplete', product: { canSetKind: true } });

      const result = await service.setProductKind(open.id, 'COSMETIC', branchId, userId);
      expect(result).toMatchObject({ productKind: 'COSMETIC', catalogIssues: [], canSetKind: false });
      expect(await row(open.id)).toEqual({ ...open, type: 'cosmetic', category: 'Cosmetic', updatedAt: expect.any(Date) });
      expect(await resolution()).toMatchObject({ state: 'ready' });
      expect(await audits()).toEqual([expect.objectContaining({ entityId: open.id, userId,
        oldValues: JSON.stringify({ branchId, type: 'allopathy', category: null }),
        newValues: JSON.stringify({ branchId, type: 'cosmetic', category: 'Cosmetic' }) })]);

      const saved = await row(open.id);
      await expect(service.setProductKind(open.id, 'COSMETIC', branchId, userId)).resolves.toMatchObject({ productKind: 'COSMETIC' });
      expect(await row(open.id)).toEqual(saved);
      expect(await audits()).toHaveLength(1);
      await expect(service.setProductKind(open.id, 'CONSUMABLE', branchId, userId)).rejects.toMatchObject({ status: 403 });

      await service.setProductKind(noted.id, 'CONSUMABLE', branchId, userId);
      expect(await row(noted.id)).toEqual({ ...noted, type: 'consumable', updatedAt: expect.any(Date) });

      for (const drug of Object.values(closed)) {
        await expect(service.setProductKind(drug.id, 'CONSUMABLE', branchId, userId)).rejects.toMatchObject({ status: 403 });
        expect(await row(drug.id)).toEqual(drug);
      }
      await expect(service.setProductKind(open.id, 'COSMETIC', 'other-branch', userId)).rejects.toMatchObject({ status: 404 });
      expect(await audits()).toHaveLength(2);
    } finally {
      await prisma.auditLog.deleteMany({ where: { entityId: { in: ids } } });
      await prisma.drug.deleteMany({ where: { id: { in: ids } } });
    }
  });

  it('keeps the kind closed once the saved product records a composition (#370, #374)', async () => {
    const make = (name: string, data: Record<string, unknown>) => prisma.drug.create({ data: { branchId, name, manufacturerName: 'Oaknet', packSizeLabel: '30 Gm', price: 100, ...data } });
    const strengthOnly = await make('Tyrodin Cream', { composition1: 'Kojic acid', category: 'Skin care', dosageForm: 'Cream' });
    const secondIngredient = await make('Second Ingredient Cream', { composition2: 'Urea' });
    const placeholders = await Promise.all(['  ', '-', 'NA', 'N/A'].map((composition1, index) => make(`Placeholder Cream ${index}`, { composition1 })));
    const ids = [strengthOnly, secondIngredient, ...placeholders].map(drug => drug.id);
    try {
      const match = async (productName: string) => (await service.suggestMasterMatches(
        [{ ...draft.items[0], productName, manufacturer: 'Oaknet', packSize: '30 Gm', packUnitType: 'Tube' }], branchId)).matches[0];
      for (const drug of [strengthOnly, secondIngredient]) {
        const found = await match(drug.name);
        expect(found.catalogueResolution).toMatchObject({ state: 'incomplete', product: { canSetKind: false } });
        expect(found.candidates.find(candidate => candidate.drug.id === drug.id)?.drug.canSetKind).toBe(false);
        await expect(service.setProductKind(drug.id, 'COSMETIC', branchId, userId)).rejects.toMatchObject({ status: 403 });
        expect(await prisma.drug.findUniqueOrThrow({ where: { id: drug.id } })).toEqual(drug);
      }
      for (const drug of placeholders) {
        expect((await match(drug.name)).catalogueResolution).toMatchObject({ product: { canSetKind: true } });
        await expect(service.setProductKind(drug.id, 'COSMETIC', branchId, userId)).resolves.toMatchObject({ productKind: 'COSMETIC' });
      }
    } finally {
      await prisma.auditLog.deleteMany({ where: { entityId: { in: ids } } });
      await prisma.drug.deleteMany({ where: { id: { in: ids } } });
    }
  });

  it('keeps the kind closed while stock on hand is recorded as prescription-only or controlled', async () => {
    const make = (name: string) => prisma.drug.create({ data: { branchId, name, manufacturerName: 'Oaknet', packSizeLabel: '30 Gm', price: 100 } });
    const stock = (drugId: string, data: { requiresPrescription?: boolean; isControlled?: boolean; currentStock?: number; heldStock?: number }) =>
      prisma.inventoryItem.create({ data: { branchId, name: 'Flagged batch', type: 'MEDICINE', costPrice: 1, sellingPrice: 1, unit: 'TUBES', drugs: { connect: { id: drugId } }, ...data } });
    const prescription = await make('Stocked Prescription Cream');
    const controlled = await make('Held Controlled Cream');
    const soldOut = await make('Sold Out Cream');
    const ids = [prescription.id, controlled.id, soldOut.id];
    const batches = [
      await stock(prescription.id, { requiresPrescription: true, currentStock: 20 }),
      await stock(controlled.id, { isControlled: true, heldStock: 2 }),
      await stock(soldOut.id, { requiresPrescription: true }),
    ];
    try {
      const match = async (productName: string) => (await service.suggestMasterMatches(
        [{ ...draft.items[0], productName, manufacturer: 'Oaknet', packSize: '30 Gm', packUnitType: 'Tube' }], branchId)).matches[0];
      for (const drug of [prescription, controlled]) {
        const found = await match(drug.name);
        expect(found.catalogueResolution).toMatchObject({ state: 'incomplete', product: { canSetKind: false } });
        expect(found.candidates.find(candidate => candidate.drug.id === drug.id)?.drug.canSetKind).toBe(false);
        const confirmed = await service.confirmMasterRecord({ action: 'MATCH_EXISTING' as any, drugId: drug.id,
          item: { ...draft.items[0], productName: drug.name, manufacturer: 'Oaknet', packSize: '30 Gm', packUnitType: 'Tube', mrp: 0 } }, branchId, userId);
        expect(confirmed.drug.canSetKind).toBe(false);
        await expect(service.setProductKind(drug.id, 'COSMETIC', branchId, userId)).rejects.toMatchObject({ status: 403, message: expect.stringContaining('prescription-only or controlled') });
        expect(await prisma.drug.findUniqueOrThrow({ where: { id: drug.id } })).toEqual(drug);
      }
      expect((await match(soldOut.name)).catalogueResolution).toMatchObject({ product: { canSetKind: true } });
      await expect(service.setProductKind(soldOut.id, 'COSMETIC', branchId, userId)).resolves.toMatchObject({ productKind: 'COSMETIC' });
    } finally {
      await prisma.auditLog.deleteMany({ where: { entityId: { in: ids } } });
      await prisma.inventoryItem.deleteMany({ where: { id: { in: batches.map(batch => batch.id) } } });
      await prisma.drug.deleteMany({ where: { id: { in: ids } } });
    }
  });

  it('records the bill pack on a saved product with none only when the bill is saved, as a pack that reads like the bill pack (#316, #318)', async () => {
    const product = await prisma.drug.create({ data: { branchId, name: 'Gm Cream Np', manufacturerName: 'Rega Pharma', packSizeLabel: '', price: 120, type: 'cosmetic', category: 'Skin care' } });
    const packOnProduct = async () => (await prisma.drug.findUniqueOrThrow({ where: { id: product.id } })).packSizeLabel;
    const state = async (line: any) => (await service.suggestMasterMatches([line], branchId)).matches[0].catalogueResolution.state;
    try {
      const bill = { ...draft.items[0], productName: 'GM CREAM NP', manufacturer: '', packSize: '20', packUnitType: 'GM', mrp: 120 };
      expect(await state(bill)).toBe('missing');
      const confirmed = await service.confirmMasterRecord({ action: 'MATCH_EXISTING' as any, drugId: product.id, item: bill }, branchId, userId, true);
      const line = { ...bill, ...confirmed.linePatch };
      expect(line).toMatchObject({ productName: 'Gm Cream Np', manufacturer: 'Rega Pharma', packSize: '20', recordPackOnProduct: product.id });
      expect(await packOnProduct()).toBe('');
      expect(await state(line)).toBe('ready');
      expect(await state({ ...line, recordPackOnProduct: undefined })).toBe('missing');

      const saved = { ...draft, items: [line] };
      await expect(service.createDraft(saved, branchId, userId, false, undefined, false)).rejects.toMatchObject({ status: 403 });
      expect(await packOnProduct()).toBe('');
      await service.createDraft({ ...draft, invoiceNumber: 'taken', items: [{ ...draft.items[0], batchNumber: 'other' }] }, branchId, userId);
      await expect(service.createDraft({ ...saved, invoiceNumber: 'taken' }, branchId, userId, false, undefined, true)).rejects.toBeDefined();
      expect(await packOnProduct()).toBe('');

      const created = await service.createDraft(saved, branchId, userId, false, undefined, true);
      expect(created.items).toHaveLength(1);
      expect(await packOnProduct()).toBe('20 GM');
      expect(await state({ ...line, recordPackOnProduct: undefined })).toBe('ready');
      await expect((service as any).resolvePurchaseLineDrug(prisma, { ...created.items[0], lineNumber: 1 }, branchId)).resolves.toMatchObject({ id: product.id });
      expect(await prisma.auditLog.count({ where: { entity: 'PurchaseProductMatch', entityId: product.id, action: 'PACK_RECORDED' } })).toBe(1);
    } finally {
      await prisma.drug.deleteMany({ where: { id: product.id } });
    }
  });

  it('still matches a saved name with a micro sign, a sharp s or a no-break space when the invoice prints the same text, as before', async () => {
    const make = (name: string) => prisma.drug.create({ data: { branchId, name, manufacturerName: 'Sidac Pharma', packSizeLabel: '100 g', price: 120,
      composition1: 'Urea', category: 'Skin care', dosageForm: 'Cream', strength: '10%' } });
    const names = ['Folic Acid 400µg Tablet', 'Thyronorm 25 µg Tab', 'Straße Soap', 'Beta Care Cream'];
    const saved = await Promise.all(names.map(make));
    const spaced = await make('Max Rich Yu Cream');
    const wide = await make('Aqua Pure　Gel');
    try {
      const line = (productName: string, manufacturer = '') => ({ ...draft.items[0], productName, manufacturer, packSize: '100 G', packUnitType: 'Tube', hsnCode: '33049930', mrp: 120 });
      const lines = [...names.map(name => line(name)), line('FOLIC ACID 400µG TABLET'), line('Beta Care Cream'), line('MAXRICH YU CREAM'), line('Folic Acid 400mcg Tablet'), line('AQUAPURE GEL')];
      const { matches } = await service.suggestMasterMatches(lines, branchId);
      expect(matches.map(match => match.catalogueResolution.state)).toEqual(['ready', 'ready', 'ready', 'ready', 'ready', 'ready', 'ready', 'missing', 'ready']);
      expect(matches.slice(0, 4).map(match => match.catalogueResolution.product?.id)).toEqual(saved.map(drug => drug.id));
      expect(matches[6].catalogueResolution).toMatchObject({ product: { id: spaced.id } });
      expect(matches[8].catalogueResolution).toMatchObject({ product: { id: wide.id } });
      for (const [index, drug] of saved.entries()) {
        await expect((service as any).resolvePurchaseLineDrug(prisma, { ...lines[index], lineNumber: index + 1 }, branchId)).resolves.toMatchObject({ id: drug.id });
      }
      const enriched = await (service as any).enrichKnownProducts({ items: names.map(name => line(name)) }, branchId);
      expect(enriched.items.map((item: any) => item.manufacturer)).toEqual(names.map(() => 'Sidac Pharma'));
    } finally {
      await prisma.drug.deleteMany({ where: { id: { in: [...saved, spaced, wide].map(drug => drug.id) } } });
    }
  });

  it('automatically commits a manufacturer-free product and rejects ambiguous or conflicting product identities', async () => {
    const name = `Manufacturer optional ${randomUUID()}`;
    const product = await service.confirmMasterRecord({ action: 'CREATE_NEW' as any,
      catalog: { productKind: 'COSMETIC' },
      item: { ...draft.items[0], productName: name, manufacturer: undefined },
    }, branchId);
    expect(product.drug.manufacturerName).toBe('');
    draft.items[0].productName = name;
    delete draft.items[0].manufacturer;
    const result = await service.importFromDocument(upload, branchId, userId, '2026-01-02', [], true);
    expect(result.automation.status).toBe('STOCK_COMMITTED');

    const second = await prisma.drug.create({ data: { branchId, name, manufacturerName: 'Another Pharma',
      packSizeLabel: '20g', price: 150, composition1: 'Synthetic', category: 'Topical', dosageForm: 'Cream', strength: '1%',
    } });
    draft.invoiceNumber = randomUUID();
    draft.items[0].batchNumber = randomUUID();
    const ambiguous = await service.createDraft(draft, branchId, userId);
    const rejected = await service.processInvoice(ambiguous.id, branchId, userId);
    expect(rejected.automation.status).toBe('SAVED_FOR_REVIEW');
    expect(rejected.automation.issues.join(' ')).toContain('multiple active product master records');
    expect(await prisma.inventoryItem.count({ where: { batchNumber: draft.items[0].batchNumber } })).toBe(0);

    // An explicitly supplied manufacturer must still match, never be ignored.
    draft.invoiceNumber = randomUUID();
    draft.items[0].manufacturer = 'Conflicting Pharma';
    const conflicting = await service.createDraft(draft, branchId, userId);
    expect((await service.processInvoice(conflicting.id, branchId, userId)).automation.status).toBe('SAVED_FOR_REVIEW');
    expect(await prisma.inventoryItem.count({ where: { batchNumber: draft.items[0].batchNumber } })).toBe(0);
    await prisma.drug.delete({ where: { id: second.id } });
  });

  it('persists invoice details and stock once, including duplicate uploads and concurrent retries', async () => {
    const result = await service.importFromDocument(upload, branchId, userId, '2026-01-02', [], true);
    expect(result.automation.status).toBe('STOCK_COMMITTED');
    expect(result.invoice.documents).toHaveLength(1);
    const original = await service.getOriginalDocument(result.invoice.documents[0].id, branchId);
    expect(Buffer.from(original.data)).toEqual(upload.buffer);
    expect(original.purchaseInvoiceId).toBe(result.invoice.id);
    expect(JSON.stringify(result.invoice.documents)).not.toContain('data');
    const saved = await prisma.pharmacyPurchaseInvoice.findUniqueOrThrow({ where: { id: result.invoice.id }, include: { items: true } });
    expect(saved.items[0]).toMatchObject({ quantityPurchased: 10, freeQuantity: 2, batchNumber: draft.items[0].batchNumber });
    const ocrCalls = jest.mocked(service.extractDocumentDraft).mock.calls.length;
    expect((await service.importFromDocument(upload, branchId, userId, '2026-01-02', [], true)).automation.status).toBe('DUPLICATE');
    expect(jest.mocked(service.extractDocumentDraft).mock.calls.length).toBe(ocrCalls);
    expect(await prisma.pharmacyPurchaseInvoiceDocument.count({ where: { purchaseInvoiceId: saved.id } })).toBe(1);
    await Promise.all([1, 2, 3].map(() => service.processInvoice(saved.id, branchId, userId)));
    expect(await prisma.stockTransaction.count({ where: { reference: result.invoice.stockCommitReference } })).toBe(1);
    expect((await prisma.inventoryItem.findFirstOrThrow({ where: { batchNumber: draft.items[0].batchNumber } })).currentStock).toBe(12);
  });

  it('serializes different invoices for the same batch without losing or duplicating received stock', async () => {
    const first = await service.createDraft(draft, branchId, userId);
    const second = await service.createDraft({ ...draft, invoiceNumber: randomUUID() }, branchId, userId);
    const outcomes = await Promise.all([first, second].map((invoice) => service.processInvoice(invoice.id, branchId, userId)));
    expect(outcomes.map((result) => result.automation.status)).toEqual(['STOCK_COMMITTED', 'STOCK_COMMITTED']);
    const batches = await prisma.inventoryItem.findMany({ where: { batchNumber: draft.items[0].batchNumber } });
    expect(batches).toHaveLength(1);
    expect(batches[0].currentStock).toBe(24);
  });

  describe('a product received under different spellings of one stock unit', () => {
    const post = async (productName: string, packUnitType: string, batchNumber: string, packSize = '60 ML') => {
      const invoice = await service.createDraft({ ...draft, invoiceNumber: randomUUID(), items: [{
        ...draft.items[0], productName, manufacturer: 'Synthetic Pharma', packSize, packUnitType, batchNumber,
      }] }, branchId, userId);
      const result = await service.processInvoice(invoice.id, branchId, userId);
      expect([result.automation.status, result.automation.issues]).toEqual(['STOCK_COMMITTED', []]);
      return invoice.id;
    };
    const newDrug = (name: string, packSizeLabel: string, dosageForm: string) => prisma.drug.create({ data: { branchId, name,
      manufacturerName: 'Synthetic Pharma', packSizeLabel, price: 150, composition1: 'Synthetic', category: dosageForm, dosageForm, strength: '1%',
    } });
    const newSyrup = (name: string) => newDrug(name, '60 ML', 'Syrup');
    const batch = (batchNumber: string) => prisma.inventoryItem.findFirstOrThrow({ where: { batchNumber } });

    it.each(['SYP', 'syrup', 'Bottles', 'bottle'])('lets a Bottle-anchored prescription see a batch received as %s', async (spelling) => {
      const name = `Synthetic Syrup ${randomUUID()}`;
      await newSyrup(name);
      const [first, second] = [randomUUID(), randomUUID()];
      await post(name, 'Bottle', first);
      const invoiceId = await post(name, spelling, second);

      const resolved = await resolvePrescriptionInventory(prisma, { drugName: name, inventoryItemId: (await batch(first)).id }, branchId);
      expect(resolved!.batches.map((row: any) => [row.batchNumber, row.currentStock]).sort()).toEqual([[first, 12], [second, 12]].sort());
      expect([(await batch(first)).packUnit, (await batch(second)).packUnit]).toEqual(['Bottle', 'Bottle']);
      expect((await prisma.pharmacyPurchaseInvoiceItem.findFirstOrThrow({ where: { purchaseInvoiceId: invoiceId } })).packUnitType).toBe(spelling);
    });

    it('keeps the label of an existing batch that a later delivery spells differently', async () => {
      const name = `Synthetic Syrup ${randomUUID()}`;
      await newSyrup(name);
      const shared = randomUUID();
      await post(name, 'Bottle', shared);
      await post(name, 'syrup', shared);
      expect(await batch(shared)).toMatchObject({ unit: 'BOTTLES', packUnit: 'Bottle', currentStock: 24 });

      await prisma.inventoryItem.update({ where: { id: (await batch(shared)).id }, data: { packUnit: 'SYP' } });
      await post(name, 'Bottle', shared);
      expect(await batch(shared)).toMatchObject({ unit: 'BOTTLES', packUnit: 'SYP', currentStock: 36 });
    });

    const legacyBatch = async (name: string, packUnitType: string, packUnit: string, packSize?: string) => {
      const batchNumber = randomUUID();
      await post(name, packUnitType, batchNumber, packSize);
      await prisma.inventoryItem.update({ where: { id: (await batch(batchNumber)).id }, data: { packUnit } });
      return batchNumber;
    };
    const seenFrom = async (name: string, anchor: string) => (await resolvePrescriptionInventory(prisma,
      { drugName: name, inventoryItemId: (await batch(anchor)).id }, branchId))!.batches.map((row: any) => row.batchNumber).sort();

    it.each(['Tablet', 'Tablets'])('keeps a delivery received as %s in the same pack group as a legacy Tablet batch', async (spelling) => {
      const name = `Synthetic Tablet ${randomUUID()}`;
      await newDrug(name, '10', 'Tablet');
      const legacy = await legacyBatch(name, 'Tablet', 'Tablet', '10');
      const delivered = randomUUID();
      await post(name, spelling, delivered, '10');

      expect([(await batch(legacy)).unit, (await batch(delivered)).unit]).toEqual(['PIECES', 'PIECES']);
      expect((await batch(delivered)).packUnit).toBe('Tablet');
      expect(await seenFrom(name, legacy)).toEqual([legacy, delivered].sort());
    });

    it('keeps a Bottle delivery in the same pack group as a legacy SYP batch', async () => {
      const name = `Synthetic Syrup ${randomUUID()}`;
      await newSyrup(name);
      const legacy = await legacyBatch(name, 'Bottle', 'SYP');
      const delivered = randomUUID();
      await post(name, 'Bottle', delivered);

      expect((await batch(delivered)).packUnit).toBe('SYP');
      expect(await seenFrom(name, legacy)).toEqual([legacy, delivered].sort());
    });

    it('labels the first batch of a product with the table label', async () => {
      const name = `Synthetic Syrup ${randomUUID()}`;
      await newSyrup(name);
      const first = randomUUID();
      await post(name, 'SYP', first);
      expect(await batch(first)).toMatchObject({ unit: 'BOTTLES', packUnit: 'Bottle' });
    });

    it('keeps a delivery visible to a prescription saved against a legacy batch that has since been archived', async () => {
      const name = `Synthetic Tablet ${randomUUID()}`;
      await newDrug(name, '10', 'Tablet');
      const legacy = await legacyBatch(name, 'Tablet', 'Tablet', '10');
      await prisma.inventoryItem.update({ where: { id: (await batch(legacy)).id }, data: { status: 'INACTIVE' } });
      const delivered = randomUUID();
      await post(name, 'Tablet', delivered, '10');

      expect((await batch(delivered)).packUnit).toBe('Tablet');
      expect(await seenFrom(name, legacy)).toEqual([delivered]);
    });
  });

  describe('a stock unit is a strip or one single unit, whatever its container is called (#403)', () => {
    const PACK = '60 ML';
    const newProduct = async (packSize = PACK) => {
      const name = `Synthetic Lotion ${randomUUID()}`;
      await prisma.drug.create({ data: { branchId, name, manufacturerName: 'Synthetic Pharma', packSizeLabel: packSize, price: 150,
        composition1: 'Synthetic', category: 'Topical', dosageForm: 'Lotion', strength: '1%' } });
      return name;
    };
    const bill = (productName: string, packUnitType: string, batchNumber: string, packSize = PACK) => service.createDraft({ ...draft, invoiceNumber: randomUUID(),
      items: [{ ...draft.items[0], productName, manufacturer: 'Synthetic Pharma', packSize, packUnitType, batchNumber }] }, branchId, userId);
    const review = (invoice: { id: string; updatedAt: Date }) =>
      service.markReviewed(invoice.id, { expectedUpdatedAt: invoice.updatedAt.toISOString() }, branchId, userId);
    const post = async (productName: string, packUnitType: string, batchNumber: string, packSize = PACK) => {
      const invoice = await bill(productName, packUnitType, batchNumber, packSize);
      await review(invoice);
      expect((await service.commitStock(invoice.id, branchId, userId)).status).toBe('STOCK_COMMITTED');
    };
    const batches = (batchNumber: string) => prisma.inventoryItem.findMany({ where: { batchNumber },
      select: { id: true, unit: true, packSize: true, packUnit: true, currentStock: true } });

    it.each(['Bottle', 'Bottle/Tube', 'Tube', 'Piece', 'Vial'])('adds a bill line counted as %s to the batch already saved as Pack', async (spelling) => {
      const [name, batchNumber] = [await newProduct(), randomUUID()];
      await post(name, 'Pack', batchNumber);
      await post(name, spelling, batchNumber);
      expect(await batches(batchNumber)).toEqual([expect.objectContaining({ unit: 'PACKS', packUnit: 'Pack', currentStock: 24 })]);
    });

    it.each([['Bottle', 'BOTTLES'], ['Tube', 'TUBES'], ['Piece', 'PIECES']])('adds a Pack line to the batch already saved as %s', async (saved, unit) => {
      const [name, batchNumber] = [await newProduct(), randomUUID()];
      await post(name, saved, batchNumber);
      await post(name, 'Pack', batchNumber);
      expect(await batches(batchNumber)).toEqual([expect.objectContaining({ unit, packUnit: saved, currentStock: 24 })]);
    });

    it.each([['Strip', 'Bottle', 'Strip', 'Bottle/Tube'], ['Pack', 'Strip', 'Bottle/Tube', 'Strip']])(
      'still stops a batch saved as %s from receiving a %s line, and leaves its stock alone', async (saved, incoming, counted, says) => {
        const [name, batchNumber] = [await newProduct(), randomUUID()];
        await post(name, saved, batchNumber);
        await expect(review(await bill(name, incoming, batchNumber))).rejects.toThrow(`already in stock counted as ${counted}, but this line says ${says}.`);
        expect(await batches(batchNumber)).toEqual([expect.objectContaining({ currentStock: 12 })]);
      });

    it('counts a new batch the way its product is already stocked, so the counter still sees one product', async () => {
      const [name, first, second, strips] = [await newProduct(), randomUUID(), randomUUID(), randomUUID()];
      await post(name, 'Pack', first);
      await post(name, 'Bottle', second);
      await post(name, 'Strip', strips);

      expect(await batches(second)).toEqual([expect.objectContaining({ unit: 'PACKS', packUnit: 'Pack' })]);
      expect(await batches(strips)).toEqual([expect.objectContaining({ unit: 'STRIPS', packUnit: 'Strip' })]);
      const resolved = await resolvePrescriptionInventory(prisma, { drugName: name, inventoryItemId: (await batches(first))[0].id }, branchId);
      expect(resolved!.batches.map((row: any) => row.batchNumber).sort()).toEqual([first, second].sort());
    });

    it('does not borrow the unit of a batch that holds a different number of pieces', async () => {
      const [name, first, second] = [await newProduct(), randomUUID(), randomUUID()];
      await post(name, 'Box', first);
      await prisma.inventoryItem.updateMany({ where: { batchNumber: first }, data: { packSize: 10 } });
      await post(name, 'Bottle', second);
      expect(await batches(second)).toEqual([expect.objectContaining({ unit: 'BOTTLES', packUnit: 'Bottle' })]);
    });

    it.each(['1x10 tablets', '10 tablets'])('keeps a Pack of %s as a Pack beside a batch counted in loose pieces, so a pack is not counted as one dose', async (pack) => {
      const [name, first, second] = [await newProduct(pack), randomUUID(), randomUUID()];
      await post(name, 'Piece', first, pack);
      await post(name, 'Pack', second, pack);
      expect(await batches(second)).toEqual([expect.objectContaining({ unit: 'PACKS', packSize: 10, packUnit: 'Pack' })]);
    });

    it.each(['Pack', 'Vial'].flatMap((saved) => ['10 tablets', '40 mg', '1x1', "10's", '100 ml'].map((pack) => [saved, pack])))(
      'keeps a Bottle/Tube restock of a %s product of %s one product at the counter', async (saved, pack) => {
        const [name, first, second] = [await newProduct(pack), randomUUID(), randomUUID()];
        await post(name, saved, first, pack);
        const [before] = await batches(first);
        await post(name, 'Bottle', second, pack);

        expect(await batches(first)).toEqual([before]);
        expect(await batches(second)).toEqual([expect.objectContaining({ unit: before.unit, packSize: before.packSize, packUnit: before.packUnit })]);
        for (const prescribed of [{ drugName: name }, { drugName: name, inventoryItemId: before.id }]) {
          const resolved = await resolvePrescriptionInventory(prisma, prescribed, branchId);
          expect(resolved?.batches.map((row: any) => row.batchNumber).sort()).toEqual([first, second].sort());
        }
      });

    // Loose pieces are counted below the pack, so borrowing them would count a whole pack as one dose.
    it.each(['1x10 tablets', '10 tablets', "10's"])('does not count a Bottle/Tube pack of %s as one loose piece', async (pack) => {
      const [name, first, second] = [await newProduct(pack), randomUUID(), randomUUID()];
      await post(name, 'Piece', first, pack);
      await post(name, 'Bottle', second, pack);
      expect(await batches(second)).toEqual([expect.objectContaining({ unit: 'BOTTLES', packUnit: 'Bottle' })]);
    });

    it.each(['1x1', '100 ml', '40 mg'])('counts a Bottle/Tube pack of %s as the pieces it is already stocked in', async (pack) => {
      const [name, first, second] = [await newProduct(pack), randomUUID(), randomUUID()];
      await post(name, 'Piece', first, pack);
      await post(name, 'Bottle', second, pack);
      expect(await batches(second)).toEqual([expect.objectContaining({ unit: 'PIECES', packUnit: 'Piece' })]);
    });

    const repack = (name: string, packSizeLabel: string) => prisma.drug.updateMany({ where: { branchId, name }, data: { packSizeLabel } });
    const stock = async (batchNumber: string) => (await batches(batchNumber)).map((row) => row.currentStock);

    it.each([
      ['Box', '10 vials', 'Vial', '10 vials', 'this line says Vial'],
      ['Pack', '10 tablets', 'Piece', '10 tablets', 'this line says Piece'],
      ['Box', '10 vials', 'Vial', '1 vial', 'this line\'s pack is "1 vial"'],
      ['Box', '10 vials', 'Bottle', '1x15gm', 'this line\'s pack is "1x15gm"'],
      ['Pack', '10 tablets', 'Bottle', '15 tablets', 'this line\'s pack is "15 tablets"'],
      ['Strip', '10 tablets', 'Strip', '15 tablets', 'this line\'s pack is "15 tablets"'],
    ])('does not add to a %s batch of %s from a %s line of %s, which holds another number of doses', async (saved, pack, incoming, otherPack, says) => {
      const [name, batchNumber] = [await newProduct(pack), randomUUID()];
      await post(name, saved, batchNumber, pack);
      await repack(name, otherPack);
      await expect(review(await bill(name, incoming, batchNumber, otherPack))).rejects.toThrow(says);
      expect(await stock(batchNumber)).toEqual([12]);
    });

    it.each([
      ['Box', '10 vials', 'Bottle', '10 vials'],
      ['Box', '10 vials', 'Pack', '10 vials'],
      ['Box', '1 vial', 'Vial', '1 vial'],
      ['Strip', '10 tablets', 'Strip', '1x10'],
    ])('still adds to a %s batch of %s from a %s line of %s', async (saved, pack, incoming, otherPack) => {
      const [name, batchNumber] = [await newProduct(pack), randomUUID()];
      await post(name, saved, batchNumber, pack);
      await post(name, incoming, batchNumber, otherPack);
      expect(await stock(batchNumber)).toEqual([24]);
    });

    it('stops at posting a reviewed line whose batch was since stocked in packs of several', async () => {
      const [name, batchNumber] = [await newProduct('10 vials'), randomUUID()];
      const loose = await bill(name, 'Vial', batchNumber, '10 vials');
      await review(loose);
      await post(name, 'Box', batchNumber, '10 vials');
      await expect(service.commitStock(loose.id, branchId, userId)).rejects.toThrow('batch ' + batchNumber + ' is already in stock');
      expect(await stock(batchNumber)).toEqual([12]);
    });

    it('stops at review a bill that puts one batch on a Box line and on a Vial line', async () => {
      const [name, batchNumber] = [await newProduct('10 vials'), randomUUID()];
      const line = { ...draft.items[0], productName: name, manufacturer: 'Synthetic Pharma', packSize: '10 vials', batchNumber };
      const twice = { ...draft, invoiceNumber: randomUUID(), items: [{ ...line, packUnitType: 'Box' }, { ...line, packUnitType: 'Vial' }] };
      for (const field of ['grossAmount', 'taxableAmount', 'totalCgst', 'totalSgst', 'totalGst', 'netPayable']) twice[field] = draft[field] * 2;
      await expect(review(await service.createDraft(twice, branchId, userId))).rejects.toMatchObject({
        response: { issues: [expect.objectContaining({ lineNumber: 2, message: expect.stringContaining('on line 1') })] },
      });
      expect(await stock(batchNumber)).toEqual([]);
    });

    it('counts a restock like the inactive batch it replaces, so a prescription linked to that batch finds it', async () => {
      const [name, first, second] = [await newProduct(), randomUUID(), randomUUID()];
      await post(name, 'Tube', first);
      await prisma.inventoryItem.updateMany({ where: { batchNumber: first }, data: { status: 'INACTIVE' } });
      await post(name, 'Bottle/Tube', second);
      expect(await batches(second)).toEqual([expect.objectContaining({ unit: 'TUBES', packUnit: 'Tube' })]);
      const resolved = await resolvePrescriptionInventory(prisma, { drugName: name, inventoryItemId: (await batches(first))[0].id }, branchId);
      expect(resolved!.batches.map((row: any) => row.batchNumber)).toEqual([second]);
    });

    it.each(['1X60ML', '1*60ML', '1 x 60 ml', '60 ML', '60ml'])('adds a Bottle/Tube line of %s to the Pack batch saved from 60 ML', async (pack) => {
      const [name, batchNumber] = [await newProduct(), randomUUID()];
      await post(name, 'Pack', batchNumber);
      await repack(name, pack);
      await post(name, 'Bottle/Tube', batchNumber, pack);
      expect(await stock(batchNumber)).toEqual([24]);
    });

    it.each(['1X30GM', '30GM', '30 g'])('adds a Bottle/Tube line of %s to the Pack batch saved from 30GM', async (pack) => {
      const [name, batchNumber] = [await newProduct('30GM'), randomUUID()];
      await post(name, 'Pack', batchNumber, '30GM');
      await repack(name, pack);
      await post(name, 'Bottle/Tube', batchNumber, pack);
      expect(await stock(batchNumber)).toEqual([24]);
    });

    it.each(['Bottle/Tube', 'Pack'].flatMap((unit) => ['2X60ML', '1X100ML'].map((pack) => [unit, pack])))(
      'does not add to a Pack batch of 60 ML from a %s line of %s', async (unit, pack) => {
        const [name, batchNumber] = [await newProduct(), randomUUID()];
        await post(name, 'Pack', batchNumber);
        await repack(name, pack);
        await expect(review(await bill(name, unit, batchNumber, pack))).rejects.toThrow(`this line's pack is "${pack}"`);
        expect(await stock(batchNumber)).toEqual([12]);
      });

    // A batch keeps one number. The data below is what earlier code saved, set directly.
    const records = (batchNumber: string, packSize: number | null) => prisma.inventoryItem.updateMany({ where: { batchNumber }, data: { packSize } });

    it.each([[null, '60ML'], [null, '1X60ML'], [1, '60ML'], [1, '1X60ML'], [1, '40 mg']])(
      'adds to a Pack batch that records %s from a line of %s, which names no other count', async (saved, pack) => {
        const [name, batchNumber] = [await newProduct(pack), randomUUID()];
        await post(name, 'Pack', batchNumber, pack);
        await records(batchNumber, saved);
        await post(name, 'Pack', batchNumber, pack);
        await post(name, 'Bottle/Tube', batchNumber, pack);
        expect(await stock(batchNumber)).toEqual([36]);
      });

    it.each(['10 tablets', '10x2ml'])('does not add a Pack line of %s to a Pack batch that records one thing', async (pack) => {
      const [name, batchNumber] = [await newProduct('1'), randomUUID()];
      await post(name, 'Pack', batchNumber, '1');
      await repack(name, pack);
      await expect(review(await bill(name, 'Pack', batchNumber, pack))).rejects.toThrow('with a pack size of 1');
      expect(await stock(batchNumber)).toEqual([12]);
    });

    it.each(['10x2ml', '2ml', '10 vials'])('does not add a Vial line of %s to a Box batch that records no count', async (pack) => {
      const [name, batchNumber] = [await newProduct('10x2ml'), randomUUID()];
      await post(name, 'Box', batchNumber, '10x2ml');
      await repack(name, pack);
      await expect(review(await bill(name, 'Vial', batchNumber, pack))).rejects.toThrow('this line says Vial, a single item');
      expect(await stock(batchNumber)).toEqual([12]);
    });

    it.each(['Box', 'Pack', 'Bottle/Tube'])('adds a %s line of 10x2ml to a Box batch that records no count', async (unit) => {
      const [name, batchNumber] = [await newProduct('10x2ml'), randomUUID()];
      await post(name, 'Box', batchNumber, '10x2ml');
      await post(name, unit, batchNumber, '10x2ml');
      expect(await stock(batchNumber)).toEqual([24]);
    });

    it.each(['10x2ml', '10 vials'])('does not add a Vial line of %s to a Pack batch that records no count', async (pack) => {
      const [name, batchNumber] = [await newProduct(pack), randomUUID()];
      await post(name, 'Pack', batchNumber, pack);
      await records(batchNumber, null);
      await expect(review(await bill(name, 'Vial', batchNumber, pack))).rejects.toThrow('this line says Vial, a single item');
      expect(await stock(batchNumber)).toEqual([12]);
    });

    it('adds a Vial line of one 60 ml item to a Pack batch that records no count', async () => {
      const [name, batchNumber] = [await newProduct('1X60ML'), randomUUID()];
      await post(name, 'Pack', batchNumber, '1X60ML');
      await records(batchNumber, null);
      await post(name, 'Vial', batchNumber, '1X60ML');
      expect(await stock(batchNumber)).toEqual([24]);
    });

    it('stops at review a bill that puts one batch of 10x2ml on a Box line and on a Vial line', async () => {
      const [name, batchNumber] = [await newProduct('10x2ml'), randomUUID()];
      const line = { ...draft.items[0], productName: name, manufacturer: 'Synthetic Pharma', packSize: '10x2ml', batchNumber };
      const twice = { ...draft, invoiceNumber: randomUUID(), items: [{ ...line, packUnitType: 'Box' }, { ...line, packUnitType: 'Vial' }] };
      for (const field of ['grossAmount', 'taxableAmount', 'totalCgst', 'totalSgst', 'totalGst', 'netPayable']) twice[field] = draft[field] * 2;
      await expect(review(await service.createDraft(twice, branchId, userId))).rejects.toThrow('on line 1');
      expect(await stock(batchNumber)).toEqual([]);
    });

    it.each([10, 500])('adds a strip line of 500MG 10TAB to a strip batch that records %s', async (saved) => {
      const [name, batchNumber] = [await newProduct('10 tablets'), randomUUID()];
      await post(name, 'Strip', batchNumber, '10 tablets');
      await records(batchNumber, saved);
      await repack(name, '500MG 10TAB');
      await post(name, 'Strip', batchNumber, '500MG 10TAB');
      expect(await stock(batchNumber)).toEqual([24]);
    });

    it.each([['Strip', '500MG 10TAB', 10], ['Pack', '1X60ML', 60], ['Bottle/Tube', '1*30GM', 30]])(
      'records a new %s batch from %s with a pack size of %s', async (unit, pack, size) => {
        const [name, batchNumber] = [await newProduct(pack), randomUUID()];
        await post(name, unit, batchNumber, pack);
        expect(await batches(batchNumber)).toEqual([expect.objectContaining({ packSize: size })]);
      });

    it.each(['1X60ML', '1*60ML', '1 x 60 ml'])('joins a %s Bottle/Tube restock to the product stocked as Pack 60 ML', async (pack) => {
      const [name, first, second] = [await newProduct(), randomUUID(), randomUUID()];
      await post(name, 'Pack', first);
      await repack(name, pack);
      await post(name, 'Bottle/Tube', second, pack);
      expect(await batches(second)).toEqual([expect.objectContaining({ unit: 'PACKS', packSize: 60, packUnit: 'Pack' })]);
      const resolved = await resolvePrescriptionInventory(prisma, { drugName: name, inventoryItemId: (await batches(first))[0].id }, branchId);
      expect(resolved!.batches.map((row: any) => row.batchNumber).sort()).toEqual([first, second].sort());
    });

    it.each([['Bottle', 'BOTTLES', 1], ['Pack', 'PACKS', null]])(
      'still joins a 1X60ML restock to a %s batch saved as %s with a pack size of %s', async (saved, unit, size) => {
        const [name, first, second] = [await newProduct('1X60ML'), randomUUID(), randomUUID()];
        await post(name, saved, first, '1X60ML');
        await records(first, size);
        await post(name, 'Bottle/Tube', second, '1X60ML');
        expect(await batches(second)).toEqual([expect.objectContaining({ unit, packSize: size })]);
      });

    it('bills a Bottle line against an inward challan of a batch saved as Pack', async () => {
      const [name, batchNumber] = [await newProduct(), randomUUID()];
      await post(name, 'Pack', batchNumber);
      const [{ id: inventoryId }] = await batches(batchNumber);
      const receipt = await prisma.inventoryWorkflowDocument.create({ data: { branchId, kind: 'INWARD_CHALLAN', status: 'POSTED',
        reference: randomUUID(), requestKey: randomUUID(), createdBy: userId, supplierGstin: draft.distributorGstin,
        payload: { lines: [{ id: randomUUID(), inventoryId, name, batchNumber, quantity: 10, freeQuantity: 2 }] } } });
      const invoice = await service.createDraft({ ...draft, invoiceNumber: randomUUID(), workflowReceiptId: receipt.id,
        items: [{ ...draft.items[0], productName: name, manufacturer: 'Synthetic Pharma', packSize: PACK, packUnitType: 'Bottle', batchNumber }] }, branchId, userId);
      await review(invoice);
      expect((await service.commitStock(invoice.id, branchId, userId)).status).toBe('STOCK_COMMITTED');
      expect(await batches(batchNumber)).toEqual([expect.objectContaining({ unit: 'PACKS', currentStock: 12 })]);
    });
  });

  it('rolls back review and inventory writes if the stock transaction fails', async () => {
    const result = await service.importFromDocument(upload, branchId, 'missing-synthetic-user', '2026-01-02');
    expect(result.automation.status).toBe('SAVED_FOR_REVIEW');
    const saved = await prisma.pharmacyPurchaseInvoice.findUniqueOrThrow({ where: { id: result.invoice.id } });
    expect(saved.status).toBe('DRAFT');
    expect(saved.stockCommittedAt).toBeNull();
    expect(await prisma.inventoryItem.count({ where: { batchNumber: draft.items[0].batchNumber } })).toBe(0);
  });

  it('retains exact PDF bytes after OCR failure, then links the upload on a corrected manual save', async () => {
    const buffer = Buffer.from('%PDF-1.7\n% synthetic original with all pages preserved\n%%EOF\n');
    const pdf = { buffer, size: buffer.length, mimetype: 'application/pdf', originalname: 'supplier-original.pdf' } as Express.Multer.File;
    jest.mocked(service.extractDocumentDraft).mockRejectedValueOnce(new ServiceUnavailableException('Synthetic OCR failure'));
    let error: any;
    try { await service.importFromDocument(pdf, branchId, userId); } catch (caught) { error = caught; }
    expect(error.getStatus()).toBe(503);
    const source = error.getResponse().sourceDocument;
    expect(source.fileName).toBe('supplier-original.pdf');
    expect(source.data).toBeUndefined();
    expect((await service.listUnlinkedDocuments(branchId)).map((document) => document.id)).toContain(source.id);
    expect(Buffer.from((await service.getOriginalDocument(source.id, branchId)).data)).toEqual(buffer);
    await expect(service.getOriginalDocument(source.id, 'another-branch')).rejects.toThrow('Original invoice document not found');
    const invoice = await service.createDraft({ ...draft, sourceDocumentId: source.id }, branchId, userId);
    expect(invoice.documents[0].id).toBe(source.id);
    expect((await service.listUnlinkedDocuments(branchId)).map((document) => document.id)).not.toContain(source.id);
  });

  it('rolls back invoice writes if the requested original belongs to another invoice or branch', async () => {
    const original = await service.archiveOriginal(upload, branchId, userId);
    const first = await service.createDraft({ ...draft, sourceDocumentId: original.id }, branchId, userId);
    const invoiceNumber = randomUUID();
    const error = await service.createDraft({ ...draft, invoiceNumber, sourceDocumentId: original.id }, branchId, userId, true).catch(e => e);
    expect(error.getResponse()).toMatchObject({ code: 'PURCHASE_SOURCE_ALREADY_LINKED', existingInvoiceId: first.id,
      existingInvoice: { id: first.id, invoiceNumber: first.invoiceNumber, status: 'DRAFT' } });
    expect(await prisma.pharmacyPurchaseInvoice.count({ where: { invoiceNumber } })).toBe(0);
    const editable = await service.createDraft({ ...draft, invoiceNumber }, branchId, userId);
    const before = await service.findOne(editable.id, branchId);
    const auditsBefore = await prisma.auditLog.count({ where: { entityId: editable.id } });
    await expect(service.updateDraft(editable.id, { ...draft, expectedUpdatedAt: editable.updatedAt.toISOString(), invoiceNumber, sourceDocumentId: original.id, handwrittenNotes: 'Rejected correction' }, branchId, userId, true)).rejects.toThrow('already attached');
    expect(await service.findOne(editable.id, branchId)).toEqual(before);
    expect(await prisma.auditLog.count({ where: { entityId: editable.id } })).toBe(auditsBefore);
    const otherBranch = await prisma.branch.create({ data: { name: 'Synthetic other branch', address: 'Synthetic' } });
    await expect(service.createDraft({ ...draft, sourceDocumentId: original.id }, otherBranch.id, userId)).rejects.toThrow('unavailable');
    expect(await prisma.pharmacyPurchaseInvoice.count({ where: { branchId: otherBranch.id } })).toBe(0);
    expect((await service.getOriginalDocument(original.id, branchId)).purchaseInvoiceId).toBe(first.id);
  });

  it('keeps a second distinct scan of a duplicate invoice without replacing the first or adding stock twice', async () => {
    const first = await service.importFromDocument(upload, branchId, userId, '2026-01-02', [], true);
    const alternate = Buffer.concat([upload.buffer, Buffer.from('synthetic second scan')]);
    const duplicate = await service.importFromDocument({ ...upload, buffer: alternate, size: alternate.length }, branchId, userId, '2026-01-02', [], true);
    expect(duplicate.automation.status).toBe('DUPLICATE');
    expect(duplicate.invoice.documents).toHaveLength(1);
    expect((await service.getOriginalDocument(duplicate.sourceDocument.id, branchId)).purchaseInvoiceId).toBeNull();
    expect(Buffer.from((await service.getOriginalDocument(first.sourceDocument.id, branchId)).data)).toEqual(upload.buffer);
    expect(await prisma.stockTransaction.count({ where: { reference: first.invoice.stockCommitReference } })).toBe(1);
  });

  it('rejects disguised executable content before archiving or invoking OCR', async () => {
    const buffer = Buffer.from('<html><script>alert(1)</script></html>');
    const count = await prisma.pharmacyPurchaseInvoiceDocument.count();
    const calls = jest.mocked(service.extractDocumentDraft).mock.calls.length;
    await expect(service.importFromDocument({ buffer, size: buffer.length, mimetype: 'image/jpeg', originalname: 'fake.jpg' } as Express.Multer.File, branchId, userId)).rejects.toThrow('valid photo or PDF');
    expect(await prisma.pharmacyPurchaseInvoiceDocument.count()).toBe(count);
    expect(jest.mocked(service.extractDocumentDraft).mock.calls.length).toBe(calls);
  });

  it('stores exceptions without stock and never processes another branch invoice', async () => {
    draft.items[0].ocrConfidence = 0.97;
    const result = await service.importFromDocument(upload, branchId, userId, '2026-01-02', [], true);
    expect(result.automation.status).toBe('SAVED_FOR_REVIEW');
    const saved = await prisma.pharmacyPurchaseInvoice.findUniqueOrThrow({ where: { id: result.invoice.id } });
    expect(saved.reconciliationIssues).toContain('98%');
    expect(await prisma.inventoryItem.count({ where: { batchNumber: draft.items[0].batchNumber } })).toBe(0);
    await expect(service.processInvoice(saved.id, 'another-branch', userId)).rejects.toThrow('Purchase invoice not found');
  });
  it('rejects an incomplete draft atomically while retaining originals and blocks stale or posted rejection', async () => {
    draft.ocrFlags = ['document_completeness_unconfirmed'];
    const original = await service.archiveOriginal(upload, branchId, userId);
    draft.sourceDocumentId = original.id;
    const saved = await service.createDraft(draft, branchId, userId);
    await expect(service.rejectUnpostedInvoice(saved.id, branchId, userId, '2000-01-01', 'Incomplete pages')).rejects.toThrow('changed');
    const rejected = await service.rejectUnpostedInvoice(saved.id, branchId, userId, saved.updatedAt.toISOString(), 'Incomplete pages');
    expect(rejected.status).toBe('CANCELLED');
    expect(rejected.items).toHaveLength(1);
    expect(rejected.documents[0].id).toBe(original.id);
    expect(await prisma.auditLog.findFirst({ where: { entityId: saved.id, action: 'REJECTED' } })).toMatchObject({ userId });
    expect((await service.processInvoice(saved.id, branchId, userId)).automation.status).toBe('SAVED_FOR_REVIEW');
    const posted = await prisma.pharmacyPurchaseInvoice.findFirstOrThrow({ where: { branchId, status: 'STOCK_COMMITTED' } });
    await expect(service.rejectUnpostedInvoice(posted.id, branchId, userId, posted.updatedAt.toISOString(), 'Not allowed')).rejects.toThrow('Posted stock');
  });

  it('durably resolves extraction failure without an invoice and retains the original', async () => {
    jest.mocked(service.extractDocumentDraft).mockRejectedValueOnce(new ServiceUnavailableException('Synthetic OCR unavailable'));
    const id = randomUUID();
    const result = await service.importWithRecovery([upload], id, branchId, userId, '2026-01-02', true);
    expect(result.importAttempt.outcome).toBe('NO_STOCK_WRITTEN');
    expect((result.importAttempt as any).retained.sourceDocument.id).toBeTruthy();
    expect(await service.resolveImportAttempt(id, branchId, userId)).toMatchObject({ outcome: 'NO_STOCK_WRITTEN', invoiceId: null });
    expect(await prisma.pharmacyPurchaseInvoice.findFirst({ where: { branchId, invoiceNumber: draft.invoiceNumber } })).toBeNull();
  });

  it('retains every uploaded page identity when assembled-document extraction fails', async () => {
    const buffer = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'blue' } }).png().toBuffer();
    const second = { buffer, size: buffer.length, mimetype: 'image/png', originalname: 'second-page.png' } as Express.Multer.File;
    jest.mocked(service.extractDocumentDraft).mockRejectedValueOnce(new ServiceUnavailableException('Synthetic OCR unavailable'));
    const result = await service.importWithRecovery([upload, second], randomUUID(), branchId, userId, '2026-01-02', true);
    expect(result.importAttempt.outcome).toBe('NO_STOCK_WRITTEN');
    const retained = (result.importAttempt as any).retained;
    expect(retained.sourceDocument.mimeType).toBe('application/pdf');
    expect(retained.sourceDocuments).toHaveLength(2);
    expect(new Set(retained.sourceDocuments.map((document: any) => document.id)).size).toBe(2);
    for (const document of retained.sourceDocuments) expect((await service.getOriginalDocument(document.id, branchId)).purchaseInvoiceId).toBeNull();
  });

  it('recovers a legacy import from its exact retained original without repeating intake', async () => {
    const source = await service.archiveOriginal(upload, branchId, userId);
    const invoice = await service.createDraft({ ...draft, sourceDocumentId: source.id }, branchId, userId, true);
    const id = randomUUID();
    const input = { legacy: true, sourceDocumentIds: [source.id], reason: 'Lost legacy response' };
    expect(await service.recoverUnlinkedImport(id, branchId, userId, input)).toMatchObject({ outcome: 'DRAFT_SAVED', invoiceId: invoice.id });
    expect(await service.recoverUnlinkedImport(id, branchId, userId, input)).toMatchObject({ outcome: 'DRAFT_SAVED', invoiceId: invoice.id });
    expect(await prisma.pharmacyPurchaseInvoice.count({ where: { branchId, invoiceNumber: draft.invoiceNumber } })).toBe(1);
  });

  it('rejects an unlinked legacy retry durably and blocks both old workers and new source reuse', async () => {
    const source = await service.archiveOriginal(upload, branchId, userId);
    const id = randomUUID();
    const input = { legacy: true, sourceDocumentIds: [source.id], reason: 'Unknown legacy outcome' };
    expect(await service.recoverUnlinkedImport(id, branchId, userId, input)).toMatchObject({ outcome: 'RETRY_REJECTED', stockOutcome: 'UNVERIFIED' });
    expect(await service.resolveImportAttempt(id, branchId, userId)).toMatchObject({ outcome: 'RETRY_REJECTED', stockOutcome: 'UNVERIFIED' });
    await service.recoverUnlinkedImport(id, branchId, userId, input);
    expect(await prisma.auditLog.count({ where: { entityId: id, action: 'RETRY_REJECTED' } })).toBe(1);
    await expect(prisma.pharmacyPurchaseInvoice.create({ data: (service as any).draftData(draft, branchId, userId) })).rejects.toThrow('predates durable recovery');
    await expect(service.createDraft({ ...draft, sourceDocumentId: source.id }, branchId, userId, true)).rejects.toThrow('rejected uncertain import');
    expect(await prisma.pharmacyPurchaseInvoice.count({ where: { branchId, invoiceNumber: draft.invoiceNumber } })).toBe(0);
    expect(await prisma.pharmacyPurchaseInvoiceDocument.findUnique({ where: { id: source.id } })).not.toBeNull();
  });

  it('provides safe retry rejection without inventing evidence when a legacy session has no retained identity', async () => {
    expect(await service.recoverUnlinkedImport(randomUUID(), branchId, userId, { legacy: true, reason: 'No retained identity in old session' }))
      .toMatchObject({ outcome: 'RETRY_REJECTED', stockOutcome: 'UNVERIFIED', invoiceId: null });
  });

  it('preserves a pre-migration orphan identity and rejects further intake without claiming no stock', async () => {
    const original = await service.archiveOriginal(upload, branchId, userId);
    const historicalStock = await prisma.inventoryItem.create({ data: { branchId, name: 'Historical orphan stock',
      batchNumber: randomUUID(), currentStock: 17, costPrice: 1, sellingPrice: 2, mrp: 2, type: 'MEDICINE', unit: 'PIECES' } });
    const historicalReceipt = await prisma.stockTransaction.create({ data: { branchId, itemId: historicalStock.id, userId,
      type: 'PURCHASE', quantity: 17, quantityDelta: 17, unitPrice: 1, totalAmount: 17, reference: orphanInvoiceId } });
    await prisma.pharmacyPurchaseImportAttempt.update({ where: { id: orphanAttemptId }, data: { result: { sourceDocumentIds: [original.id] } } });
    expect(await service.resolveImportAttempt(orphanAttemptId, branchId, userId)).toMatchObject({ outcome: 'UNKNOWN', invoiceId: orphanInvoiceId });
    expect(await service.recoverUnlinkedImport(orphanAttemptId, branchId, userId, { legacy: false, reason: 'Linked invoice missing' }))
      .toMatchObject({ outcome: 'RETRY_REJECTED', invoiceId: orphanInvoiceId, stockOutcome: 'UNVERIFIED' });
    const row = await prisma.pharmacyPurchaseImportAttempt.findUniqueOrThrow({ where: { id: orphanAttemptId } });
    expect(row.purchaseInvoiceId).toBe(orphanInvoiceId);
    expect(row.status).toBe('RETRY_REJECTED');
    expect((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: historicalStock.id } })).currentStock).toBe(17);
    expect(await prisma.stockTransaction.findUniqueOrThrow({ where: { id: historicalReceipt.id } })).toEqual(historicalReceipt);
    await expect(service.createDraft({ ...draft, sourceDocumentId: original.id }, branchId, userId, true)).rejects.toThrow('rejected uncertain import');
  });

  it('serializes legacy recovery with invoice creation and resumes the winning saved identity', async () => {
    const source = await service.archiveOriginal(upload, branchId, userId);
    let release!: () => void, ready!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { ready = resolve; });
    const originalAudit = (service as any).purchaseAudit.bind(service);
    const audit = jest.spyOn(service as any, 'purchaseAudit').mockImplementation(async (...args: any[]) => {
      if (args[4] === 'CREATED') { ready(); await gate; }
      return originalAudit(...args);
    });
    const saving = service.createDraft({ ...draft, sourceDocumentId: source.id }, branchId, userId, true);
    await started;
    const recovering = service.recoverUnlinkedImport(randomUUID(), branchId, userId,
      { legacy: true, sourceDocumentIds: [source.id], reason: 'Concurrent recovery' });
    release();
    const [invoice, outcome] = await Promise.all([saving, recovering]);
    expect(outcome).toMatchObject({ outcome: 'DRAFT_SAVED', invoiceId: invoice.id });
    audit.mockRestore();
  });

  it('blocks an in-flight current worker when legacy rejection wins before source binding', async () => {
    let release!: () => void, ready!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { ready = resolve; });
    jest.mocked(service.extractDocumentDraft).mockImplementationOnce(async () => { ready(); await gate; return { draft } as any; });
    const working = service.importWithRecovery([upload], randomUUID(), branchId, userId, '2026-01-02', true);
    await started;
    const original = await prisma.pharmacyPurchaseInvoiceDocument.findFirstOrThrow({ where: { branchId, sha256: createHash('sha256').update(upload.buffer).digest('hex') } });
    expect(await service.recoverUnlinkedImport(randomUUID(), branchId, userId,
      { legacy: true, sourceDocumentIds: [original.id], reason: 'Uncertain source must not be received again' })).toMatchObject({ outcome: 'RETRY_REJECTED' });
    release();
    const result = await working;
    expect(result.importAttempt.outcome).toBe('NO_STOCK_WRITTEN');
    expect(await prisma.pharmacyPurchaseInvoice.count({ where: { branchId, invoiceNumber: draft.invoiceNumber } })).toBe(0);
  });

  it('prevents future orphan links and deletion of bound invoices', async () => {
    await expect(prisma.pharmacyPurchaseImportAttempt.create({ data: { id: randomUUID(), branchId, userId, status: 'INVOICE_SAVED', purchaseInvoiceId: 'absent' } })).rejects.toThrow();
    const invoice = await service.createDraft(draft, branchId, userId, true);
    await prisma.pharmacyPurchaseImportAttempt.create({ data: { id: randomUUID(), branchId, userId, status: 'INVOICE_SAVED', purchaseInvoiceId: invoice.id } });
    await expect(prisma.pharmacyPurchaseInvoice.delete({ where: { id: invoice.id } })).rejects.toThrow();
    await expect(prisma.pharmacyPurchaseInvoice.update({ where: { id: invoice.id }, data: { stockCommittedAt: new Date(), status: 'STOCK_COMMITTED' } })).rejects.toThrow('predates durable recovery');
    // A legacy posted row can lack its timestamp; accounting-only changes are not new stock admission.
    await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT set_config('app.purchase_recovery_protocol', '2', true)`;
      await tx.pharmacyPurchaseInvoice.update({ where: { id: invoice.id }, data: { status: 'STOCK_COMMITTED' } });
    });
    expect((await prisma.pharmacyPurchaseInvoice.update({ where: { id: invoice.id }, data: { creditApplied: 5 } })).creditApplied).toBe(5);
  });

  it('rejects foreign evidence, running attempts and replacement invoice identities', async () => {
    const id = randomUUID();
    await expect(service.recoverUnlinkedImport(id, branchId, userId, { legacy: true, sourceDocumentIds: ['foreign-document'], reason: 'Recovery' })).rejects.toThrow('not found');
    expect(await prisma.pharmacyPurchaseImportAttempt.findUnique({ where: { id } })).toBeNull();
    await prisma.pharmacyPurchaseImportAttempt.create({ data: { id, branchId, userId } });
    await expect(service.recoverUnlinkedImport(id, branchId, userId, { legacy: false, reason: 'Recovery' })).rejects.toThrow('Resolve the running');
    await expect(service.recoverUnlinkedImport(orphanAttemptId, branchId, 'foreign-actor', { legacy: false, reason: 'Recovery' })).rejects.toThrow('not found');
    const invoice = await service.createDraft(draft, branchId, userId, true);
    const bound = randomUUID();
    await prisma.pharmacyPurchaseImportAttempt.create({ data: { id: bound, branchId, userId, status: 'INVOICE_SAVED', purchaseInvoiceId: invoice.id } });
    await expect(service.recoverUnlinkedImport(bound, branchId, userId, { legacy: false, invoiceId: 'replacement', reason: 'Recovery' })).rejects.toThrow('cannot be replaced');
  });

  it('fences a request delayed before registration and rejects cross-actor resolution', async () => {
    const id = randomUUID();
    expect(await service.resolveImportAttempt(id, branchId, userId)).toMatchObject({ outcome: 'NO_STOCK_WRITTEN' });
    const calls = jest.mocked(service.extractDocumentDraft).mock.calls.length;
    expect((await service.importWithRecovery([upload], id, branchId, userId, '2026-01-02', true)).importAttempt.outcome).toBe('NO_STOCK_WRITTEN');
    expect(jest.mocked(service.extractDocumentDraft).mock.calls.length).toBe(calls);
    await expect(service.resolveImportAttempt(id, branchId, 'another-actor')).rejects.toThrow('not found');
    await expect(service.resolveImportAttempt(id, 'another-branch', userId)).rejects.toThrow('not found');
  });

  it('stops a delayed OCR worker before it can create a draft or post stock', async () => {
    let release!: () => void, ready!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { ready = resolve; });
    jest.mocked(service.extractDocumentDraft).mockImplementationOnce(async () => { ready(); await gate; return { draft } as any; });
    const id = randomUUID();
    const pending = service.importWithRecovery([upload], id, branchId, userId, '2026-01-02', true);
    await started;
    expect(await service.resolveImportAttempt(id, branchId, userId)).toMatchObject({ outcome: 'NO_STOCK_WRITTEN' });
    release();
    expect((await pending).importAttempt.outcome).toBe('NO_STOCK_WRITTEN');
    expect(await prisma.pharmacyPurchaseInvoice.findFirst({ where: { branchId, invoiceNumber: draft.invoiceNumber } })).toBeNull();
  });

  it('recovers a committed response after process restart and deduplicates concurrent retries', async () => {
    const id = randomUUID();
    const first = await service.importWithRecovery([upload], id, branchId, userId, '2026-01-02', true);
    expect(first.importAttempt.outcome).toBe('STOCK_COMMITTED');
    const restarted = new PharmacyPurchaseInvoiceService(prisma as PrismaService);
    expect(await restarted.resolveImportAttempt(id, branchId, userId)).toMatchObject({ outcome: 'STOCK_COMMITTED', invoiceId: first.importAttempt.invoiceId });
    const before = await prisma.stockTransaction.count({ where: { branchId } });
    const results = await Promise.all([1, 2, 3].map(() => restarted.importWithRecovery([upload], id, branchId, userId, '2026-01-02', true)));
    expect(results.every(result => result.importAttempt.invoiceId === first.importAttempt.invoiceId)).toBe(true);
    expect(await prisma.stockTransaction.count({ where: { branchId } })).toBe(before);
    await expect(restarted.importWithRecovery([upload], id, branchId, userId, '2026-01-03', true)).rejects.toThrow('different files');
  });

  it('binds the saved draft before processing failure and resumes that exact invoice', async () => {
    const process = jest.spyOn(service, 'processInvoice').mockRejectedValueOnce(new Error('synthetic interruption'));
    const id = randomUUID();
    const result = await service.importWithRecovery([upload], id, branchId, userId, '2026-01-02', true);
    expect(result.importAttempt.outcome).toBe('DRAFT_SAVED');
    expect(await service.resolveImportAttempt(id, branchId, userId)).toMatchObject({ outcome: 'DRAFT_SAVED', invoiceId: result.importAttempt.invoiceId });
    process.mockRestore();
    expect((await service.processInvoice(result.importAttempt.invoiceId!, branchId, userId)).automation.status).toBe('STOCK_COMMITTED');
    expect((await service.resolveImportAttempt(id, branchId, userId)).outcome).toBe('STOCK_COMMITTED');
  });

  it('serializes resolution against a draft transaction already holding the attempt fence', async () => {
    let release!: () => void, ready!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { ready = resolve; });
    const originalAudit = (service as any).purchaseAudit.bind(service);
    const audit = jest.spyOn(service as any, 'purchaseAudit').mockImplementation(async (...args: any[]) => {
      if (args[4] === 'CREATED') { ready(); await gate; }
      return originalAudit(...args);
    });
    const id = randomUUID();
    const pending = service.importWithRecovery([upload], id, branchId, userId, '2026-01-02', true);
    await started;
    const resolving = service.resolveImportAttempt(id, branchId, userId);
    release();
    const [result, outcome] = await Promise.all([pending, resolving]);
    expect(['DRAFT_SAVED', 'STOCK_COMMITTED']).toContain(outcome.outcome);
    expect(outcome.invoiceId).toBe(result.importAttempt.invoiceId);
    audit.mockRestore();
  });

  it('rejects a six-page original without running partial OCR and retains all original bytes', async () => {
    const PDFDocument = require('pdfkit');
    const pdf = new PDFDocument({ autoFirstPage: false });
    const chunks: Buffer[] = [];
    const complete = new Promise<Buffer>(resolve => { pdf.on('data', (chunk: Buffer) => chunks.push(chunk)); pdf.on('end', () => resolve(Buffer.concat(chunks))); });
    for (let page = 0; page < 6; page++) pdf.addPage().text(`Synthetic page ${page + 1}`);
    pdf.end();
    const buffer = await complete;
    const real = new PharmacyPurchaseInvoiceService(prisma as PrismaService);
    const extraction = jest.spyOn(real as any, 'extractPurchaseInvoiceJson');
    const pixel = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } }).png().toBuffer();
    jest.spyOn(real as any, 'openOcrPdf').mockResolvedValue(Array(6).fill(pixel));
    const result = await real.importWithRecovery([{ buffer, size: buffer.length, mimetype: 'application/pdf', originalname: 'six-pages.pdf' } as Express.Multer.File], randomUUID(), branchId, userId, '2026-01-02', true);
    expect(result.importAttempt).toMatchObject({ outcome: 'NO_STOCK_WRITTEN', message: expect.stringContaining('6 pages') });
    expect(extraction).not.toHaveBeenCalled();
    const retained = await real.getOriginalDocument((result.importAttempt as any).retained.sourceDocument.id, branchId);
    expect(Buffer.from(retained.data)).toEqual(buffer);
  });


});
