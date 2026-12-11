import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { InventoryWorkspaceService } from '../inventory-workspace.service';
import { InventoryWorkflowController } from '../inventory-workflow.controller';

const actor = { id: 'u1', branchId: 'clinic' } as any;
const sidecar = (over: Record<string, any> = {}) => ({
  id: 'd1', branchId: 'clinic', requestKey: 'review:inv1', invoiceId: 'inv1', version: 3,
  payload: { version: 1, revision: '2026-12-01T10:00:00.000Z', rows: [] }, channel: 'MANUAL', ...over,
});

const users = [{ id: 'u1', firstName: 'Ravi', lastName: 'Kumar' }, { id: 'u-asha', firstName: 'Asha', lastName: 'Rao' }];

function build(permissions: string[], drafts: any[] = [], invoices: any[] = [{ id: 'inv1', branchId: 'clinic' }]) {
  const prisma: any = {
    pharmacyPurchaseInvoice: {
      findFirst: jest.fn(async ({ where }: any) => invoices.find((i) => i.id === where.id && i.branchId === where.branchId) ?? null),
    },
    inventoryIntakeDraft: {
      findUnique: jest.fn(async ({ where }: any) => {
        const k = where.branchId_requestKey;
        return drafts.find((d) => d.branchId === k.branchId && d.requestKey === k.requestKey) ?? null;
      }),
      findMany: jest.fn(async ({ where }: any) =>
        drafts.filter((d) => d.branchId === where.branchId && (where.invoiceId === null ? d.invoiceId === null : where.invoiceId === undefined || d.invoiceId === where.invoiceId))),
      create: jest.fn(async ({ data }: any) => ({ id: 'new', version: 1, ...data })),
      update: jest.fn(async ({ where, data }: any) => ({ ...drafts.find((d) => d.id === where.id), ...data })),
    },
    pharmacyPurchaseInvoiceDocument: { count: jest.fn(async () => 0) },
    user: { findMany: jest.fn(async ({ where }: any) => users.filter((u) => where.id.in.includes(u.id))) },
  };
  const workflow: any = { permissions: async () => new Set(permissions), transaction: jest.fn(async (run: any) => run(prisma)) };
  return { prisma, service: new InventoryWorkspaceService(prisma, workflow, {} as any) };
}

describe('InventoryWorkspaceService.reviewEvidence', () => {
  it('returns this branch\'s sidecar draft for the invoice', async () => {
    const draft = sidecar();
    const { service, prisma } = build(['inventory:po:read'], [draft]);
    await expect(service.reviewEvidence(actor, 'inv1')).resolves.toBe(draft);
    expect(prisma.inventoryIntakeDraft.findUnique).toHaveBeenCalledWith({
      where: { branchId_requestKey: { branchId: 'clinic', requestKey: 'review:inv1' } },
    });
  });

  it('returns null when nothing was saved for the invoice', async () => {
    const { service } = build(['inventory:po:read']);
    await expect(service.reviewEvidence(actor, 'inv1')).resolves.toBeNull();
  });

  it('lets a user who can read purchase bills but not purchase orders read the evidence', async () => {
    const draft = sidecar();
    const { service } = build(['pharmacy:purchase-invoice:read', 'pharmacy:purchase-invoice:review'], [draft]);
    await expect(service.reviewEvidence(actor, 'inv1')).resolves.toMatchObject({ id: draft.id });
  });

  it('refuses a user without purchase read permission and reads nothing', async () => {
    const { service, prisma } = build(['inventory:po:create', 'pharmacy:purchase-invoice:create', 'pharmacy:purchase-invoice:review', 'inventory:item:read'], [sidecar()]);
    await expect(service.reviewEvidence(actor, 'inv1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.pharmacyPurchaseInvoice.findFirst).not.toHaveBeenCalled();
    expect(prisma.inventoryIntakeDraft.findUnique).not.toHaveBeenCalled();
  });

  it('refuses an invoice from another branch without reading its evidence', async () => {
    const other = { id: 'inv9', branchId: 'other' };
    const { service, prisma } = build(['inventory:po:read'], [sidecar({ branchId: 'other', requestKey: 'review:inv9', invoiceId: 'inv9' })], [other]);
    await expect(service.reviewEvidence(actor, 'inv9')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.pharmacyPurchaseInvoice.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'inv9', branchId: 'clinic' } }));
    expect(prisma.inventoryIntakeDraft.findUnique).not.toHaveBeenCalled();
  });

  it('never returns another branch\'s draft even when the invoice id matches', async () => {
    const { service } = build(['inventory:po:read'], [sidecar({ branchId: 'other' })]);
    await expect(service.reviewEvidence(actor, 'inv1')).resolves.toBeNull();
  });

  it('ignores a draft under the review key that is not linked to this invoice', async () => {
    const { service } = build(['inventory:po:read'], [sidecar({ invoiceId: null })]);
    await expect(service.reviewEvidence(actor, 'inv1')).resolves.toBeNull();
  });

  it('writes nothing', async () => {
    const { service, prisma } = build(['inventory:po:read'], [sidecar()]);
    await service.reviewEvidence(actor, 'inv1');
    expect(prisma.inventoryIntakeDraft.create).not.toHaveBeenCalled();
    expect(prisma.inventoryIntakeDraft.update).not.toHaveBeenCalled();
  });
});

describe('saved intake list', () => {
  it('lists only unlinked drafts, so review sidecars never appear as unfinished intakes', async () => {
    const open = sidecar({ id: 'open', requestKey: 'scan-1', invoiceId: null });
    const { service, prisma } = build(['inventory:po:read'], [open, sidecar()]);
    const rows: any = await service.intake(actor);
    expect(rows.map((r: any) => r.id)).toEqual(['open']);
    expect(prisma.inventoryIntakeDraft.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { branchId: 'clinic', invoiceId: null } }),
    );
  });
});

describe('saving under the review key', () => {
  it.each([
    ['without an invoice', { requestKey: 'review:inv1' }],
    ['for a different invoice', { requestKey: 'review:inv1', invoiceId: 'inv2' }],
    ['named for an undefined invoice and sent with none', { requestKey: 'review:undefined' }],
    ['with no invoice in the key and an empty invoice id', { requestKey: 'review:', invoiceId: '' }],
    ['with an invoice id that is not a string', { requestKey: 'review:[object Object]', invoiceId: {} }],
  ])('refuses a review key %s, so it can never appear as an unfinished intake', async (_label, input) => {
    const { service, prisma } = build(['inventory:po:create'], [], [{ id: 'inv1', branchId: 'clinic' }, { id: 'inv2', branchId: 'clinic' }]);
    await expect(service.intake(actor, { ...input, payload: {}, documentIds: [] })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.inventoryIntakeDraft.create).not.toHaveBeenCalled();
    expect(prisma.inventoryIntakeDraft.update).not.toHaveBeenCalled();
  });
});

describe('GET intake/review/:invoiceId', () => {
  const reader = { id: 'u1', branchId: 'clinic' };
  const route = (drafts: any[]) => {
    const { service } = build(['inventory:po:read'], drafts);
    const none = {} as never;
    const controller = new InventoryWorkflowController(
      none,
      none,
      service,
      none,
      none,
      none,
      none,
      none,
    );
    return (id: string) => controller.intakeReview({ user: reader }, id);
  };

  it('answers a JSON object even when nothing was saved, so the client can tell no record from a failed read', async () => {
    await expect(route([])('inv1')).resolves.toEqual({ record: null });
  });

  it('answers the saved record with its version, which the next write must send', async () => {
    const { record } = await route([sidecar()])('inv1');
    expect(record?.version).toBe(3);
    expect(record?.payload).toEqual(sidecar().payload);
  });
});

describe('who verified each row', () => {
  const base = { productName: 'Testcream a', batchNumber: 'TB-a' };
  const row = (key: any, verified: any, values: any = base) => ({ key, base: values, verified });
  const at = '2026-12-10T10:00:00.000Z';
  const record = (rows: any[]) => ({ version: 1, revision: '2026-12-10T09:00:00.000Z', rows });
  const stored = (prisma: any) => (prisma.inventoryIntakeDraft.create.mock.calls[0] ?? prisma.inventoryIntakeDraft.update.mock.calls[0])[0].data.payload;

  it('stamps the signed-in user on a new verification and ignores a verifier the client claims', async () => {
    const { service, prisma } = build(['inventory:po:create']);
    await service.intake(actor, { requestKey: 'review:inv1', invoiceId: 'inv1', documentIds: [], payload: record([
      row('header', { crop: false, at, by: { id: 'u-asha', name: 'Asha Rao' } }),
      row(0, null),
    ]) });
    expect(stored(prisma).rows).toEqual([row('header', { crop: false, at, by: { id: 'u1' } }), row(0, null)]);
  });

  it('keeps the earlier verifier of a verification already stored for this record, whatever order its values come back in', async () => {
    const earlier = sidecar({ payload: record([row('header', { crop: true, at, by: { id: 'u-asha' } }, { batchNumber: 'TB-a', productName: 'Testcream a' })]) });
    const { service, prisma } = build(['inventory:po:create'], [earlier]);
    const later = '2026-12-10T11:00:00.000Z';
    await service.intake(actor, { requestKey: 'review:inv1', invoiceId: 'inv1', version: 3, documentIds: [], payload: record([
      row('header', { crop: true, at, by: { id: 'u-asha', name: 'Asha Rao' } }),
      row(0, { crop: false, at: later }),
      row(1, { crop: false, at: later, by: { id: 'u-asha' } }),
    ]) });
    expect(stored(prisma).rows.map((r: any) => r.verified.by)).toEqual([{ id: 'u-asha' }, { id: 'u1' }, { id: 'u1' }]);
  });

  it('keeps the verifier an ordinary draft linked to the invoice already stored, so saving the bill does not claim it', async () => {
    const draft = sidecar({ id: 'scan', requestKey: 'scan-1', invoiceId: 'inv1', payload: { header: {}, evidence: record([row('header', { crop: false, at, by: { id: 'u-asha' } })]) } });
    const { service, prisma } = build(['inventory:po:create'], [draft]);
    await service.intake(actor, { requestKey: 'review:inv1', invoiceId: 'inv1', documentIds: [], payload: record([row('header', { crop: false, at, by: { id: 'u-asha' } })]) });
    expect(stored(prisma).rows[0].verified.by).toEqual({ id: 'u-asha' });
  });

  it('stamps the evidence inside an ordinary draft the same way and leaves the rest of it as sent', async () => {
    const { service, prisma } = build(['inventory:po:create']);
    const payload = { header: { invoiceNumber: 'SYN-1' }, evidence: record([row('header', { crop: false, at, by: { id: 'u-asha' } })]) };
    await service.intake(actor, { requestKey: 'scan-1', documentIds: [], payload });
    expect(stored(prisma)).toEqual({ header: { invoiceNumber: 'SYN-1' }, evidence: record([row('header', { crop: false, at, by: { id: 'u1' } })]) });
  });

  it('names each verifier when evidence is read back, and leaves an unknown user unnamed', async () => {
    const saved = sidecar({ payload: record([row('header', { crop: false, at, by: { id: 'u-asha' } }), row(0, { crop: false, at, by: { id: 'u-gone' } }), row(1, null)]) });
    const { service } = build(['inventory:po:read'], [saved]);
    const read: any = await service.reviewEvidence(actor, 'inv1');
    expect(read.payload.rows.map((r: any) => r.verified?.by ?? null)).toEqual([{ id: 'u-asha', name: 'Asha Rao' }, { id: 'u-gone' }, null]);
    const open = sidecar({ id: 'open', requestKey: 'scan-1', invoiceId: null, payload: { evidence: record([row('header', { crop: false, at, by: { id: 'u1' } })]) } });
    const list: any = await build(['inventory:po:read'], [open]).service.intake(actor);
    expect(list[0].payload.evidence.rows[0].verified.by).toEqual({ id: 'u1', name: 'Ravi Kumar' });
  });
});
