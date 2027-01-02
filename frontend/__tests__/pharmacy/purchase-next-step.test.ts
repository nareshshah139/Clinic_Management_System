import { nextStep } from '@/lib/purchase-next-step';

const final = 'Confirm reviewed values & add stock';
const step = (overrides: Partial<Parameters<typeof nextStep>[0]> = {}) =>
  nextStep({ fixes: 0, picked: 0, fixesSeen: false, checks: 0, checksAhead: false, finalLabel: final, ...overrides });

describe('nextStep', () => {
  it('applies the picked fixes first, naming how many', () => {
    expect(step({ fixes: 1, picked: 1 })).toEqual({ kind: 'apply-fixes', label: 'Apply 1 fix' });
    expect(step({ fixes: 3, picked: 2, checks: 4, checksAhead: true })).toEqual({ kind: 'apply-fixes', label: 'Apply 2 fixes' });
    expect(step({ fixes: 2, picked: 2, fixesSeen: true }).kind).toBe('apply-fixes');
  });

  it('sends the reviewer to the fixes once while some are shown and none is picked', () => {
    expect(step({ fixes: 2 })).toEqual({ kind: 'go-to-fixes', label: 'Go to suggested fixes' });
    expect(step({ fixes: 1, checks: 3, checksAhead: true }).kind).toBe('go-to-fixes');
  });

  it('moves on from fixes the reviewer has been taken to and left alone', () => {
    expect(step({ fixes: 2, fixesSeen: true })).toEqual({ kind: 'final', label: final });
    expect(step({ fixes: 2, fixesSeen: true, checks: 1, checksAhead: true }).kind).toBe('next-check');
  });

  it('walks the open checks while one has not been offered, naming how many are open', () => {
    expect(step({ checks: 1, checksAhead: true })).toEqual({ kind: 'next-check', label: 'Next check · 1 left' });
    expect(step({ checks: 5, checksAhead: true })).toEqual({ kind: 'next-check', label: 'Next check · 5 left' });
  });

  it('offers the final action once every check has been offered, so confirming never needs a retype', () => {
    expect(step({ checks: 2, checksAhead: false })).toEqual({ kind: 'final', label: final });
  });

  it('offers the final action with its own label when nothing else waits', () => {
    expect(step()).toEqual({ kind: 'final', label: final });
    expect(step({ finalLabel: 'Confirm & post bill' }).label).toBe('Confirm & post bill');
    expect(step({ finalLabel: 'Confirm reviewed values & mark reviewed' }).label).toBe('Confirm reviewed values & mark reviewed');
  });
});
