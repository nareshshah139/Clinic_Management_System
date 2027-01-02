import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PrismaService } from '../../../shared/database/prisma.service';
import { JwtAuthGuard } from '../../../shared/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/guards/permissions.guard';
import { RolesGuard } from '../../../shared/guards/roles.guard';
import { PharmacyPurchaseInvoiceController } from '../pharmacy-purchase-invoice.controller';
import { PharmacyPurchaseInvoiceService } from '../pharmacy-purchase-invoice.service';

describe('Automatic intake HTTP permissions', () => {
  let app: INestApplication;
  let permissions: string[];
  let role: string;
  const required = ['create', 'review', 'commit-stock'].map((action) => `pharmacy:purchase-invoice:${action}`);
  const service = { recoverDelegatedImport: jest.fn().mockResolvedValue({ outcome: 'NO_STOCK_WRITTEN', invoiceId: null }), recoverUnlinkedImport: jest.fn().mockResolvedValue({ outcome: 'RETRY_REJECTED' }), capabilities:jest.fn().mockResolvedValue({read:true}), getSourceMap:jest.fn().mockResolvedValue({sourceMap:null}), locateDocumentSources:jest.fn().mockResolvedValue({version:1}), getDocumentPreview:jest.fn().mockResolvedValue(Buffer.from('image')), updateProductCatalog: jest.fn().mockResolvedValue({ id: 'product-1' }), setProductKind: jest.fn().mockResolvedValue({ id: 'product-1' }), savePurchaseSupplier: jest.fn().mockResolvedValue({ id: 'supplier-1' }), importWithRecovery: jest.fn().mockResolvedValue({}), resolveImportAttempt: jest.fn().mockResolvedValue({ outcome: 'NO_STOCK_WRITTEN' }), processInvoice: jest.fn().mockResolvedValue({}) };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PharmacyPurchaseInvoiceController],
      providers: [
        RolesGuard, PermissionsGuard,
        { provide: PharmacyPurchaseInvoiceService, useValue: service },
        { provide: PrismaService, useValue: {
          user: { findUnique: async () => ({ role, permissions: JSON.stringify(permissions) }) },
          role: { findFirst: async () => ({ permissions: '[]' }) },
        } },
      ],
    }).overrideGuard(JwtAuthGuard).useValue({ canActivate: () => true }).compile();
    app = module.createNestApplication();
    app.use((req: any, _res: any, next: () => void) => {
      req.user = { id: 'user-1', branchId: 'branch-1', role }; next();
    });
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
    app.useGlobalGuards(module.get(RolesGuard), module.get(PermissionsGuard));
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => { await app?.close(); });
  beforeEach(() => { role = 'RECEPTION'; permissions = [...required]; jest.clearAllMocks(); service.capabilities.mockResolvedValue({read:true}); });
  const upload = (route: 'ocr/import' | 'ocr/pages/import' = 'ocr/import') => request(app.getHttpServer()).post(`/pharmacy/purchase-invoices/${route}`)
    .field('attemptId', '12345678-1234-4234-8234-123456789abc')
    .field('goodsReceivedDate', '2026-09-12')
    .attach(route === 'ocr/import' ? 'file' : 'files', Buffer.from('synthetic'), { filename: 'test.jpg', contentType: 'image/jpeg' });

  it('requires read/create/review permission and a reason for unlinked recovery', async () => {
    const dto = { recoveryId: '12345678-1234-4234-8234-123456789abc', legacy: true, reason: 'Lost legacy response' };
    await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/ocr/recover-unlinked').send(dto).expect(403);
    permissions.push('pharmacy:purchase-invoice:read');
    await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/ocr/recover-unlinked').send({ ...dto, reason: ' ' }).expect(400);
    await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/ocr/recover-unlinked').send({ ...dto, branchId: 'foreign' }).expect(201);
    expect(service.recoverUnlinkedImport).toHaveBeenCalledWith(dto.recoveryId, 'branch-1', 'user-1', expect.objectContaining(dto));
    permissions = ['pharmacy:purchase-invoice:read', 'pharmacy:purchase-invoice:create'];
    await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/ocr/recover-unlinked').send(dto).expect(403);
  });

  it('recovers a colleague import with read/create/review access and authenticated audit identity', async () => {
    permissions = ['inventory:po:read', 'inventory:po:create', 'inventory:po:update'];
    const dto = { attemptId: '12345678-1234-4234-8234-123456789abc', originalActorId: 'original-operator', reason: 'Recover the interrupted colleague import', sourceDocumentIds: ['source-1'] };
    const response = await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/ocr/recover-delegated')
      .send({ ...dto, branchId: 'foreign', userId: 'impersonated-user' }).expect(201);
    expect(response.body).toEqual({ outcome: 'NO_STOCK_WRITTEN', invoiceId: null });
    expect(service.recoverDelegatedImport).toHaveBeenCalledWith({ branchId: 'branch-1', userId: 'user-1' }, dto);
  });

  it.each(['read', 'create', 'review'])('denies delegated recovery without purchase %s permission', async missing => {
    permissions = ['read', 'create', 'review'].filter(value => value !== missing).map(value => `pharmacy:purchase-invoice:${value}`);
    await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/ocr/recover-delegated')
      .send({ attemptId: '12345678-1234-4234-8234-123456789abc', reason: 'Restore interrupted work' }).expect(403);
    expect(service.recoverDelegatedImport).not.toHaveBeenCalled();
  });

  it.each([
    { attemptId: 'not-a-uuid', reason: 'Recover' },
    { attemptId: '12345678-1234-4234-8234-123456789abc', reason: ' ' },
    { attemptId: '12345678-1234-4234-8234-123456789abc', reason: 'Recover', sourceDocumentIds: [''] },
    { attemptId: '12345678-1234-4234-8234-123456789abc', reason: 'Recover', originalActorId: '' },
  ])('rejects malformed delegated recovery input before mutation (%j)', async dto => {
    permissions = ['inventory:po:read', 'inventory:po:create', 'inventory:po:update'];
    await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/ocr/recover-delegated').send(dto).expect(400);
    expect(service.recoverDelegatedImport).not.toHaveBeenCalled();
  });

  it('requires an attempt ID before automatic import and scopes recovery to the authenticated actor', async () => {
    await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/ocr/import')
      .attach('file', Buffer.from('synthetic'), { filename: 'test.jpg', contentType: 'image/jpeg' }).expect(400);
    expect(service.importWithRecovery).not.toHaveBeenCalled();
    const id = '12345678-1234-4234-8234-123456789abc';
    await request(app.getHttpServer()).post(`/pharmacy/purchase-invoices/ocr/import-attempts/${id}/resolve`)
      .send({ branchId: 'foreign', userId: 'foreign' }).expect(201);
    expect(service.resolveImportAttempt).toHaveBeenCalledWith(id, 'branch-1', 'user-1');
    permissions = [];
    await request(app.getHttpServer()).post(`/pharmacy/purchase-invoices/ocr/import-attempts/${id}/resolve`).send({}).expect(403);
  });

  it('allows source viewing with read permission and uses only the authenticated branch',async()=>{
    role='RECEPTION';permissions=['inventory:po:read'];
    await request(app.getHttpServer()).get('/pharmacy/purchase-invoices/documents/doc/source-map?branchId=other').expect(200);
    await request(app.getHttpServer()).get('/pharmacy/purchase-invoices/documents/doc/pages/2').expect('Cache-Control','private, no-store').expect('Content-Type',/image\/jpeg/).expect(200);
    expect(service.getSourceMap).toHaveBeenCalledWith('doc','branch-1');
    expect(service.getDocumentPreview).toHaveBeenCalledWith('doc',2,'branch-1');
    await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/documents/doc/source-map').send({}).expect(403);
    expect(service.locateDocumentSources).not.toHaveBeenCalled();
    permissions.push('inventory:po:create');
    await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/documents/doc/source-map').send({branchId:'other'}).expect(201);
    expect(service.locateDocumentSources).toHaveBeenCalledWith('doc','branch-1');
  });
  it('denies source images and metadata without invoice read access',async()=>{
    permissions=['inventory:po:create'];
    await request(app.getHttpServer()).get('/pharmacy/purchase-invoices/documents/doc/source-map').expect(403);
    await request(app.getHttpServer()).get('/pharmacy/purchase-invoices/documents/doc/pages/1').expect(403);
    expect(service.getSourceMap).not.toHaveBeenCalled();expect(service.getDocumentPreview).not.toHaveBeenCalled();
  });
  it('allows same-screen catalog correction only with invoice and product-edit permissions', async () => {
    role = 'RECEPTION'; permissions = ['inventory:po:create', 'pharmacy:drug:update'];
    await request(app.getHttpServer()).patch('/pharmacy/purchase-invoices/master-records/product-1')
      .send({ productKind: 'COSMETIC', branchId: 'other-branch' }).expect(200);
    expect(service.updateProductCatalog).toHaveBeenCalledWith('product-1', { productKind: 'COSMETIC' }, 'branch-1');
  });
  it.each(['inventory:po:create','pharmacy:drug:update'])('denies catalog correction without %s', async missing => {
    role = 'RECEPTION'; permissions = ['inventory:po:create', 'pharmacy:drug:update'].filter(p => p !== missing);
    await request(app.getHttpServer()).patch('/pharmacy/purchase-invoices/master-records/product-1').send({ productKind: 'COSMETIC' }).expect(403);
    expect(service.updateProductCatalog).not.toHaveBeenCalled();
  });
  it('validates the catalog kind and prescription boolean before saving', async () => {
    permissions.push('pharmacy:drug:update');
    for (const data of [{ productKind: 'GUESSED' }, { productKind: 'MEDICINE', requiresPrescription: 'false' }]) {
      await request(app.getHttpServer()).patch('/pharmacy/purchase-invoices/master-records/product-1').send(data).expect(400);
    }
    expect(service.updateProductCatalog).not.toHaveBeenCalled();
  });

  const kindPath = '/pharmacy/purchase-invoices/master-records/product-1/kind';
  it('lets Reception set the product kind without product-edit permission', async () => {
    role = 'RECEPTION'; permissions = ['inventory:po:create'];
    await request(app.getHttpServer()).patch(kindPath).send({ productKind: 'COSMETIC' }).expect(200);
    expect(service.setProductKind).toHaveBeenCalledWith('product-1', 'COSMETIC', 'branch-1', 'user-1');
    await request(app.getHttpServer()).patch('/pharmacy/purchase-invoices/master-records/product-1').send({ productKind: 'COSMETIC' }).expect(403);
    expect(service.updateProductCatalog).not.toHaveBeenCalled();
  });
  it.each([
    ['records a composition and lacks only strength', { composition1: 'Kojic acid', category: 'Skin care', dosageForm: 'Cream' }, 403],
    ['records no composition', {}, 200],
  ])('answers Reception on the kind route for a saved product that %s', async (_shape, details, status) => {
    const tx = {
      drug: { findFirst: async () => ({ id: 'product-1', type: 'allopathy', ...details }), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      inventoryItem: { findMany: async () => [] },
      auditLog: { create: jest.fn() },
    };
    const real = new PharmacyPurchaseInvoiceService({ $transaction: (work: (db: unknown) => unknown) => work(tx) } as any);
    service.setProductKind.mockImplementationOnce(real.setProductKind.bind(real));
    role = 'RECEPTION'; permissions = ['inventory:po:create'];
    await request(app.getHttpServer()).patch(kindPath).send({ productKind: 'COSMETIC' }).expect(status);
    expect(tx.drug.updateMany).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });
  it.each([
    { category: 'Cosmetic' }, { composition1: 'Ingredient' }, { dosageForm: 'Cream' }, { strength: '1%' },
    { requiresPrescription: false }, { name: 'Renamed' }, { type: 'cosmetic' }, { branchId: 'other-branch' },
  ])('refuses any other field sent with the product kind (%j)', async extra => {
    role = 'RECEPTION'; permissions = ['inventory:po:create'];
    await request(app.getHttpServer()).patch(kindPath).send({ productKind: 'COSMETIC', ...extra }).expect(400);
    expect(service.setProductKind).not.toHaveBeenCalled();
  });
  it.each([{}, { productKind: 'MEDICINE' }, { productKind: 'GUESSED' }])('accepts only a non-medicine kind (%j)', async body => {
    role = 'RECEPTION'; permissions = ['inventory:po:create'];
    await request(app.getHttpServer()).patch(kindPath).send(body).expect(400);
    expect(service.setProductKind).not.toHaveBeenCalled();
  });
  it('denies setting a product kind without purchase intake access', async () => {
    role = 'RECEPTION'; permissions = ['inventory:po:read', 'pharmacy:drug:update'];
    await request(app.getHttpServer()).patch(kindPath).send({ productKind: 'COSMETIC' }).expect(403);
    expect(service.setProductKind).not.toHaveBeenCalled();
  });

  it('allows Reception to save suppliers only with the corresponding existing permissions', async () => {
    role = 'RECEPTION';
    permissions = ['inventory:po:create', 'inventory:supplier:create'];
    await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/suppliers')
      .send({ name: ' Example Supplies ', gstNumber: '36abcde1234f1z5', verified: true, branchId: 'other-branch' }).expect(201);
    expect(service.savePurchaseSupplier).toHaveBeenCalledWith({ name: 'Example Supplies', gstNumber: '36ABCDE1234F1Z5', verified: true }, 'branch-1');
    expect(service.processInvoice).not.toHaveBeenCalled();
  });

  it.each(['inventory:po:create', 'inventory:supplier:create'])('rejects supplier saving without %s', async missing => {
    role = 'RECEPTION';
    permissions = ['inventory:po:create', 'inventory:supplier:create'].filter(permission => permission !== missing);
    await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/suppliers')
      .send({ name: 'Example Supplies', gstNumber: '36ABCDE1234F1Z5', verified: true }).expect(403);
    expect(service.savePurchaseSupplier).not.toHaveBeenCalled();
  });

  it('rejects invalid GSTIN and missing verification before calling the supplier service', async () => {
    permissions.push('inventory:supplier:create');
    for (const data of [{ name: 'Example Supplies', gstNumber: 'wrong', verified: true }, { name: 'Example Supplies', gstNumber: '36ABCDE1234F1Z5' }]) {
      await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/suppliers').send(data).expect(400);
    }
    expect(service.savePurchaseSupplier).not.toHaveBeenCalled();
  });

  it('passes the file, confirmed receipt date and authenticated identity to automatic import', async () => {
    await upload().expect(201);
    expect(service.importWithRecovery).toHaveBeenCalledWith([expect.objectContaining({ originalname: 'test.jpg' })], '12345678-1234-4234-8234-123456789abc', 'branch-1', 'user-1', '2026-09-12', true);
    await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/invoice-1/process').send({}).expect(201);
    expect(service.processInvoice).toHaveBeenCalledWith('invoice-1', 'branch-1', 'user-1');
  });

  it('forwards denied read capability without widening automatic import permissions', async () => {
    service.capabilities.mockResolvedValue({read:false});
    await upload().expect(201);
    expect(service.capabilities).toHaveBeenCalledWith({id:'user-1',branchId:'branch-1',role:'RECEPTION'});
    expect(service.importWithRecovery).toHaveBeenCalledWith([expect.objectContaining({originalname:'test.jpg'})],'12345678-1234-4234-8234-123456789abc','branch-1','user-1','2026-09-12',false);
  });

  it.each(['ocr/import', 'ocr/pages/import'] as const)('allows %s with create, review and commit-stock', async (route) => {
    await upload(route).expect(201);
    expect(service.importWithRecovery).toHaveBeenCalledTimes(1);
  });

  it.each(required.map(missing => ['ocr/pages/import', missing] as const))('denies %s without %s', async (route, missing) => {
    permissions = required.filter((permission) => permission !== missing);
    await upload(route).expect(403);
    expect(service.importWithRecovery).not.toHaveBeenCalled();
  });

  it.each(required)('requires %s in addition to the other permissions', async (missing) => {
    permissions = required.filter((permission) => permission !== missing);
    await upload().expect(403);
    await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/invoice-1/process').send({}).expect(403);
    expect(service.importWithRecovery).not.toHaveBeenCalled();
    expect(service.processInvoice).not.toHaveBeenCalled();
  });

  it('lets a pharmacist with no stored permissions import, recover and process', async () => {
    role = 'PHARMACIST';
    permissions = [];
    await upload().expect(201);
    await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/invoice-1/process').send({}).expect(201);
    await request(app.getHttpServer()).post('/pharmacy/purchase-invoices/ocr/recover-unlinked')
      .send({ recoveryId: '12345678-1234-4234-8234-123456789abc', legacy: true, reason: 'Lost legacy response' }).expect(201);
    expect(service.importWithRecovery).toHaveBeenCalledTimes(1);
    expect(service.processInvoice).toHaveBeenCalledWith('invoice-1', 'branch-1', 'user-1');
  });

  it('allows Reception with all three corresponding Inventory permissions', async () => {
    role = 'RECEPTION';
    permissions = ['inventory:po:create', 'inventory:po:update', 'inventory:transaction:create'];
    await upload().expect(201);
  });

  it.each(['inventory:po:create', 'inventory:po:update', 'inventory:transaction:create'])('still requires Reception %s', async (missing) => {
    role = 'RECEPTION';
    permissions = ['inventory:po:create', 'inventory:po:update', 'inventory:transaction:create'].filter((permission) => permission !== missing);
    await upload().expect(403);
    expect(service.importWithRecovery).not.toHaveBeenCalled();
  });
});
