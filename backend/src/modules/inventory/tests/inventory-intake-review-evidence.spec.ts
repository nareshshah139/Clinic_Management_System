import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { InventoryWorkspaceService } from '../inventory-workspace.service';
import { InventoryWorkflowController } from '../inventory-workflow.controller';

const actor = { id: 'u1', branchId: 'clinic' } as any;
const sidecar = (over: Record<string, any> = {}) => ({
  id: 'd1', branchId: 'clinic', requestKey: 'review:inv1', invoiceId: 'inv1', version: 3,
  payload: { version: 1, revision: '2026-12-01T10:00:00.000Z', rows: [] }, channel: 'MANUAL', ...over,
});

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
        drafts.filter((d) => d.branchId === where.branchId && (where.invoiceId !== null || d.invoiceId === null))),
      create: jest.fn(), update: jest.fn(),
    },
  };
  const workflow: any = { permissions: async () => new Set(permissions), transaction: jest.fn() };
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

  it('refuses a user without purchase read permission and reads nothing', async () => {
    const { service, prisma } = build(['inventory:po:create', 'inventory:item:read'], [sidecar()]);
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
