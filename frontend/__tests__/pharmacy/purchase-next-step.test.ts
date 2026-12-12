import { nextStep } from '@/lib/purchase-next-step';

const final = 'Confirm reviewed values & add stock';
const step = (overrides: Partial<Parameters<typeof nextStep>[0]> = {}) =>
  nextStep({ picked: 0, open: 0, finalLabel: final, ...overrides });

describe('nextStep', () => {
  it('applies the picked rows first while rows are open, naming how many', () => {
    expect(step({ picked: 1, open: 3 })).toEqual({ kind: 'apply-fixes', label: 'Apply 1 fix' });
    expect(step({ picked: 2, open: 4 })).toEqual({ kind: 'apply-fixes', label: 'Apply 2 fixes' });
  });

  it('goes to the first open row when nothing is picked, naming how many are open', () => {
    expect(step({ open: 1 })).toEqual({ kind: 'next-check', label: 'Next check · 1 left' });
    expect(step({ open: 5 })).toEqual({ kind: 'next-check', label: 'Next check · 5 left' });
  });

  it('offers the final action while only optional picked rows wait, so confirming never needs an extra press', () => {
    expect(step({ picked: 2, open: 0 })).toEqual({ kind: 'final', label: final });
  });

  it('offers the final action with its own label when nothing else waits', () => {
    expect(step()).toEqual({ kind: 'final', label: final });
    expect(step({ finalLabel: 'Confirm & post bill' }).label).toBe('Confirm & post bill');
    expect(step({ finalLabel: 'Confirm reviewed values & mark reviewed' }).label).toBe('Confirm reviewed values & mark reviewed');
  });
});
