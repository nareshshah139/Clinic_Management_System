import { markScan, scanProgress, trackScan } from '../purchase-scan-progress';

const ID = '0b6f3c4e-9d1a-4f2b-8c7e-123456789abc';

describe('Bill scan progress', () => {
  it('reports each step of a running scan to the person who started it, then forgets it', async () => {
    const seen: unknown[] = [];
    const result = await trackScan(ID, 'branch-1', 'user-1', async () => {
      seen.push(scanProgress(ID, 'branch-1', 'user-1')?.stage);
      markScan('checking');
      await Promise.resolve();
      seen.push(scanProgress(ID, 'branch-1', 'user-1')?.stage);
      markScan('matching');
      seen.push(scanProgress(ID, 'branch-1', 'user-1')?.stage);
      return 'draft';
    });

    expect(result).toBe('draft');
    expect(seen).toEqual(['reading', 'checking', 'matching']);
    expect(scanProgress(ID, 'branch-1', 'user-1')).toBeNull();
  });

  it('never moves a scan back a step', async () => {
    await trackScan(ID, 'branch-1', 'user-1', async () => {
      markScan('matching');
      markScan('checking');
      expect(scanProgress(ID, 'branch-1', 'user-1')?.stage).toBe('matching');
    });
  });

  it('hides a scan from other staff and other branches', async () => {
    await trackScan(ID, 'branch-1', 'user-1', async () => {
      expect(scanProgress(ID, 'branch-1', 'user-2')).toBeNull();
      expect(scanProgress(ID, 'branch-2', 'user-1')).toBeNull();
    });
  });

  it('forgets a scan that fails', async () => {
    await expect(trackScan(ID, 'branch-1', 'user-1', async () => { throw new Error('OCR down'); })).rejects.toThrow('OCR down');
    expect(scanProgress(ID, 'branch-1', 'user-1')).toBeNull();
  });

  it('still scans without a usable id, and keeps steps apart between concurrent scans', async () => {
    const other = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    await expect(trackScan('not-a-uuid', 'branch-1', 'user-1', async () => {
      markScan('matching');
      return 'ok';
    })).resolves.toBe('ok');
    expect(scanProgress('not-a-uuid', 'branch-1', 'user-1')).toBeNull();

    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const first = trackScan(ID, 'branch-1', 'user-1', () => held);
    await trackScan(other, 'branch-1', 'user-1', async () => { markScan('matching'); });
    expect(scanProgress(ID, 'branch-1', 'user-1')?.stage).toBe('reading');
    release();
    await first;
  });
});
