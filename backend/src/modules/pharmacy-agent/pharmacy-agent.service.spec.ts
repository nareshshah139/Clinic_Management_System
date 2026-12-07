import { mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import sharp from 'sharp';
import { PharmacyAgentService } from './pharmacy-agent.service';
import { InventoryItemRequestService } from '../inventory/inventory-item-request.service';
import { xlsxBuffer } from '../../shared/testing/xlsx';
import { DrugService } from '../pharmacy/drug.service';

describe('PharmacyAgentService safety helpers', () => {
  const service = new PharmacyAgentService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  ) as any;

  beforeEach(() => {
    service.codexStatusCache = null;
  });

  it('redacts sensitive fields recursively before Codex or audit storage', () => {
    expect(
      service.redact({
        authToken: 'secret-token',
        nested: {
          password: 'secret-password',
          ok: 'visible',
        },
        rows: [{ api_key: 'secret-key', name: 'Acne gel' }],
      }),
    ).toEqual({
      authToken: '[REDACTED]',
      nested: {
        password: '[REDACTED]',
        ok: 'visible',
      },
      rows: [{ api_key: '[REDACTED]', name: 'Acne gel' }],
    });
  });

  it('records and returns a generic failure when Codex throws', async () => {
    const createMessage = jest.fn(({ data }) => Promise.resolve(data));
    const updateRun = jest.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      pharmacyAgentSession: { findFirst: jest.fn().mockResolvedValue({ id: 'session-1', status: 'ACTIVE' }) },
      pharmacyAgentMessage: { create: createMessage },
      pharmacyAgentRun: { create: jest.fn().mockResolvedValue({ id: 'run-1' }), updateMany: updateRun },
    };
    const agent = new PharmacyAgentService(
      prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
    ) as any;
    jest.spyOn(agent, 'buildBaseContext').mockResolvedValue({});
    const runCodex = jest.spyOn(agent, 'runCodexAgent').mockRejectedValue(new Error('internal Codex output'));
    const logger = jest.spyOn(agent.logger, 'error').mockImplementation(() => undefined);

    const response = await agent.sendMessage('session-1', { message: 'Check inventory' }, { id: 'user-1', branchId: 'branch-1' });

    const publicError = 'The embedded Codex run could not complete.';
    expect(runCodex).toHaveBeenCalledTimes(1);
    expect(updateRun).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'FAILED', error: publicError }),
    }));
    expect(createMessage).toHaveBeenNthCalledWith(2, { data: expect.objectContaining({
      role: 'ASSISTANT', structured: { error: publicError },
    }) });
    expect(response.message.structured).toEqual({ error: publicError });
    expect(logger.mock.calls).toEqual([['Agent run run-1 failed.']]);
  });

  it('normalizes proposal actions with required permissions', () => {
    const actions = service.normalizeProposalActions([
      {
        actionType: 'update_drug',
        targetId: 'drug-1',
        input: { price: 120 },
      },
      {
        actionType: 'adjust_stock',
        targetId: 'item-1',
        input: { itemId: 'item-1', adjustmentQuantity: 5 },
      },
    ]);

    expect(actions).toMatchObject([
      {
        actionType: 'update_drug',
        targetType: 'drug',
        targetId: 'drug-1',
        permissionRequired: 'pharmacy:drug:update',
      },
      {
        actionType: 'adjust_stock',
        targetType: 'inventory_item',
        targetId: 'item-1',
        permissionRequired: 'inventory:adjustment:create',
      },
    ]);
  });

  it('passes the saved proposal revision and approving user to purchase invoice review', async () => {
    const expectedVersion = new Date('2026-11-04T00:00:00.000Z');
    const markReviewed = jest.fn().mockResolvedValue({ status: 'REVIEWED' });
    const agent = new PharmacyAgentService(
      {} as any, {} as any, {} as any, { markReviewed } as any,
      {} as any, {} as any, {} as any, {} as any,
    );

    await agent['applyAction'](
      {
        actionType: 'review_purchase_invoice',
        targetId: 'invoice-1',
        expectedVersion,
        input: { goodsReceivedDate: '2026-11-03' },
      },
      { id: 'user-1', branchId: 'branch-1', role: 'PHARMACIST' },
    );
    expect(markReviewed).toHaveBeenCalledWith('invoice-1', {
      expectedUpdatedAt: expectedVersion.toISOString(),
      goodsReceivedDate: '2026-11-03',
    }, 'branch-1', 'user-1');
  });

  it('drops unsupported data requests before the second Codex pass', () => {
    expect(
      service.normalizeDataRequests([
        { name: 'pharmacy_dashboard' },
        { name: 'drug_catalog', params: { sortBy: 'price' } },
        { name: 'raw_sql_dump' },
      ]),
    ).toEqual([
      { name: 'pharmacy_dashboard' },
      { name: 'drug_catalog', params: { sortBy: 'price' } },
    ]);
  });

  it('does not report Codex online when authenticated with an API key', async () => {
    service.runCodexStatus = jest.fn().mockResolvedValue({
      exitCode: 0,
      output: 'Logged in using an API key - sk-proj-***',
    });

    await expect(service.getCodexStatus()).resolves.toMatchObject({
      configured: false,
    });
  });

  it('reports Codex online when authenticated with ChatGPT access token auth', async () => {
    service.runCodexStatus = jest.fn().mockResolvedValue({
      exitCode: 0,
      output: 'Logged in using an access token',
    });

    await expect(service.getCodexStatus()).resolves.toMatchObject({
      configured: true,
    });
  });

  it('caches the Codex status check briefly', async () => {
    const previousTtl = process.env.PHARMACY_AGENT_CODEX_STATUS_CACHE_MS;
    process.env.PHARMACY_AGENT_CODEX_STATUS_CACHE_MS = '60000';
    service.runCodexStatus = jest.fn().mockResolvedValue({
      exitCode: 0,
      output: 'Logged in using ChatGPT',
    });

    try {
      await service.getCodexStatus();
      await service.getCodexStatus();
    } finally {
      if (previousTtl === undefined) {
        delete process.env.PHARMACY_AGENT_CODEX_STATUS_CACHE_MS;
      } else {
        process.env.PHARMACY_AGENT_CODEX_STATUS_CACHE_MS = previousTtl;
      }
    }

    expect(service.runCodexStatus).toHaveBeenCalledTimes(1);
  });

  it('returns the drug catalog with prices and price sorting', async () => {
    const prisma = {
      drug: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'drug-1',
            name: 'Acitretin 25 mg',
            price: 480,
            manufacturerName: 'Derma Labs',
            type: 'allopathy',
            packSizeLabel: 'Strip of 10',
            composition1: 'Acitretin',
            composition2: null,
            category: 'Dermatology',
            dosageForm: 'Tablet',
            strength: '25 mg',
            barcode: null,
            sku: 'ACIT-25',
            updatedAt: new Date('2026-05-19T00:00:00.000Z'),
          },
        ]),
        count: jest.fn().mockResolvedValue(1),
      },
    };
    const catalogService = new PharmacyAgentService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    ) as any;

    const result = await catalogService.executeDataRequest(
      'drug_catalog',
      { sortBy: 'price', sortOrder: 'desc', startsWith: 'A', limit: 100 },
      'branch-1',
    );

    expect(prisma.drug.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          branchId: 'branch-1',
          name: { startsWith: 'A', mode: 'insensitive' },
        }),
        orderBy: { price: 'desc' },
        take: 100,
        select: expect.objectContaining({ name: true, price: true }),
      }),
    );
    expect(result).toMatchObject({
      total: 1,
      returned: 1,
      sortBy: 'price',
      sortOrder: 'desc',
      currency: 'INR',
      drugs: [
        {
          name: 'Acitretin 25 mg',
          price: 480,
          sku: 'ACIT-25',
        },
      ],
    });
  });

  it('reuses an empty active draft session instead of creating duplicates', async () => {
    const prisma = {
      pharmacyAgentSession: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'draft-1',
          branchId: 'branch-1',
          userId: 'user-1',
          title: 'Agentic Pharmacy',
          status: 'ACTIVE',
          createdAt: new Date('2026-05-19T00:00:00.000Z'),
          updatedAt: new Date('2026-05-19T00:00:00.000Z'),
          messages: [],
          attachments: [],
          proposals: [],
        }),
        create: jest.fn(),
      },
    };
    const threadedService = new PharmacyAgentService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    ) as any;

    const result = await threadedService.createSession(
      { title: 'Agentic Pharmacy' },
      {
        id: 'user-1',
        branchId: 'branch-1',
      },
    );

    expect(prisma.pharmacyAgentSession.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          branchId: 'branch-1',
          userId: 'user-1',
          status: 'ACTIVE',
          messages: { none: {} },
          attachments: { none: {} },
          proposals: { none: {} },
        }),
      }),
    );
    expect(prisma.pharmacyAgentSession.create).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      id: 'draft-1',
      status: 'ACTIVE',
      messages: [],
      attachments: [],
      proposals: [],
    });
  });

  it('shows one empty active draft and hides empty archived sessions', async () => {
    const prisma = {
      pharmacyAgentSession: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'archived-empty',
            title: 'Agentic Pharmacy',
            status: 'ARCHIVED',
            updatedAt: new Date('2026-05-19T05:00:00.000Z'),
            messages: [],
            attachments: [],
            proposals: [],
            _count: { messages: 0, attachments: 0, proposals: 0 },
          },
          {
            id: 'active-content',
            title: 'Stock question',
            status: 'ACTIVE',
            updatedAt: new Date('2026-05-19T04:00:00.000Z'),
            messages: [{ content: 'How many drugs?' }],
            attachments: [],
            proposals: [],
            _count: { messages: 2, attachments: 0, proposals: 0 },
          },
          {
            id: 'active-empty-new',
            title: 'Agentic Pharmacy',
            status: 'ACTIVE',
            updatedAt: new Date('2026-05-19T03:00:00.000Z'),
            messages: [],
            attachments: [],
            proposals: [],
            _count: { messages: 0, attachments: 0, proposals: 0 },
          },
          {
            id: 'active-empty-old',
            title: 'Agentic Pharmacy',
            status: 'ACTIVE',
            updatedAt: new Date('2026-05-19T02:00:00.000Z'),
            messages: [],
            attachments: [],
            proposals: [],
            _count: { messages: 0, attachments: 0, proposals: 0 },
          },
          {
            id: 'archived-content',
            title: 'Old report',
            status: 'ARCHIVED',
            updatedAt: new Date('2026-05-19T01:00:00.000Z'),
            messages: [{ content: 'Generated report' }],
            attachments: [],
            proposals: [],
            _count: { messages: 2, attachments: 0, proposals: 0 },
          },
        ]),
      },
    };
    const threadedService = new PharmacyAgentService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    ) as any;

    const result = await threadedService.listSessions({
      id: 'user-1',
      branchId: 'branch-1',
    });

    expect(result.data.map((session: any) => session.id)).toEqual([
      'active-content',
      'active-empty-new',
      'archived-content',
    ]);
    expect(result.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'active-content', hasContent: true }),
        expect.objectContaining({ id: 'active-empty-new', hasContent: false }),
        expect.objectContaining({ id: 'archived-content', hasContent: true }),
      ]),
    );
  });

  it('archives and restores agent threads through session status', async () => {
    const prisma = {
      pharmacyAgentSession: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'session-1',
          branchId: 'branch-1',
          userId: 'user-1',
          title: 'Old analysis',
          status: 'ACTIVE',
          metadata: { topic: 'stock' },
        }),
        update: jest.fn().mockResolvedValue({
          id: 'session-1',
          title: 'Old analysis',
          status: 'ARCHIVED',
          updatedAt: new Date('2026-05-19T00:00:00.000Z'),
          messages: [],
          proposals: [],
        }),
      },
      pharmacyAgentAuditEvent: {
        create: jest.fn().mockResolvedValue({}),
      },
    };
    const threadedService = new PharmacyAgentService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    ) as any;

    const archived = await threadedService.archiveSession('session-1', {
      id: 'user-1',
      branchId: 'branch-1',
    });

    expect(prisma.pharmacyAgentSession.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'session-1' },
        data: expect.objectContaining({
          status: 'ARCHIVED',
          metadata: expect.objectContaining({
            topic: 'stock',
            archivedBy: 'user-1',
          }),
        }),
      }),
    );
    expect(archived).toMatchObject({
      id: 'session-1',
      title: 'Old analysis',
      status: 'ARCHIVED',
    });
    expect(prisma.pharmacyAgentAuditEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'SESSION_ARCHIVED',
          sessionId: 'session-1',
        }),
      }),
    );
  });

  it('rejects writes to archived threads', () => {
    expect(() => service.assertSessionWritable({ status: 'ARCHIVED' })).toThrow(
      'Restore it before adding messages or attachments',
    );
    expect(() =>
      service.assertSessionWritable({ status: 'ACTIVE' }),
    ).not.toThrow();
  });
});

describe('Pharmacy proposal action authorization', () => {
  function setup(canUpdate: boolean, role = 'MANAGER', stored = ['inventory:item:read', ...(canUpdate ? ['inventory:item:update'] : [])]) {
    const item = { id: 'item-1', updatedAt: new Date('2026-11-04T00:00:00.000Z'), storageLocation: 'Shelf A' };
    const action = { id:'action-1',actionType:'update_inventory_item',targetType:'inventory_item',targetId:item.id,expectedVersion:item.updatedAt,permissionRequired:'inventory:item:read',input:{storageLocation:'Shelf B'} };
    const proposal = {id:'proposal-1',branchId:'branch-1',sessionId:'session-1',status:'PENDING_REVIEW',actions:[action]};
    const prisma = {
      pharmacyAgentProposal:{findFirst:jest.fn().mockResolvedValue(proposal),updateMany:jest.fn(async ({data})=>{Object.assign(proposal,data);return {count:1};}),findUniqueOrThrow:jest.fn(async ()=>proposal)},
      pharmacyAgentProposalAction:{update:jest.fn().mockResolvedValue({}),updateMany:jest.fn().mockResolvedValue({count:0})},
      pharmacyAgentAuditEvent:{create:jest.fn().mockResolvedValue({})},
      inventoryItem:{findFirst:jest.fn().mockResolvedValue(item)},
      user:{findUnique:jest.fn().mockResolvedValue({role,permissions:JSON.stringify(stored)})},
      role:{findFirst:jest.fn().mockResolvedValue({permissions:'[]'})},
    };
    const inventory = {updateInventoryItem:jest.fn(async (_id, input)=>{item.storageLocation=input.storageLocation;return {...item};})};
    return {item,prisma,service:new PharmacyAgentService(prisma as any,{} as any,{} as any,{} as any,{} as any,inventory as any,{} as any,{} as any)};
  }
  it('rejects a proposal that substitutes read access for the required write permission', async () => {
    const {item,prisma,service}=setup(false);
    await expect(service.applyProposal('proposal-1',{id:'operator',branchId:'branch-1',role:'MANAGER'})).rejects.toThrow('inventory:item:update');
    expect(item.storageLocation).toBe('Shelf A');
    expect(prisma.pharmacyAgentProposalAction.update).not.toHaveBeenCalled();
  });
  it('applies the same correction for an operator with the canonical write permission', async () => {
    const {item,service}=setup(true);
    const result = await service.applyProposal('proposal-1',{id:'operator',branchId:'branch-1',role:'MANAGER'});
    expect(result.proposal.status).toBe('APPLIED');
    expect(item.storageLocation).toBe('Shelf B');
    expect(result.proposal.actions[0].permissionRequired).toBe('inventory:item:update');
  });
  it('applies it for a pharmacist with no stored permissions', async () => {
    const {item,service}=setup(false,'PHARMACIST',[]);
    const result = await service.applyProposal('proposal-1',{id:'operator',branchId:'branch-1',role:'PHARMACIST'});
    expect([result.proposal.status, item.storageLocation]).toEqual(['APPLIED', 'Shelf B']);
  });
});

describe('PharmacyAgentService new inventory items', () => {
  function setup(role: string) {
    const inventory = {
      createInventoryItem: jest.fn().mockResolvedValue({ id: 'item-1', name: 'Zeta Gel' }),
      assertItemIdentifiersFree: jest.fn().mockResolvedValue(undefined),
    };
    const prisma = {
      inventoryItemRequest: {
        create: jest.fn(async ({ data }) => ({ id: 'request-1', status: 'PENDING', ...data })),
        findMany: jest.fn().mockResolvedValue([]),
      },
      inventoryItem: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const requests = new InventoryItemRequestService(prisma as any, inventory as any);
    const service = new PharmacyAgentService(
      prisma as any, {} as any, {} as any, {} as any, {} as any, inventory as any, {} as any, requests,
    ) as any;
    const action = { actionType: 'create_inventory_item', input: { name: 'Zeta Gel', sku: 'ZG-1' } };
    return { inventory, prisma, apply: () => service.applyAction(action, { id: 'u-1', branchId: 'branch-1', role }) };
  }

  it('queues a pharmacist-proposed item for doctor approval instead of creating it', async () => {
    const { inventory, prisma, apply } = setup('PHARMACIST');
    const result = await apply();
    expect(result.status).toBe('PENDING_APPROVAL');
    expect(result.request.itemName).toBe('Zeta Gel');
    expect(prisma.inventoryItemRequest.create).toHaveBeenCalledTimes(1);
    expect(inventory.createInventoryItem).not.toHaveBeenCalled();
  });

  it('creates the item directly when a doctor applies the proposal', async () => {
    const { inventory, prisma, apply } = setup('DOCTOR');
    const result = await apply();
    expect(result).toEqual({ id: 'item-1', name: 'Zeta Gel' });
    expect(inventory.createInventoryItem).toHaveBeenCalledWith({ name: 'Zeta Gel', sku: 'ZG-1' }, 'branch-1');
    expect(prisma.inventoryItemRequest.create).not.toHaveBeenCalled();
  });
});

describe('PharmacyAgentService medicines it proposes to add', () => {
  function setup(itemAction: Record<string, unknown>) {
    const rows: Record<string, any[]> = { proposals: [], messages: [] };
    const table = (name: string) => ({
      create: jest.fn(async ({ data }) => {
        const row = { id: `${name}-${rows[name].length + 1}`, status: 'PENDING_REVIEW', createdAt: new Date(), ...data };
        if (data.actions) row.actions = data.actions.create.map((a: any, i: number) => ({ id: `action-${i + 1}`, status: 'PENDING', ...a }));
        rows[name].push(row);
        return row;
      }),
      findFirst: jest.fn(async ({ where }) => rows[name].find((r) => r.id === where.id) ?? null),
      update: jest.fn(async ({ where, data }) => Object.assign(rows[name].find((r) => r.id === where.id) ?? {}, data)),
      updateMany: jest.fn(async ({ where, data }) => {
        const row = rows[name].find((r) => r.id === where.id);
        if (row) Object.assign(row, data);
        return { count: row ? 1 : 0 };
      }),
      findUniqueOrThrow: jest.fn(async ({ where }) => rows[name].find((r) => r.id === where.id)),
    });
    const prisma: any = {
      pharmacyAgentSession: { findFirst: jest.fn().mockResolvedValue({ id: 'session-1', status: 'ACTIVE', title: 'Stock' }), update: jest.fn() },
      pharmacyAgentMessage: table('messages'),
      pharmacyAgentRun: { create: jest.fn().mockResolvedValue({ id: 'run-1' }), update: jest.fn(), updateMany: jest.fn() },
      pharmacyAgentProposal: table('proposals'),
      pharmacyAgentProposalAction: { update: jest.fn(), updateMany: jest.fn() },
      pharmacyAgentAuditEvent: { create: jest.fn() },
      inventoryItemRequest: { findMany: jest.fn().mockResolvedValue([]) },
      inventoryItem: { findMany: jest.fn().mockResolvedValue([]) },
    };
    prisma.$transaction = (work: (tx: any) => unknown) => work(prisma);
    const inventory = {
      createInventoryItem: jest.fn(async (dto: any) => ({ id: 'item-telma', ...dto })),
      assertItemIdentifiersFree: jest.fn(),
    };
    const service = new PharmacyAgentService(
      prisma, {} as any, {} as any, {} as any, {} as any, inventory as any, {} as any,
      new InventoryItemRequestService(prisma, inventory as any),
    ) as any;
    service.buildBaseContext = async () => ({});
    service.runCodexAgent = async () => service.normalizeCodexOutput({
      answer: 'I prepared the new item for your review.',
      proposals: [{ title: 'Add item', summary: 'New stock line', riskLevel: 'low', actions: [{
        actionType: 'create_inventory_item', targetType: 'inventory_item', targetId: '', permissionRequired: '', expectedVersion: '', previewJson: '{}',
        ...itemAction,
      }] }],
    });
    const doctor = { id: 'doc-1', branchId: 'branch-1', role: 'DOCTOR' };
    return { inventory, prisma, doctor, ask: () => service.sendMessage('session-1', { message: 'Add this to stock' }, doctor), apply: (id: string) => service.applyProposal(id, doctor) };
  }
  const blankNaming = { form: '', medicineName: '', strength: '', isCombination: false };

  it('creates "Telma 40 mg tablet" as Tab. Telma 40 mg when the model leaves the form out', async () => {
    const { inventory, doctor, ask, apply } = setup({
      inputJson: JSON.stringify({ name: 'Telma 40 mg tablet', type: 'MEDICINE', unit: 'TABLETS', sellingPrice: 9 }),
      itemNaming: blankNaming,
    });
    const reply = await ask();
    expect(reply.proposals).toHaveLength(1);
    await apply(reply.proposals[0].id);
    expect(inventory.createInventoryItem).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Tab. Telma 40 mg', brandName: 'Telma', form: 'TABLET', strength: '40 mg', isCombination: false }),
      doctor.branchId,
    );
  });

  it('asks for the strength of "Telma 40 tablet" instead of guessing 40 mg', async () => {
    const { inventory, prisma, ask } = setup({
      inputJson: JSON.stringify({ name: 'Telma 40 tablet', type: 'MEDICINE', unit: 'TABLETS', sellingPrice: 9 }),
      itemNaming: blankNaming,
    });
    const reply = await ask();
    expect(reply.proposals).toEqual([]);
    expect(reply.message.content).toBe(
      'Before I can add "Telma 40 tablet" to inventory: what is its strength, for example 40 mg, or is it a combination product?',
    );
    expect(prisma.pharmacyAgentProposal.create).not.toHaveBeenCalled();
    expect(inventory.createInventoryItem).not.toHaveBeenCalled();
  });

  it('uses the form, name and strength the model fills in', async () => {
    const { inventory, ask, apply } = setup({
      inputJson: JSON.stringify({ name: 'Antoxid HC', type: 'MEDICINE', unit: 'CAPSULES' }),
      itemNaming: { form: 'CAPSULE', medicineName: 'Antoxid-HC', strength: '', isCombination: true },
    });
    const reply = await ask();
    await apply(reply.proposals[0].id);
    expect(inventory.createInventoryItem.mock.calls[0][0]).toMatchObject({ name: 'Cap. Antoxid-HC', form: 'CAPSULE', isCombination: true });
  });

  it('asks for the form instead of proposing an item it cannot name', async () => {
    const { inventory, prisma, ask } = setup({
      inputJson: JSON.stringify({ name: 'Zincovit', type: 'MEDICINE', unit: 'PIECES' }),
      itemNaming: blankNaming,
    });
    const reply = await ask();
    expect(reply.proposals).toEqual([]);
    expect(reply.message.content).toBe(
      'Before I can add "Zincovit" to inventory: which form is it: tablet, capsule, syrup, cream, ointment, solution, lotion, gel, shampoo, face wash, serum or sunscreen?',
    );
    expect(reply.message.structured).toMatchObject({ needsFollowUp: true, proposals: [] });
    expect(prisma.pharmacyAgentProposal.create).not.toHaveBeenCalled();
    expect(inventory.createInventoryItem).not.toHaveBeenCalled();
  });
});

describe('PharmacyAgentService attachment storage', () => {
  it('stores an upload under a name the caller cannot choose and keeps the caller name on the record', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pharmacy-agent-'));
    jest.spyOn(process, 'cwd').mockReturnValue(root);
    try {
      const create = jest.fn(async ({ data }: any) => ({ id: 'attachment-1', status: 'READY', createdAt: new Date(), ...data }));
      const agent = new PharmacyAgentService(
        { pharmacyAgentAttachment: { create } } as any,
        {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
      ) as any;
      agent.assertSession = async () => ({ id: 'session-1', status: 'ACTIVE' });
      agent.assertSessionWritable = () => undefined;
      agent.audit = async () => undefined;
      const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#ffffff' } }).png().toBuffer();

      const saved = await agent.attachFile(
        'session-1',
        { buffer: png, originalname: 'invoice.html', mimetype: 'image/png', size: png.length },
        { id: 'user-1', branchId: 'branch-1' },
      );

      expect(saved.fileName).toBe('invoice.html');
      const stored: string = create.mock.calls[0][0].data.storagePath;
      expect(stored.startsWith(join(root, 'uploads', 'pharmacy-agent', 'session-1'))).toBe(true);
      expect(stored).not.toMatch(/\.html$/);
      expect(readdirSync(join(root, 'uploads', 'pharmacy-agent', 'session-1')).filter(name => /\.html$/.test(name))).toEqual([]);
    } finally {
      jest.restoreAllMocks();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('PharmacyAgentService spreadsheet attachments', () => {
  let root: string;
  let create: jest.Mock;
  let agent: any;
  const user = { id: 'user-1', branchId: 'branch-1' };
  const sessionDir = () => join(root, 'uploads', 'pharmacy-agent', 'session-1');
  const attach = (buffer: Buffer, originalname: string, mimetype = 'application/octet-stream') =>
    agent.attachFile('session-1', { buffer, originalname, mimetype, size: buffer.length }, user);

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pharmacy-agent-'));
    jest.spyOn(process, 'cwd').mockReturnValue(root);
    create = jest.fn(async ({ data }: any) => ({ id: 'attachment-1', status: 'READY', createdAt: new Date(), ...data }));
    agent = new PharmacyAgentService(
      { pharmacyAgentAttachment: { create } } as any,
      {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
    );
    agent.assertSession = async () => ({ id: 'session-1', status: 'ACTIVE' });
    agent.assertSessionWritable = () => undefined;
    agent.audit = async () => undefined;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it('summarizes the first sheet of an .xlsx upload', async () => {
    const book = await xlsxBuffer([
      ['Drug', 'Qty'],
      ['Acne gel', 4],
      ['Sunscreen', 7],
    ], 'Stock');

    await attach(book, 'stock.xlsx');

    expect(create.mock.calls[0][0].data).toMatchObject({
      kind: 'spreadsheet',
      summary: {
        sheetNames: ['Stock'],
        firstSheet: 'Stock',
        rowCount: 2,
        columns: ['Drug', 'Qty'],
        sampleRows: [{ Drug: 'Acne gel', Qty: 4 }, { Drug: 'Sunscreen', Qty: 7 }],
        truncated: false,
      },
    });
  });

  it('keeps quoted commas inside one CSV cell and caps the sample at 20 rows', async () => {
    const lines = Array.from({ length: 25 }, (_, i) => `"Cream, ${i}",${i}`);
    await attach(Buffer.from(['name,qty', ...lines].join('\n')), 'stock.csv', 'text/csv');

    const { summary } = create.mock.calls[0][0].data;
    expect(summary).toMatchObject({ rowCount: 25, columns: ['name', 'qty'], truncated: true });
    expect(summary.sampleRows).toHaveLength(20);
    expect(summary.sampleRows[0]).toEqual({ name: 'Cream, 0', qty: '0' });
  });

  it('rejects a legacy .xls with a 400 before writing anything to disk', async () => {
    const legacy = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

    await expect(attach(legacy, 'stock.xls', 'application/vnd.ms-excel')).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/save it as \.xlsx or CSV/),
    });
    expect(readdirSync(root)).toEqual([]);
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects an oversize workbook with a 400 and removes the stored file', async () => {
    const oversize = Buffer.concat([Buffer.from([0x50, 0x4b]), Buffer.alloc(5 * 1024 * 1024)]);

    await expect(attach(oversize, 'stock.xlsx')).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/larger than 5 MB/),
    });
    expect(readdirSync(sessionDir())).toEqual([]);
    expect(create).not.toHaveBeenCalled();
  });

  it('does not let a __proto__ column reach Object.prototype', async () => {
    await attach(Buffer.from('name,__proto__\nAcne gel,polluted'), 'stock.csv', 'text/csv');

    expect(({} as any).polluted).toBeUndefined();
    const { summary } = create.mock.calls[0][0].data;
    expect(summary.columns).toEqual(['name', '__proto__']);
    expect(Object.getPrototypeOf(summary.sampleRows[0])).toBe(Object.prototype);
    });
  });

describe('PharmacyAgentService drug price proposals', () => {
  function setup(role: string) {
    const drug = { id: 'drug-1', branchId: 'branch-1', price: 100, isActive: true, composition1: 'Adapalene', category: 'Retinoid', dosageForm: 'Gel', strength: '0.1%' };
    const action = { id: 'action-1', actionType: 'update_drug', targetType: 'drug', targetId: drug.id, input: { price: 250 } };
    const proposal = { id: 'proposal-1', branchId: 'branch-1', sessionId: 'session-1', status: 'PENDING_REVIEW', actions: [action] };
    const prisma = {
      pharmacyAgentProposal: { findFirst: jest.fn().mockResolvedValue(proposal), updateMany: jest.fn(async ({ data }) => { Object.assign(proposal, data); return { count: 1 }; }), findUniqueOrThrow: jest.fn(async () => proposal) },
      pharmacyAgentProposalAction: { update: jest.fn().mockResolvedValue({}), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      pharmacyAgentAuditEvent: { create: jest.fn().mockResolvedValue({}) },
      drug: { findFirst: jest.fn().mockResolvedValue(drug), update: jest.fn(async ({ data }) => Object.assign(drug, data)) },
      user: { findUnique: jest.fn().mockResolvedValue({ role, permissions: JSON.stringify(['pharmacy:drug:update']) }) },
      role: { findFirst: jest.fn().mockResolvedValue({ permissions: '[]' }) },
    };
    const service = new PharmacyAgentService(prisma as any, {} as any, new DrugService(prisma as any), {} as any, {} as any, {} as any, {} as any, {} as any);
    return { drug, proposal, apply: () => service.applyProposal(proposal.id, { id: 'operator', branchId: 'branch-1', role }) };
  }

  it('refuses a pharmacist price change applied through a proposal', async () => {
    const { drug, proposal, apply } = setup('PHARMACIST');
    await expect(apply()).rejects.toThrow('Pharmacist price edits must be submitted');
    expect([drug.price, proposal.status]).toEqual([100, 'FAILED']);
  });

  it('applies the same price change for an admin', async () => {
    const { drug, apply } = setup('ADMIN');
    const result = await apply();
    expect([drug.price, result.proposal.status]).toEqual([250, 'APPLIED']);
  });
});
