// Centralized frequency and dose pattern options for reuse across UI modules

export const DEFAULT_FREQUENCY_OPTIONS = [
  'ONCE_DAILY',
  'TWICE_DAILY',
  'THREE_TIMES_DAILY',
  'FOUR_TIMES_DAILY',
  'EVERY_4_HOURS',
  'EVERY_6_HOURS',
  'EVERY_8_HOURS',
  'EVERY_12_HOURS',
  'AS_NEEDED',
  'WEEKLY',
  'MONTHLY',
] as const;

/** @deprecated Use DEFAULT_FREQUENCY_OPTIONS + custom frequencies via getFrequencyOptions() */
export const FREQUENCY_OPTIONS = DEFAULT_FREQUENCY_OPTIONS;

export type FrequencyOption = typeof DEFAULT_FREQUENCY_OPTIONS[number] | string;

// ---------------------------------------------------------------------------
// Generic localStorage-backed custom option helpers
// ---------------------------------------------------------------------------

function getCustomOptions(storageKey: string): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const stored = localStorage.getItem(storageKey);
    return stored ? JSON.parse(stored) : [];
  } catch {
    return [];
  }
}

function addCustomOption(
  storageKey: string,
  value: string,
  defaults: readonly string[],
  normalize: (v: string) => string = (v) => v.trim().toUpperCase().replace(/\s+/g, '_'),
): string[] {
  const normalized = normalize(value);
  if (!normalized) return getCustomOptions(storageKey);
  const existing = getCustomOptions(storageKey);
  if (
    (defaults as readonly string[]).includes(normalized) ||
    existing.includes(normalized)
  ) {
    return existing;
  }
  const updated = [...existing, normalized];
  localStorage.setItem(storageKey, JSON.stringify(updated));
  return updated;
}

// ---------------------------------------------------------------------------
// Frequency
// ---------------------------------------------------------------------------

const CUSTOM_FREQ_STORAGE_KEY = 'clinic_custom_frequencies';

export function getCustomFrequencies(): string[] {
  return getCustomOptions(CUSTOM_FREQ_STORAGE_KEY);
}

export function addCustomFrequency(freq: string): string[] {
  return addCustomOption(CUSTOM_FREQ_STORAGE_KEY, freq, DEFAULT_FREQUENCY_OPTIONS);
}

export function getAllFrequencyOptions(): string[] {
  return [...DEFAULT_FREQUENCY_OPTIONS, ...getCustomFrequencies()];
}

// ---------------------------------------------------------------------------
// Timing / When
// ---------------------------------------------------------------------------

const ALL_TIMING_OPTIONS = [
  'AM', 'PM',
  'After Breakfast', 'After Lunch', 'After Dinner',
  'Before Meals', 'QHS', 'HS', 'With Food', 'Empty Stomach',
] as const;

const CUSTOM_TIMING_STORAGE_KEY = 'clinic_custom_timings';

export function getCustomTimings(): string[] {
  return getCustomOptions(CUSTOM_TIMING_STORAGE_KEY);
}

export function addCustomTiming(timing: string): string[] {
  return addCustomOption(
    CUSTOM_TIMING_STORAGE_KEY,
    timing,
    ALL_TIMING_OPTIONS as unknown as readonly string[],
    (v) => v.trim(),
  );
}

export function getAllTimingOptions(): string[] {
  return [...ALL_TIMING_OPTIONS, ...getCustomTimings()];
}

/**
 * Returns appropriate timing/when options for a given frequency.
 * TWICE_DAILY, WEEKLY and MONTHLY drop AM/PM; a single half of the day cannot
 * describe a twice-daily dose. Once-daily keeps them so 1-0-0 can read AM.
 * Custom timings are always included.
 */
export function getTimingOptionsForFrequency(frequency: string): string[] {
  const f = (frequency || '').toUpperCase();
  const custom = getCustomTimings();
  switch (f) {
    case 'TWICE_DAILY':
    case 'WEEKLY':
    case 'MONTHLY': {
      const base = (ALL_TIMING_OPTIONS as unknown as string[]).filter((t) => t !== 'AM' && t !== 'PM');
      return [...base, ...custom];
    }
    default:
      return [...ALL_TIMING_OPTIONS, ...custom];
  }
}

export const TIMING_OPTIONS = [...ALL_TIMING_OPTIONS] as string[];

// ---------------------------------------------------------------------------
// Dose Pattern
// ---------------------------------------------------------------------------

const CUSTOM_DOSE_PATTERN_STORAGE_KEY = 'clinic_custom_dose_patterns';

export function getCustomDosePatterns(): string[] {
  return getCustomOptions(CUSTOM_DOSE_PATTERN_STORAGE_KEY);
}

export function addCustomDosePattern(pattern: string): string[] {
  return addCustomOption(
    CUSTOM_DOSE_PATTERN_STORAGE_KEY,
    pattern,
    DOSE_PATTERN_OPTIONS as unknown as readonly string[],
    (v) => v.trim().toLowerCase(),
  );
}

export function getAllDosePatternOptions(): string[] {
  return [...DOSE_PATTERN_OPTIONS, ...getCustomDosePatterns()];
}

// ---------------------------------------------------------------------------
// Duration Unit
// ---------------------------------------------------------------------------

export const DEFAULT_DURATION_UNITS = ['DAYS', 'WEEKS', 'MONTHS', 'YEARS'] as const;

const CUSTOM_DURATION_UNIT_STORAGE_KEY = 'clinic_custom_duration_units';

export function getCustomDurationUnits(): string[] {
  return getCustomOptions(CUSTOM_DURATION_UNIT_STORAGE_KEY);
}

export function addCustomDurationUnit(unit: string): string[] {
  return addCustomOption(CUSTOM_DURATION_UNIT_STORAGE_KEY, unit, DEFAULT_DURATION_UNITS);
}

export function getAllDurationUnitOptions(): string[] {
  return [...DEFAULT_DURATION_UNITS, ...getCustomDurationUnits()];
}

export const PERIODIC_FREQUENCY_OPTIONS = ['WEEKLY', 'MONTHLY'] as const;

/**
 * @cc [owner:nareshshah139,label:safety] dose-pattern-presets-infer-daily-count
 * Every preset offered in the prescription dose-pattern picker MUST infer the frequency whose
 * daily count equals its meaning (n non-zero slots is n doses a day, qNh is every N hours,
 * prn is as needed), so picking a preset never writes a different dosing frequency.
 */
export const DOSE_PATTERN_OPTIONS = [
  '1-0-0',
  '0-1-0',
  '0-0-1',
  '1-1-0',
  '1-0-1',
  '0-1-1',
  '1-1-1',
  '2-0-2',
  'q4h',
  'q6h',
  'q8h',
  'q12h',
  'prn',
] as const;

const SLOT_PATTERN = /^\d+(?:\s*-\s*\d+)+$/;

/**
 * @cc [owner:nareshshah139,label:safety] unknown-dose-text-never-becomes-a-frequency
 * Known codes (od, qd, hs, bd, bid, tid, qid, qNh, prn and the spelled-out forms) MUST map to their
 * exact frequency regardless of case and outer spacing, and blank or all-zero input MUST return null.
 * A slot pattern is two or more hyphen-separated whole numbers (1-0, 1-0-1, 1-1-1-1); its non-zero
 * slots are the doses a day, and more than four MUST return null because no frequency fits. Text that
 * is neither a known code nor a slot pattern (tds, sos, q3h, every 5 hours, 1.5-0-1) MUST return
 * null so the doctor picks the frequency. Prescription screens MUST read a dose pattern
 * through this function and not through their own parser.
 */
export function inferFrequencyFromDosePattern(pattern: string): FrequencyOption | null {
  const raw = (pattern || '').trim().toLowerCase();
  if (!raw) return null;

  const map: Record<string, FrequencyOption> = {
    od: 'ONCE_DAILY',
    qd: 'ONCE_DAILY',
    once: 'ONCE_DAILY',
    hs: 'ONCE_DAILY',
    qhs: 'ONCE_DAILY',
    bid: 'TWICE_DAILY',
    bd: 'TWICE_DAILY',
    twice: 'TWICE_DAILY',
    tid: 'THREE_TIMES_DAILY',
    thrice: 'THREE_TIMES_DAILY',
    qid: 'FOUR_TIMES_DAILY',
    q4h: 'EVERY_4_HOURS',
    'every 4 hours': 'EVERY_4_HOURS',
    q6h: 'EVERY_6_HOURS',
    'every 6 hours': 'EVERY_6_HOURS',
    q8h: 'EVERY_8_HOURS',
    'every 8 hours': 'EVERY_8_HOURS',
    q12h: 'EVERY_12_HOURS',
    'every 12 hours': 'EVERY_12_HOURS',
    prn: 'AS_NEEDED',
  };
  if (map[raw]) return map[raw];

  if (!SLOT_PATTERN.test(raw)) return null;
  const doses = raw.split('-').filter((slot) => Number(slot) > 0).length;
  if (doses === 0) return null;
  if (doses === 1) return 'ONCE_DAILY';
  if (doses === 2) return 'TWICE_DAILY';
  if (doses === 3) return 'THREE_TIMES_DAILY';
  if (doses === 4) return 'FOUR_TIMES_DAILY';
  return null;
}

/**
 * @cc [owner:nareshshah139,label:safety] timing-inferred-only-from-single-slot-patterns
 * Timing MUST be inferred only from an N-N-N slot pattern whose first three slots have exactly one
 * non-zero (morning gives AM, afternoon or evening gives PM); every other input, including prose
 * that merely contains digits, MUST return null so it never gets a single-period timing.
 */
export function inferTimingFromDosePattern(pattern: string): string | null {
  const raw = (pattern || '').trim();
  if (!SLOT_PATTERN.test(raw)) return null;
  const slots = raw.split('-').map(Number);
  if (slots.length < 3) return null;
  const [m, a, e] = slots;
  if (m > 0 && a === 0 && e === 0) return 'AM';
  if (m === 0 && a > 0 && e === 0) return 'PM';
  if (m === 0 && a === 0 && e > 0) return 'PM';
  return null;
}


