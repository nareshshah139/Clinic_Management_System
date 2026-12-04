import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { InventoryWorkflowScheduler } from '../inventory-workflow-scheduler.service';

const actor = { id: 'PRIVATE-actor', branchId: 'PRIVATE-branch', role: 'OWNER' };

describe('inventory automation outcome logging', () => {
  let service: InventoryWorkflowScheduler;
  let workflow: any, reconciliation: any, replenishment: any, prisma: any;
  let events: any[];
  let output: jest.SpyInstance;
  let record: jest.SpyInstance;
  beforeEach(() => {
    events = [];
    output = jest.spyOn(process.stdout, 'write').mockImplementation(((line: string) => { events.push(JSON.parse(line)); return true; }) as any);
    workflow = { settings: jest.fn().mockResolvedValue({ autoMinMaxEnabled: true, autoPoEnabled: true, refreshDays: 1 }) };
    reconciliation = { ensureToday: jest.fn().mockResolvedValue(2) };
    replenishment = { proposeTargets: jest.fn().mockResolvedValue({ id: 'PRIVATE-target' }), autoPo: jest.fn().mockResolvedValue({ outcomes: [{ status: 'CREATED', documentId: 'PRIVATE-order' }] }) };
    prisma = { inventoryWorkflowSettings: { findMany: jest.fn() }, user: { findFirst: jest.fn() } };
    service = new InventoryWorkflowScheduler(prisma, workflow, replenishment, reconciliation);
    record = jest.spyOn(service as any, 'record').mockResolvedValue(undefined);
  });
  afterEach(() => output.mockRestore());

  it('links step outcomes to the persisted run without logging document or actor details', async () => {
    const run = await service.run(actor);
    expect(events).toHaveLength(3);
    expect(run.outcomes.map((o: any) => o.name)).toEqual(['Target proposal', 'Purchase order drafts']);
    expect(events.every(e => e.runId === run.id && e.outcome === 'succeeded' && !e.scheduled)).toBe(true);
    expect(record).toHaveBeenCalledWith(actor.branchId, run);
    expect(JSON.stringify(events)).not.toContain('PRIVATE');
    expect(replenishment.proposeTargets).toHaveBeenCalledWith(actor, { requestKey: expect.stringMatching(/^auto-target:\d{4}-\d{2}-\d{2}$/) });
  });

  it('records rejected steps, continues remaining work, and marks the run failed', async () => {
    replenishment.proposeTargets.mockRejectedValue(new BadRequestException('PRIVATE failure'));
    const run = await service.run(actor, true);
    expect(run.outcomes[0].status).toBe('FAILED');
    expect(replenishment.autoPo).toHaveBeenCalledTimes(1);
    expect(events[0]).toMatchObject({ operation: 'target_proposal', outcome: 'failed', errorCode: 'invalid_request', status: 400 });
    expect(events.at(-1)).toMatchObject({ operation: 'run', outcome: 'failed', runId: run.id });
    expect(JSON.stringify(events)).not.toContain('PRIVATE');
  });

  it('detects nested purchase-order failures even when the service resolves', async () => {
    replenishment.autoPo.mockResolvedValue({ outcomes: [{ status: 'CREATED' }, { status: 'FAILED', message: 'PRIVATE failure' }] });
    const run = await service.run(actor);
    expect(run.outcomes[1].status).toBe('FAILED');
    expect(run.outcomes[1].results[1].status).toBe('FAILED');
    expect(events.find(e => e.operation === 'purchase_order_drafts')).toMatchObject({ outcome: 'failed', errorCode: 'partial_failure' });
    expect(events.at(-1).outcome).toBe('failed');
  });

  it('persists a nested target proposal failure without advancing the refresh schedule', async () => {
    record.mockRestore();
    const settings = { autoMinMaxEnabled: true, refreshDays: 1 };
    workflow.settings.mockResolvedValue(settings);
    const update = jest.fn();
    workflow.transaction = (execute: (tx: any) => Promise<void>) => execute({
      inventoryWorkflowSettings: {
        findUnique: jest.fn().mockResolvedValue({ settings, version: 1 }),
        update,
      },
    });
    const results = [{ status: 'FAILED' }];
    replenishment.proposeTargets.mockResolvedValue({ id: 'PRIVATE-target', outcomes: results });

    const run = await service.run({ ...actor, role: 'ADMIN' });

    expect(run.outcomes).toEqual([expect.objectContaining({
      name: 'Target proposal', status: 'FAILED', documentId: 'PRIVATE-target', results,
    })]);
    const persisted = update.mock.calls[0][0].data.settings;
    expect(persisted.lastOutcomes).toEqual(run.outcomes);
    expect(persisted.automationRuns).toEqual([run]);
    expect(persisted).not.toHaveProperty('lastTargetRun');
  });

  it('logs history failures and rethrows without claiming a successful completed run', async () => {
    const error = Object.assign(new Error('PRIVATE database message'), { code: 'P2034' });
    record.mockRejectedValue(error);
    await expect(service.run(actor)).rejects.toBe(error);
    expect(events.at(-1)).toMatchObject({ operation: 'persist_history', outcome: 'failed', databaseCode: 'P2034' });
    expect(events.some(e => e.operation === 'run' && e.outcome === 'succeeded')).toBe(false);
  });

  it('logs settings failures and still rejects unauthorized manual execution', async () => {
    workflow.settings.mockRejectedValueOnce(new Error('PRIVATE settings error'));
    await expect(service.run(actor)).rejects.toThrow('PRIVATE settings error');
    expect(events.at(-1)).toMatchObject({ operation: 'load_settings', outcome: 'failed' });
    await expect(service.run({ ...actor, role: 'STAFF' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(replenishment.proposeTargets).not.toHaveBeenCalled();
  });

  it('records disabled runs without creating stock documents', async () => {
    workflow.settings.mockResolvedValue({});
    const run = await service.run(actor);
    expect(run.disabled).toBe(true);
    expect(replenishment.proposeTargets).not.toHaveBeenCalled();
    expect(events).toEqual([expect.objectContaining({ operation: 'run', outcome: 'disabled' })]);
  });

  it('logs a missing owner and continues after branch history persistence fails', async () => {
    prisma.inventoryWorkflowSettings.findMany.mockResolvedValue([{ branchId: 'PRIVATE-one', updatedAt: new Date(), settings: { autoPoEnabled: true } }, { branchId: 'PRIVATE-two', updatedAt: new Date(), settings: { autoPoEnabled: true, ownerId: 'PRIVATE-owner' } }]);
    prisma.user.findFirst.mockResolvedValue({ ...actor, branchId: 'PRIVATE-two' });
    record.mockRejectedValueOnce(new Error('PRIVATE history')).mockResolvedValue(undefined);
    await service.tick();
    expect(events).toContainEqual(expect.objectContaining({ operation: 'owner_validation', errorCode: 'missing_owner', outcome: 'failed' }));
    expect(events).toContainEqual(expect.objectContaining({ operation: 'persist_history', outcome: 'failed' }));
    expect(replenishment.autoPo).toHaveBeenCalledTimes(1);
    expect(reconciliation.ensureToday).not.toHaveBeenCalled();
    expect(JSON.stringify(events)).not.toContain('PRIVATE');
  });

  it('plans reconciliation counts for every enabled branch without an automation owner, and isolates a failure', async () => {
    prisma.inventoryWorkflowSettings.findMany.mockResolvedValue([
      { branchId: 'PRIVATE-one', updatedAt: new Date(), settings: { reconciliation: { enabled: true, assigneeIds: ['PRIVATE-a'] } } },
      { branchId: 'PRIVATE-two', updatedAt: new Date(), settings: { auditEnabled: true, auditDailyCount: 5, ownerId: 'PRIVATE-b' } },
      { branchId: 'PRIVATE-three', updatedAt: new Date(), settings: { reconciliation: { enabled: false } } },
    ]);
    reconciliation.ensureToday.mockRejectedValueOnce(new Error('PRIVATE planner')).mockResolvedValue(1);
    await service.tick();
    expect(reconciliation.ensureToday.mock.calls).toEqual([['PRIVATE-one', 'scheduler'], ['PRIVATE-two', 'scheduler']]);
    expect(events.filter(e => e.operation === 'stock_count').map(e => e.outcome)).toEqual(['failed', 'succeeded']);
    expect(replenishment.autoPo).not.toHaveBeenCalled();
    expect(JSON.stringify(events)).not.toContain('PRIVATE');
  });

  it('logs scheduler lookup failures and releases the running lock', async () => {
    prisma.inventoryWorkflowSettings.findMany.mockRejectedValueOnce(new Error('PRIVATE connection')).mockResolvedValue([]);
    await expect(service.tick()).rejects.toThrow('PRIVATE connection');
    expect(events).toEqual([expect.objectContaining({ operation: 'scheduler', outcome: 'failed' })]);
    await service.tick();
    expect(prisma.inventoryWorkflowSettings.findMany).toHaveBeenCalledTimes(2);
  });
});
