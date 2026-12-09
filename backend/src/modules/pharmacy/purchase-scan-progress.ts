import { AsyncLocalStorage } from 'node:async_hooks';

export const SCAN_STAGES = ['reading', 'checking', 'matching'] as const;
export type ScanStage = (typeof SCAN_STAGES)[number];

type Scan = { branchId: string; userId: string; stage: ScanStage; startedAt: number };

const SCAN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const scans = new Map<string, Scan>();
const current = new AsyncLocalStorage<Scan>();

export function trackScan<T>(scanId: string | undefined, branchId: string, userId: string, run: () => Promise<T>): Promise<T> {
  if (!scanId || !SCAN_ID.test(scanId) || scans.has(scanId)) return run();
  const scan: Scan = { branchId, userId, stage: 'reading', startedAt: Date.now() };
  scans.set(scanId, scan);
  return current.run(scan, run).finally(() => scans.delete(scanId));
}

export function markScan(stage: ScanStage) {
  const scan = current.getStore();
  if (scan && SCAN_STAGES.indexOf(stage) > SCAN_STAGES.indexOf(scan.stage)) scan.stage = stage;
}

export function scanProgress(scanId: string, branchId: string, userId: string) {
  const scan = scans.get(scanId);
  if (!scan || scan.branchId !== branchId || scan.userId !== userId) return null;
  return { stage: scan.stage, elapsedMs: Date.now() - scan.startedAt };
}
