import { buildLearnedMedicationSuggestion, buildLearnedPrescriptionPlan } from '@/lib/prescription-learning';

const rx = (id: string, line: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  id,
  doctorId: 'doctor-one',
  createdAt: '2026-01-01T00:00:00Z',
  diagnosis: 'Acne vulgaris',
  items: [{ drugName: 'Synthetic', duration: 7, durationUnit: 'DAYS', ...line }],
  ...over,
});

const learn = (prescriptions: unknown[], diagnosis = 'Acne vulgaris') =>
  buildLearnedPrescriptionPlan({ diagnosis, doctorId: 'doctor-one', doctorPrescriptions: prescriptions });

describe('prescriptions count as one learned regimen only when every line is the same', () => {
  it('counts identical regimens together', () => {
    expect(learn([rx('a', {}), rx('b', {})])?.evidenceCount).toBe(2);
  });

  it.each([
    ['duration', { duration: 14 }],
    ['duration unit', { durationUnit: 'WEEKS' }],
    ['dose', { dosage: '2' }],
    ['frequency', { frequency: 'TWICE_DAILY' }],
    ['dose pattern', { dosePattern: '1-0-1' }],
    ['dose pattern saved as dose_pattern', { dose_pattern: '1-0-1' }],
    ['timing', { timing: 'After Dinner' }],
    ['taper schedule', { taperSchedule: '40 mg for 5 days, then 20 mg' }],
    ['note', { notes: 'Stop if rash' }],
    ['application site', { applicationSite: 'Face' }],
    ['application amount', { applicationAmount: 'Pea size' }],
    ['day part', { dayPart: 'Night' }],
    ['leave-on choice', { leaveOn: false }],
    ['wash-off time', { washOffAfterMinutes: 30 }],
    ['mg/kg/day', { weightMgPerKgPerDay: 1 }],
    ['calculated daily dose', { calculatedDailyDoseMg: 40 }],
    ['pregnancy warning', { pregnancyWarning: true }],
    ['photosensitivity warning', { photosensitivityWarning: true }],
    ['food instruction', { foodInstructions: 'With milk' }],
    ['pulse regimen', { pulseRegimen: 'One week a month' }],
  ])('does not count a different %s as support for the same regimen', (_label, change) => {
    const plan = learn([rx('a', {}), rx('b', change)]);
    expect(plan?.evidenceCount).toBe(1);
    expect(plan?.sourceLabel).toBe('Auto-filled from your most recent similar prescription');
  });

  it('keeps the same medicine on another batch as the same regimen', () => {
    const plan = learn([
      rx('a', { drugId: 'drug-1', inventoryItemId: 'batch-a' }),
      rx('b', { drugId: 'drug-1', inventoryItemId: 'batch-b' }),
    ]);
    expect(plan?.evidenceCount).toBe(2);
  });

  it('does not let one different line hide behind shared medicines', () => {
    const twoLines = (second: Record<string, unknown>) => [
      { drugName: 'Synthetic', duration: 7, durationUnit: 'DAYS' },
      { drugName: 'Other', durationUnit: 'DAYS', ...second },
    ];
    const plan = learn([rx('a', {}, { items: twoLines({ duration: 7 }) }), rx('b', {}, { items: twoLines({ duration: 30 }) })]);
    expect(plan?.evidenceCount).toBe(1);
  });

  it('does not count instructions that differ only in a fraction as the same regimen', () => {
    const plan = learn([rx('a', { instructions: 'Apply ½ mL' }), rx('b', { instructions: 'Apply ¼ mL' })]);
    expect(plan?.evidenceCount).toBe(1);
  });

  it('does not count text that moves across fields at a pipe as the same regimen', () => {
    const plan = learn([
      rx('a', { dosePattern: '1-0-1|as needed', timing: 'after meals' }),
      rx('b', { dosePattern: '1-0-1', timing: 'as needed|after meals' }),
    ]);
    expect(plan?.evidenceCount).toBe(1);
  });

  it('does not count a prescription that repeats a line as the same regimen as one that gives it once', () => {
    const line = { drugName: 'Synthetic', duration: 7, durationUnit: 'DAYS' };
    const plan = learn([rx('a', {}), rx('b', {}, { items: [line, line] })]);
    expect(plan?.evidenceCount).toBe(1);
  });

  it('suggests a different plan signature when the regimen changes', () => {
    const week = learn([rx('a', { duration: 7 })]);
    const fortnight = learn([rx('a', { duration: 14 })]);
    expect(week?.signature).not.toBe(fortnight?.signature);
  });
});

describe('the suggestion says whether its diagnosis matches exactly', () => {
  it.each([
    ['the same words', 'Acne vulgaris', 'Acne vulgaris', 'exact'],
    ['different case and spacing', 'ACNE   vulgaris', 'acne vulgaris', 'exact'],
    ['the same list in another order', 'Acne vulgaris, Psoriasis', 'Psoriasis; Acne vulgaris', 'exact'],
    ['a shorthand for the same diagnosis', 'PIH', 'Post-inflammatory hyperpigmentation', 'exact'],
    ['an extra diagnosis in the source', 'Acne vulgaris', 'Acne vulgaris; Psoriasis', 'partial'],
    ['an extra diagnosis in the query', 'Acne vulgaris, Psoriasis', 'Acne vulgaris', 'partial'],
    ['a longer description of the source', 'Acne vulgaris', 'Acne vulgaris with scarring', 'partial'],
    ['the same words with swapped qualifiers', 'severe acne with mild rosacea', 'mild acne with severe rosacea', 'partial'],
    ['a shorthand whose expansion the source already spells out', 'Acne', 'Acne vulgaris', 'exact'],
    ['another shorthand whose expansion the source already spells out', 'Tinea', 'Tinea corporis', 'exact'],
  ])('%s is %s', (_label, typed, saved, expected) => {
    expect(learn([rx('a', {}, { diagnosis: saved })], typed)?.diagnosisMatch).toBe(expected);
  });

  it('takes no advice for an exact plan from a pooled prescription whose diagnosis only partly matches', () => {
    const plan = learn([
      rx('exact', {}, { createdAt: '2026-02-01T00:00:00Z' }),
      rx('partial', {}, { diagnosis: 'Acne vulgaris; Psoriasis', followUpInstructions: 'Review in 7 days', createdAt: '2026-03-01T00:00:00Z' }),
    ]);
    expect([plan?.diagnosisMatch, plan?.evidenceCount, plan?.followUpInstructions]).toEqual(['exact', 2, '']);
  });

  it('takes no advice for an exact plan from another source whose diagnosis only partly matches', () => {
    const plan = buildLearnedPrescriptionPlan({
      diagnosis: 'Acne vulgaris',
      doctorId: 'doctor-one',
      patientVisits: [{ id: 'v', createdAt: '2026-03-01T00:00:00Z', diagnosis: 'Acne vulgaris', prescriptionItems: [{ drugName: 'Synthetic', duration: 28, durationUnit: 'DAYS' }] }],
      doctorPrescriptions: [rx('partial', { duration: 14 }, { diagnosis: 'Acne vulgaris; Psoriasis', followUpInstructions: 'Review in 7 days' })],
    });
    expect([plan?.sourceKind, plan?.diagnosisMatch, plan?.followUpInstructions]).toEqual(['patient-last-plan', 'exact', '']);
  });

  it('still takes advice for an exact plan from another source whose diagnosis matches exactly', () => {
    const plan = buildLearnedPrescriptionPlan({
      diagnosis: 'Acne vulgaris',
      doctorId: 'doctor-one',
      patientVisits: [{ id: 'v', createdAt: '2026-03-01T00:00:00Z', diagnosis: 'Acne vulgaris', prescriptionItems: [{ drugName: 'Synthetic', duration: 28, durationUnit: 'DAYS' }] }],
      doctorPrescriptions: [rx('exact', { duration: 14 }, { followUpInstructions: 'Review in 7 days' })],
    });
    expect([plan?.sourceKind, plan?.diagnosisMatch, plan?.followUpInstructions]).toEqual(['patient-last-plan', 'exact', 'Review in 7 days']);
  });

  it('is exact when any prescription of the learned regimen matches exactly', () => {
    const plan = learn([
      rx('newer', {}, { diagnosis: 'Acne vulgaris; Psoriasis', createdAt: '2026-03-01T00:00:00Z' }),
      rx('older', {}, { diagnosis: 'Acne vulgaris', createdAt: '2026-02-01T00:00:00Z' }),
    ]);
    expect([plan?.evidenceCount, plan?.diagnosisMatch]).toEqual([2, 'exact']);
  });

  it('describes a patient visit and a saved order set the same way', () => {
    const fromVisit = buildLearnedPrescriptionPlan({
      diagnosis: 'Acne vulgaris',
      patientVisits: [{ id: 'v', createdAt: '2026-01-01T00:00:00Z', diagnosis: 'Acne vulgaris; Psoriasis', prescriptionItems: [{ drugName: 'Synthetic' }] }],
    });
    const fromTemplate = buildLearnedPrescriptionPlan({
      diagnosis: 'Acne vulgaris',
      templates: [{ id: 't', items: [{ drugName: 'Synthetic' }], metadata: { diagnosis: 'Acne vulgaris' } }],
    });
    expect([fromVisit?.diagnosisMatch, fromTemplate?.diagnosisMatch]).toEqual(['partial', 'exact']);
  });
});

describe('only the current doctor’s prescriptions are learned from', () => {
  it('suggests nothing from another doctor’s prescription', () => {
    expect(learn([rx('a', {}, { doctorId: 'doctor-two' })])).toBeNull();
  });

  it('counts only the current doctor’s prescriptions as evidence', () => {
    const plan = learn([rx('a', {}), rx('b', {}), rx('c', {}, { doctorId: 'doctor-two' })]);
    expect(plan?.evidenceCount).toBe(2);
  });

  it('reads the doctor from a nested doctor object too', () => {
    const other = { doctorId: undefined, doctor: { id: 'doctor-two' } };
    expect(learn([rx('a', {}, other)])).toBeNull();
    expect(learn([rx('a', {}, { doctorId: undefined, doctor: { id: 'doctor-one' } })])?.evidenceCount).toBe(1);
  });

  it('keeps a prescription that records no doctor, and every prescription when no doctor is given', () => {
    const anonymous = rx('a', {}, { doctorId: undefined });
    expect(learn([anonymous])?.evidenceCount).toBe(1);
    expect(buildLearnedPrescriptionPlan({ diagnosis: 'Acne vulgaris', doctorPrescriptions: [rx('a', {}, { doctorId: 'doctor-two' })] })?.evidenceCount).toBe(1);
  });

  it('gives a medicine’s usual sig only from the current doctor’s prescriptions', () => {
    const ask = (prescriptions: unknown[]) =>
      buildLearnedMedicationSuggestion({ drugName: 'Synthetic', diagnosis: 'Acne vulgaris', doctorId: 'doctor-one', doctorPrescriptions: prescriptions });
    expect(ask([rx('a', {}, { doctorId: 'doctor-two' })])).toBeNull();
    expect(ask([rx('a', {})])?.item).toMatchObject({ drugName: 'Synthetic', duration: 7 });
  });
});
