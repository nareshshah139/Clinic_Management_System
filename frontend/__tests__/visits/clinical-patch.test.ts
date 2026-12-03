import { compactClinicalPatch, mergeClinicalPatch, stableStringify } from '@/lib/clinical-patch';

it('retains deliberate clears and zero while omitting only absent values', () => {
  expect(compactClinicalPatch({
    diagnosis: [], history: { pastHistory: '', personalHistory: '' },
    vitals: { heartRate: null, weight: undefined },
    treatmentPlan: { followUpDate: null, followUpInstructions: '', investigations: [] },
    examination: { dermatology: { itchScore: 0 } },
  })).toEqual({
    diagnosis: [], history: { pastHistory: '', personalHistory: '' },
    vitals: { heartRate: null },
    treatmentPlan: { followUpDate: null, followUpInstructions: '', investigations: [] },
    examination: { dermatology: { itchScore: 0 } },
  });
});

it('merges a clear without erasing untouched siblings or reviving a previous value', () => {
  expect(mergeClinicalPatch({ history: { pastHistory: 'Saved', medicationHistory: 'Keep' }, diagnosis: ['Saved'] },
    compactClinicalPatch({ history: { pastHistory: '', medicationHistory: undefined }, diagnosis: [] })))
    .toEqual({ history: { pastHistory: '', medicationHistory: 'Keep' }, diagnosis: [] });
});

it('serialises the same values identically in any key order and still tells different values apart', () => {
  const plan = { treatmentPlan: { followUpInstructions: 'Review in 4 weeks', dermatology: { medicationPlan: [{ drugName: 'A', dosage: 1 }] } }, examination: { generalAppearance: 'Papules' } };
  const reordered = { examination: { generalAppearance: 'Papules' }, treatmentPlan: { dermatology: { medicationPlan: [{ dosage: 1, drugName: 'A' }] }, followUpInstructions: 'Review in 4 weeks' } };
  expect(stableStringify(reordered)).toBe(stableStringify(plan));
  expect(stableStringify({ ...reordered, examination: { generalAppearance: 'Plaques' } })).not.toBe(stableStringify(plan));
  expect(stableStringify({ list: [{ b: 1, a: 2 }, { a: 2, b: 1 }] })).toBe('{"list":[{"a":2,"b":1},{"a":2,"b":1}]}');
  expect(stableStringify({ a: [1, 2] })).not.toBe(stableStringify({ a: [2, 1] }));
});
