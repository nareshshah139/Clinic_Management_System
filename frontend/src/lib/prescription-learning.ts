export type LearnedPlanSourceKind = 'patient-last-plan' | 'doctor-template' | 'doctor-pattern';

export interface LearnedPlanSuggestion {
  sourceKind: LearnedPlanSourceKind;
  sourceLabel: string;
  supportingLabel?: string;
  diagnosisText: string;
  diagnosisMatch: 'exact' | 'partial';
  confidence: number;
  evidenceCount: number;
  items: Array<Record<string, unknown>>;
  investigations: string[];
  followUpInstructions: string;
  reviewDays: number | null;
  comboDrugNames: string[];
  signature: string;
}

export interface LearnedMedicationSuggestion {
  sourceKind: Exclude<LearnedPlanSourceKind, 'doctor-template'>;
  sourceLabel: string;
  diagnosisText: string;
  confidence: number;
  evidenceCount: number;
  item: Record<string, unknown>;
  signature: string;
}

interface FlatPlanRecord {
  sourceKind: LearnedPlanSourceKind;
  sourceLabel: string;
  diagnosisText: string;
  diagnosisScore: number;
  exactDiagnosis: boolean;
  confidence: number;
  evidenceCount: number;
  items: Array<Record<string, unknown>>;
  investigations: string[];
  followUpInstructions: string;
  reviewDays: number | null;
  comboDrugNames: string[];
  signature: string;
  createdAtMs: number;
}

interface FlatMedicationRecord {
  sourceKind: Exclude<LearnedPlanSourceKind, 'doctor-template'>;
  sourceLabel: string;
  diagnosisText: string;
  diagnosisScore: number;
  confidence: number;
  evidenceCount: number;
  item: Record<string, unknown>;
  signature: string;
  createdAtMs: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_DIAGNOSIS_SCORE = 0.46;

const DIAGNOSIS_DELIMITER = /[,/;\n|]+/;
const WORD_DELIMITER = /[^a-z0-9]+/g;
const NOISE_WORDS = new Set([
  'and',
  'with',
  'without',
  'the',
  'of',
  'for',
  'from',
  'due',
  'to',
  'acute',
  'chronic',
  'mild',
  'moderate',
  'severe',
  'disease',
  'disorder',
  'unspecified',
]);

const DIAGNOSIS_ALIAS_REPLACEMENTS: Array<{ pattern: RegExp; replacement: string }> = [
  { pattern: /\bpih\b/g, replacement: 'post inflammatory hyperpigmentation' },
  { pattern: /\bpost acne marks\b/g, replacement: 'post inflammatory hyperpigmentation' },
  { pattern: /\bav\b/g, replacement: 'acne vulgaris' },
  { pattern: /\bacne\b(?! vulgaris\b)/g, replacement: 'acne vulgaris' },
  { pattern: /\bad\b/g, replacement: 'atopic dermatitis' },
  { pattern: /\bsd\b/g, replacement: 'seborrheic dermatitis' },
  { pattern: /\bseb[\s-]*derm(?:atitis)?\b/g, replacement: 'seborrheic dermatitis' },
  { pattern: /\blp\b/g, replacement: 'lichen planus' },
  { pattern: /\btinea\b(?! corporis\b)/g, replacement: 'tinea corporis' },
];

function parseUnknown(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const raw = value.trim();
  if (!raw) return raw;
  if (!['[', '{', '"'].includes(raw[0])) return value;
  try {
    return JSON.parse(raw);
  } catch {
    return value;
  }
}

function asArray(value: unknown): unknown[] {
  const parsed = parseUnknown(value);
  return Array.isArray(parsed) ? parsed : [];
}

function asObject(value: unknown): Record<string, unknown> {
  const parsed = parseUnknown(value);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return {};
}

function normalizeWhitespace(value: unknown): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function normalizeText(value: unknown): string {
  return normalizeWhitespace(value)
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9\s/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function uniqCaseInsensitive(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = normalizeWhitespace(value);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function expandDiagnosisAliases(value: string): string {
  let expanded = normalizeText(value);
  for (const { pattern, replacement } of DIAGNOSIS_ALIAS_REPLACEMENTS) {
    expanded = expanded.replace(pattern, replacement);
  }
  return expanded.replace(/\s+/g, ' ').trim();
}

function buildDiagnosisVariants(value: string): string[] {
  const normalized = normalizeWhitespace(value);
  if (!normalized) return [];
  const withoutParens = normalized.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  return uniqCaseInsensitive(
    [normalized, withoutParens]
      .filter(Boolean)
      .flatMap((entry) => {
        const expanded = expandDiagnosisAliases(entry);
        return expanded && expanded !== normalizeText(entry)
          ? [entry, expanded]
          : [entry];
      })
  );
}

function toWordSet(value: string): Set<string> {
  return new Set(
    expandDiagnosisAliases(value)
      .split(WORD_DELIMITER)
      .map((token) => token.trim())
      .filter((token) => token && !NOISE_WORDS.has(token))
  );
}

function splitDiagnosisPhrases(value: unknown): string[] {
  const normalized = normalizeWhitespace(value);
  if (!normalized) return [];
  const phrases = normalized
    .split(DIAGNOSIS_DELIMITER)
    .map((part) => part.trim())
    .filter(Boolean);
  return uniqCaseInsensitive([normalized, ...phrases].flatMap((entry) => buildDiagnosisVariants(entry)));
}

function toDiagnosisText(value: unknown): string {
  const parsed = parseUnknown(value);
  if (Array.isArray(parsed)) {
    return uniqCaseInsensitive(
      parsed
        .map((entry) => {
          if (typeof entry === 'string') return entry;
          if (entry && typeof entry === 'object') {
            const record = entry as Record<string, unknown>;
            return normalizeWhitespace(record.diagnosis || record.label || record.name || '');
          }
          return '';
        })
        .filter(Boolean)
    ).join(', ');
  }
  if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>;
    return normalizeWhitespace(record.diagnosis || record.label || record.name || '');
  }
  return normalizeWhitespace(parsed);
}

export function scoreDiagnosisMatch(query: string, candidate: string): number {
  const queryPhrases = splitDiagnosisPhrases(query);
  const candidatePhrases = splitDiagnosisPhrases(candidate);
  if (!queryPhrases.length || !candidatePhrases.length) return 0;

  let best = 0;
  for (const left of queryPhrases) {
    for (const right of candidatePhrases) {
      const a = expandDiagnosisAliases(left);
      const b = expandDiagnosisAliases(right);
      if (!a || !b) continue;
      if (a === b) return 1;

      const aWords = toWordSet(a);
      const bWords = toWordSet(b);
      const intersection = [...aWords].filter((word) => bWords.has(word)).length;
      const union = new Set([...aWords, ...bWords]).size || 1;
      const jaccard = intersection / union;
      const containment = intersection / Math.max(1, Math.min(aWords.size || 1, bWords.size || 1));
      const hasSubstring = a.includes(b) || b.includes(a);
      const lengthDistance = Math.abs(a.length - b.length) / Math.max(a.length, b.length, 1);
      const lengthScore = 1 - lengthDistance;

      let score = jaccard * 0.55 + containment * 0.25 + lengthScore * 0.08;
      if (hasSubstring) score += 0.18;
      if (intersection > 0 && containment === 1) score += 0.08;
      best = Math.max(best, Math.min(1, score));
    }
  }

  return Number(best.toFixed(4));
}

function diagnosisKey(value: string): string {
  const phrases = normalizeWhitespace(value)
    .split(DIAGNOSIS_DELIMITER)
    .map((phrase) => expandDiagnosisAliases(phrase).split(WORD_DELIMITER).filter(Boolean).join(' '))
    .filter(Boolean);
  return [...new Set(phrases)].sort().join('|');
}

function isExactDiagnosis(query: string, candidate: string): boolean {
  const key = diagnosisKey(query);
  return key !== '' && key === diagnosisKey(candidate);
}

function normalizeInvestigations(value: unknown): string[] {
  const parsed = parseUnknown(value);
  if (Array.isArray(parsed)) {
    return uniqCaseInsensitive(
      parsed.map((entry) => normalizeWhitespace(entry)).filter(Boolean)
    );
  }
  if (typeof parsed === 'string') {
    return uniqCaseInsensitive(
      parsed
        .split(/[,;\n]+/)
        .map((entry) => entry.trim())
        .filter(Boolean)
    );
  }
  return [];
}

function extractPrescriptionDiagnosis(record: Record<string, unknown>): string {
  const direct = toDiagnosisText(record.diagnosis);
  if (direct) return direct;

  const metadata = asObject(record.metadata);
  const fromMetadata = toDiagnosisText(metadata.diagnosis);
  if (fromMetadata) return fromMetadata;

  const note = normalizeWhitespace(record.pharmacistNotes || record.notes || '');
  const match = note.match(/\bDx\s*:\s*(.+)$/i);
  return match ? match[1].trim() : '';
}

function extractFollowUpText(record: Record<string, unknown>, fallback?: string): string {
  const direct = normalizeWhitespace(
    record.followUpInstructions ||
    record.instructions ||
    record.followUp ||
    fallback ||
    ''
  );
  return direct;
}

function parseReviewDaysFromText(value: string): number | null {
  const text = normalizeText(value);
  if (!text) return null;
  const match = text.match(/(\d+)\s*(day|days|d|week|weeks|w|month|months|mo)\b/);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const unit = match[2];
  if (unit.startsWith('w')) return amount * 7;
  if (unit.startsWith('m')) return amount * 30;
  return amount;
}

function parseDateMs(value: unknown): number {
  if (!value) return 0;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

function inferReviewDays(input: {
  createdAt?: unknown;
  validUntil?: unknown;
  followUpInstructions?: string;
  followUpText?: string;
}): number | null {
  const createdAtMs = parseDateMs(input.createdAt);
  const validUntilMs = parseDateMs(input.validUntil);
  if (createdAtMs > 0 && validUntilMs > createdAtMs) {
    const diffDays = Math.round((validUntilMs - createdAtMs) / DAY_MS);
    if (diffDays > 0 && diffDays <= 365) return diffDays;
  }

  const textual = [
    input.followUpInstructions || '',
    input.followUpText || '',
  ].map((entry) => parseReviewDaysFromText(entry)).find((entry) => entry != null);

  return textual ?? null;
}

function extractDrugName(raw: unknown): string {
  if (!raw || typeof raw !== 'object') return '';
  const record = raw as Record<string, unknown>;
  return normalizeWhitespace(record.drugName || record.name || record.medicine || '');
}

function normalizeDrugKey(value: unknown): string {
  return normalizeText(value).replace(/\s+/g, ' ').trim();
}

/** A product's identity for one prescription line: equal keys are the same medicine. */
type ProductKey = (line: Record<string, unknown>) => string;

function productTokens(line: Record<string, unknown>): string[] {
  const drugId = normalizeWhitespace(line.drugId);
  const inventoryItemId = normalizeWhitespace(line.inventoryItemId);
  const name = normalizeDrugKey(extractDrugName(line));
  return [drugId && `drug:${drugId}`, inventoryItemId && `inventory:${inventoryItemId}`, name && `name:${name}`].filter(Boolean);
}

/**
 * Lines are the same product when they share the drug their stocked item links, a stocked item
 * (batch) id or a standard name, so history survives a batch change and a rename. Two different
 * linked drugs never join; a name or batch seen with both stays only with its own lines.
 */
function productIdentity(lines: Array<Record<string, unknown>>): ProductKey {
  const parent = new Map<string, string>();
  const drugOf = new Map<string, string>();
  const contested = new Set<string>();
  const find = (token: string): string => {
    const up = parent.get(token);
    if (up === undefined) {
      parent.set(token, token);
      if (token.startsWith('drug:')) drugOf.set(token, token);
      return token;
    }
    if (up === token) return token;
    const root = find(up);
    parent.set(token, root);
    return root;
  };
  for (const line of lines) {
    const [first, ...rest] = productTokens(line);
    for (const token of rest) {
      const a = find(first);
      const b = find(token);
      if (a === b) continue;
      if (drugOf.has(a) && drugOf.has(b)) {
        contested.add(token);
        continue;
      }
      parent.set(b, a);
      if (drugOf.has(b)) drugOf.set(a, drugOf.get(b)!);
    }
  }
  return (line) => {
    const [first] = productTokens(line);
    if (!first) return '';
    if (contested.has(first)) return first;
    const root = find(first);
    return drugOf.get(root) ?? root;
  };
}

function linesOf(records: unknown[] | undefined, ...fields: string[]): Array<Record<string, unknown>> {
  return (records || [])
    .filter((record): record is Record<string, unknown> => Boolean(record && typeof record === 'object'))
    .flatMap((record) => normalizeItems(fields.map((field) => record[field]).find(Boolean)));
}

/**
 * @cc [owner:nareshshah139,label:integrity] suggested-items-never-alias-caller-data
 * Prescription items returned in a suggestion MUST be copies of the supplied records, so editing a
 * suggested item (dose, frequency) never changes the patient history or prescription list it was
 * learned from, and building a suggestion MUST NOT mutate its inputs.
 */
function normalizeItems(value: unknown): Array<Record<string, unknown>> {
  return asArray(value)
    .map((entry) => (entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null))
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && extractDrugName(entry)))
    .map((entry) => ({ ...entry }));
}

function buildSignature(items: Array<Record<string, unknown>>, productKey: ProductKey): string {
  return items.map((item) => buildMedicationSignature(item, productKey)).sort().join('\n');
}

function extractComboDrugNames(items: Array<Record<string, unknown>>): string[] {
  return uniqCaseInsensitive(items.map((entry) => extractDrugName(entry)).filter(Boolean));
}

const REGIMEN_FIELDS: ReadonlyArray<readonly string[]> = [
  ['dosage'],
  ['dosageUnit'],
  ['frequency'],
  ['dosePattern', 'dose_pattern'],
  ['timing'],
  ['duration'],
  ['durationUnit'],
  ['instructions'],
  ['route'],
  ['notes'],
  ['applicationSite'],
  ['applicationAmount'],
  ['dayPart'],
  ['leaveOn'],
  ['washOffAfterMinutes'],
  ['taperSchedule'],
  ['weightMgPerKgPerDay'],
  ['calculatedDailyDoseMg'],
  ['pregnancyWarning'],
  ['photosensitivityWarning'],
  ['foodInstructions'],
  ['pulseRegimen'],
];

function regimenValue(item: Record<string, unknown>, names: readonly string[]): string {
  const value = names.map((name) => item[name]).find((entry) => entry !== undefined && entry !== null && entry !== '');
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return normalizeWhitespace(value).toLowerCase();
}

function buildMedicationSignature(item: Record<string, unknown>, productKey: ProductKey): string {
  return JSON.stringify([productKey(item), ...REGIMEN_FIELDS.map((names) => regimenValue(item, names))]);
}

function mostCommonString(values: string[]): string {
  const counts = new Map<string, { value: string; count: number }>();
  for (const raw of values) {
    const value = normalizeWhitespace(raw);
    if (!value) continue;
    const key = value.toLowerCase();
    const current = counts.get(key);
    if (current) current.count += 1;
    else counts.set(key, { value, count: 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count)[0]?.value || '';
}

function mostCommonNumber(values: Array<number | null>): number | null {
  const counts = new Map<number, number>();
  for (const value of values) {
    if (!Number.isFinite(value) || value == null || value <= 0) continue;
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  const winner = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return winner ? winner[0] : null;
}

function mergeInvestigations(records: FlatPlanRecord[]): string[] {
  const counts = new Map<string, { value: string; count: number }>();
  for (const record of records) {
    for (const value of uniqCaseInsensitive(record.investigations)) {
      const key = value.toLowerCase();
      const current = counts.get(key);
      if (current) current.count += 1;
      else counts.set(key, { value, count: 1 });
    }
  }

  const threshold = records.length >= 3 ? Math.ceil(records.length / 2) : 1;
  const picked = [...counts.values()]
    .filter((entry) => entry.count >= threshold)
    .sort((a, b) => b.count - a.count)
    .map((entry) => entry.value);

  return picked.length ? picked : (records[0]?.investigations || []);
}

/**
 * @cc [owner:nareshshah139,label:safety] patient-history-plans-are-patient-scoped-and-attributed
 * A plan learned from patient history MUST come only from the supplied patientVisits, MUST skip the
 * visit being edited, and MUST describe a visit by another doctor as the patient's history rather
 * than as this doctor's own plan, so no other patient's or doctor's prescriptions are presented as
 * the current doctor's.
 */
function buildPatientRecord(
  visit: Record<string, unknown>,
  diagnosis: string,
  currentVisitId: string | null | undefined,
  doctorId: string | undefined,
  productKey: ProductKey
): FlatPlanRecord | null {
  if (normalizeWhitespace(visit.id) === normalizeWhitespace(currentVisitId || '')) return null;
  const items = normalizeItems(visit.prescriptionItems || visit.items);
  if (!items.length) return null;

  const diagnosisText = toDiagnosisText(visit.diagnosis);
  const diagnosisScore = scoreDiagnosisMatch(diagnosis, diagnosisText);
  if (diagnosisScore < MIN_DIAGNOSIS_SCORE) return null;

  const planSummary = asObject(visit.planSummary);
  const prescriptionMeta = asObject(visit.prescriptionMeta);
  const followUpInstructions = extractFollowUpText(
    {
      followUpInstructions: planSummary.followUpInstructions || prescriptionMeta.followUpInstructions,
      followUp: planSummary.followUp,
    },
    ''
  );
  const reviewDays = inferReviewDays({
    createdAt: visit.createdAt,
    validUntil: prescriptionMeta.validUntil,
    followUpInstructions,
    followUpText: normalizeWhitespace(planSummary.followUp),
  });
  const investigations = normalizeInvestigations(planSummary.investigations);
  const sameDoctor = normalizeWhitespace(visit.doctorId || asObject(visit.doctor).id) === normalizeWhitespace(doctorId || '');
  const createdAtMs = parseDateMs(visit.createdAt);
  const recentBoost = createdAtMs > 0
    ? Math.max(0, 0.16 - Math.min(0.12, ((Date.now() - createdAtMs) / DAY_MS) / 365))
    : 0;

  return {
    sourceKind: 'patient-last-plan',
    sourceLabel: sameDoctor
      ? 'Auto-filled from this patient’s last similar plan'
      : 'Auto-filled from this patient’s similar visit history',
    diagnosisText,
    diagnosisScore,
    exactDiagnosis: isExactDiagnosis(diagnosis, diagnosisText),
    confidence: Math.min(0.99, diagnosisScore * 0.78 + recentBoost + (sameDoctor ? 0.08 : 0) + Math.min(0.08, items.length * 0.02)),
    evidenceCount: 1,
    items,
    investigations,
    followUpInstructions,
    reviewDays,
    comboDrugNames: extractComboDrugNames(items),
    signature: buildSignature(items, productKey),
    createdAtMs,
  };
}

function buildTemplateRecord(
  template: Record<string, unknown>,
  diagnosis: string,
  productKey: ProductKey
): FlatPlanRecord | null {
  const items = normalizeItems(template.items);
  if (!items.length) return null;

  const metadata = asObject(template.metadata);
  const diagnosisText = toDiagnosisText(metadata.diagnosis || template.diagnosis);
  const diagnosisScore = scoreDiagnosisMatch(diagnosis, diagnosisText);
  if (diagnosisScore < 0.55) return null;

  const followUpInstructions = extractFollowUpText(metadata, '');
  const reviewDays = inferReviewDays({
    followUpInstructions,
    followUpText: normalizeWhitespace(metadata.reviewDate || metadata.review || metadata.followUpDays),
  });

  return {
    sourceKind: 'doctor-template',
    sourceLabel: normalizeWhitespace(template.name)
      ? `Auto-filled from saved order set: ${normalizeWhitespace(template.name)}`
      : 'Auto-filled from a saved order set',
    diagnosisText,
    diagnosisScore,
    exactDiagnosis: isExactDiagnosis(diagnosis, diagnosisText),
    confidence: Math.min(0.94, diagnosisScore * 0.82 + Math.min(0.1, items.length * 0.025)),
    evidenceCount: 1,
    items,
    investigations: normalizeInvestigations(metadata.investigations),
    followUpInstructions,
    reviewDays,
    comboDrugNames: extractComboDrugNames(items),
    signature: buildSignature(items, productKey),
    createdAtMs: parseDateMs(template.updatedAt || template.createdAt),
  };
}

function buildDoctorPatternRecords(
  prescriptions: unknown[],
  diagnosis: string,
  productKey: ProductKey
): FlatPlanRecord[] {
  const rawRecords = prescriptions
    .map((entry) => (entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null))
    .filter((entry): entry is Record<string, unknown> => Boolean(entry))
    .map<FlatPlanRecord | null>((record) => {
      const items = normalizeItems(record.items);
      const diagnosisText = extractPrescriptionDiagnosis(record);
      const metadata = asObject(record.metadata);
      const diagnosisScore = scoreDiagnosisMatch(diagnosis, diagnosisText);
      if (!items.length || diagnosisScore < MIN_DIAGNOSIS_SCORE) return null;

      const followUpInstructions = extractFollowUpText(
        {
          followUpInstructions: record.followUpInstructions || metadata.followUpInstructions,
          instructions: record.instructions,
        },
        ''
      );

      return {
        sourceKind: 'doctor-pattern' as const,
        sourceLabel: '',
        diagnosisText,
        diagnosisScore,
        exactDiagnosis: isExactDiagnosis(diagnosis, diagnosisText),
        confidence: 0,
        evidenceCount: 1,
        items,
        investigations: normalizeInvestigations(metadata.investigations),
        followUpInstructions,
        reviewDays: inferReviewDays({
          createdAt: record.createdAt || asObject(record.visit).createdAt,
          validUntil: record.validUntil,
          followUpInstructions,
        }),
        comboDrugNames: extractComboDrugNames(items),
        signature: buildSignature(items, productKey),
        createdAtMs: parseDateMs(record.createdAt || asObject(record.visit).createdAt),
      } satisfies FlatPlanRecord;
    })
    .filter((record): record is FlatPlanRecord => Boolean(record));

  const grouped = new Map<string, FlatPlanRecord[]>();
  for (const record of rawRecords) {
    const key = record.signature || `single:${record.createdAtMs}`;
    const bucket = grouped.get(key) || [];
    bucket.push(record);
    grouped.set(key, bucket);
  }

  return [...grouped.values()]
    .map((group) => {
      const representative = [...group].sort((a, b) => {
        if (a.exactDiagnosis !== b.exactDiagnosis) return a.exactDiagnosis ? -1 : 1;
        if (b.diagnosisScore !== a.diagnosisScore) return b.diagnosisScore - a.diagnosisScore;
        return b.createdAtMs - a.createdAtMs;
      })[0];
      const avgScore = group.reduce((sum, record) => sum + record.diagnosisScore, 0) / group.length;
      const advisors = representative.exactDiagnosis ? group.filter((record) => record.exactDiagnosis) : group;
      const followUpInstructions = mostCommonString(advisors.map((record) => record.followUpInstructions)) || representative.followUpInstructions;
      const reviewDays = mostCommonNumber(advisors.map((record) => record.reviewDays)) ?? representative.reviewDays;
      const evidenceCount = group.length;

      return {
        ...representative,
        sourceLabel: evidenceCount > 1
          ? `Learned from ${evidenceCount} similar prescriptions`
          : 'Auto-filled from your most recent similar prescription',
        confidence: Math.min(
          0.96,
          avgScore * 0.62 +
            Math.min(0.26, Math.max(0, evidenceCount - 1) * 0.09) +
            Math.min(0.08, representative.items.length * 0.02)
        ),
        evidenceCount,
        followUpInstructions,
        reviewDays,
        investigations: mergeInvestigations(advisors),
      };
    })
    .sort((a, b) => {
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      return b.createdAtMs - a.createdAtMs;
    });
}

function buildPatientMedicationRecords(input: {
  visits: unknown[];
  diagnosis: string;
  product: string;
  productKey: ProductKey;
  currentVisitId?: string | null;
  doctorId?: string;
}): FlatMedicationRecord[] {
  return (input.visits || [])
    .map((entry) => (entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null))
    .filter((entry): entry is Record<string, unknown> => Boolean(entry))
    .flatMap((visit) => {
      if (normalizeWhitespace(visit.id) === normalizeWhitespace(input.currentVisitId || '')) return [];
      const diagnosisText = toDiagnosisText(visit.diagnosis);
      const diagnosisScore = scoreDiagnosisMatch(input.diagnosis, diagnosisText);
      if (diagnosisScore < MIN_DIAGNOSIS_SCORE) return [];

      const sameDoctor = normalizeWhitespace(visit.doctorId || asObject(visit.doctor).id) === normalizeWhitespace(input.doctorId || '');
      const createdAtMs = parseDateMs(visit.createdAt);
      const recentBoost = createdAtMs > 0
        ? Math.max(0, 0.14 - Math.min(0.1, ((Date.now() - createdAtMs) / DAY_MS) / 365))
        : 0;

      return normalizeItems(visit.prescriptionItems || visit.items)
        .filter((item) => input.productKey(item) === input.product)
        .map<FlatMedicationRecord>((item) => ({
          sourceKind: 'patient-last-plan',
          sourceLabel: sameDoctor
            ? `Usual sig from this patient’s last similar ${extractDrugName(item)} plan`
            : `Usual sig from this patient’s similar ${extractDrugName(item)} history`,
          diagnosisText,
          diagnosisScore,
          confidence: Math.min(0.98, diagnosisScore * 0.8 + recentBoost + (sameDoctor ? 0.08 : 0) + 0.06),
          evidenceCount: 1,
          item,
          signature: buildMedicationSignature(item, input.productKey),
          createdAtMs,
        }));
    })
    .sort((a, b) => {
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      return b.createdAtMs - a.createdAtMs;
    });
}

function buildDoctorMedicationRecords(input: {
  prescriptions: unknown[];
  diagnosis: string;
  product: string;
  productKey: ProductKey;
}): FlatMedicationRecord[] {
  const rawRecords = (input.prescriptions || [])
    .map((entry) => (entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null))
    .filter((entry): entry is Record<string, unknown> => Boolean(entry))
    .flatMap((record) => {
      const diagnosisText = extractPrescriptionDiagnosis(record);
      const diagnosisScore = scoreDiagnosisMatch(input.diagnosis, diagnosisText);
      if (diagnosisScore < MIN_DIAGNOSIS_SCORE) return [];

      const createdAtMs = parseDateMs(record.createdAt || asObject(record.visit).createdAt);
      return normalizeItems(record.items)
        .filter((item) => input.productKey(item) === input.product)
        .map<FlatMedicationRecord>((item) => ({
          sourceKind: 'doctor-pattern',
          sourceLabel: '',
          diagnosisText,
          diagnosisScore,
          confidence: 0,
          evidenceCount: 1,
          item,
          signature: buildMedicationSignature(item, input.productKey),
          createdAtMs,
        }));
    });

  const grouped = new Map<string, FlatMedicationRecord[]>();
  for (const record of rawRecords) {
    const key = record.signature || `single:${record.createdAtMs}`;
    const bucket = grouped.get(key) || [];
    bucket.push(record);
    grouped.set(key, bucket);
  }

  return [...grouped.values()]
    .map((group) => {
      const representative = [...group].sort((a, b) => {
        if (b.diagnosisScore !== a.diagnosisScore) return b.diagnosisScore - a.diagnosisScore;
        return b.createdAtMs - a.createdAtMs;
      })[0];
      const avgScore = group.reduce((sum, record) => sum + record.diagnosisScore, 0) / group.length;
      const evidenceCount = group.length;
      return {
        ...representative,
        sourceLabel: evidenceCount > 1
          ? `Usual sig learned from ${evidenceCount} similar ${extractDrugName(representative.item)} prescriptions`
          : `Usual sig from your most recent similar ${extractDrugName(representative.item)} prescription`,
        confidence: Math.min(
          0.95,
          avgScore * 0.64 +
            Math.min(0.24, Math.max(0, evidenceCount - 1) * 0.08) +
            0.04
        ),
        evidenceCount,
      } satisfies FlatMedicationRecord;
    })
    .sort((a, b) => {
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      return b.createdAtMs - a.createdAtMs;
    });
}

function prescriptionsOfDoctor(prescriptions: unknown[] | undefined, doctorId: string | undefined): unknown[] {
  const wanted = normalizeWhitespace(doctorId);
  return (prescriptions || []).filter((entry) => {
    const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    const owner = normalizeWhitespace(record.doctorId || asObject(record.doctor).id);
    return !wanted || !owner || owner === wanted;
  });
}

function rankCandidate(candidate: FlatPlanRecord): number {
  const sourceBias =
    candidate.sourceKind === 'patient-last-plan'
      ? 0.12
      : candidate.sourceKind === 'doctor-template'
        ? 0.04
        : 0;
  return candidate.confidence + sourceBias;
}

function buildSupportingLabel(primary: FlatPlanRecord, pattern: FlatPlanRecord | null, template: FlatPlanRecord | null): string | undefined {
  if (primary.sourceKind !== 'doctor-pattern' && pattern && pattern.evidenceCount > 1 && pattern.diagnosisScore >= 0.6) {
    return `Also aligns with ${pattern.evidenceCount} recent prescriptions for similar diagnoses.`;
  }
  if (primary.sourceKind !== 'doctor-template' && template && template.diagnosisScore >= 0.72) {
    return 'Saved order-set history also points to the same pattern.';
  }
  return undefined;
}

function rankMedicationCandidate(candidate: FlatMedicationRecord): number {
  const sourceBias = candidate.sourceKind === 'patient-last-plan' ? 0.12 : 0.03;
  return candidate.confidence + sourceBias;
}

/**
 * @cc [owner:nareshshah139,label:safety] learned-regimens-group-only-identical-lines
 * Prescriptions MUST count toward one learned plan, and share its signature, only when their lines
 * agree line for line, repeats included, in medicine (any batch of it) and every regimen field a
 * line saves: dose, dose unit, frequency, dose pattern (dosePattern or dose_pattern), timing,
 * duration, duration unit, instructions, route, notes, application site and amount, day part,
 * leave-on, wash-off minutes, taper schedule, mg/kg/day, calculated daily dose, pregnancy and
 * photosensitivity warnings, food instructions and pulse regimen,
 * ignoring only case and spacing. A prescription that differs in any of them, even by a fraction
 * sign such as ½, MUST NOT raise another's evidenceCount.
 */
/**
 * @cc [owner:nareshshah139,label:safety] plan-reports-exact-or-partial-diagnosis-match
 * A suggestion MUST report diagnosisMatch exact only when the typed and source diagnoses list the
 * same diagnoses, ignoring case, spacing, punctuation, the order of the diagnoses and known
 * shorthand; a source that lists more or fewer diagnoses, a longer description of one, or the same
 * words in another order within one diagnosis MUST report partial. An exact plan MUST take its
 * follow-up, review days and investigations only from sources whose diagnosis matches exactly.
 */
/**
 * @cc [owner:nareshshah139,label:safety] ignores-other-doctors-prescriptions
 * A doctor prescription that records a doctor other than doctorId MUST NOT be learned from or
 * counted as evidence, so another doctor's pattern is never presented as the current doctor's. A
 * prescription that records no doctor, or a call without doctorId, is kept.
 */
/**
 * @cc [owner:nareshshah139,label:safety] plan-suggested-only-for-a-matching-diagnosis
 * A plan MUST be suggested only when the typed diagnosis is at least 3 characters and matches the
 * source record's diagnosis above the similarity threshold, so a different condition's drugs are
 * never prefilled; otherwise it MUST return null. Suggested items MUST come only from the supplied
 * patient visits, doctor prescriptions or templates. The caller supplies doctor-scoped
 * prescriptions and a bounded patient history; this function stores nothing.
 */
export function buildLearnedPrescriptionPlan(input: {
  diagnosis: string;
  patientVisits?: unknown[];
  doctorPrescriptions?: unknown[];
  templates?: unknown[];
  currentVisitId?: string | null;
  doctorId?: string;
}): LearnedPlanSuggestion | null {
  const diagnosis = normalizeWhitespace(input.diagnosis);
  if (diagnosis.length < 3) return null;
  const doctorPrescriptions = prescriptionsOfDoctor(input.doctorPrescriptions, input.doctorId);
  const productKey = productIdentity([
    ...linesOf(input.patientVisits, 'prescriptionItems', 'items'),
    ...linesOf(doctorPrescriptions, 'items'),
    ...linesOf(input.templates, 'items'),
  ]);

  const patientCandidate = (input.patientVisits || [])
    .map((entry) => (entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null))
    .filter((entry): entry is Record<string, unknown> => Boolean(entry))
    .map((visit) => buildPatientRecord(visit, diagnosis, input.currentVisitId, input.doctorId, productKey))
    .filter((entry): entry is FlatPlanRecord => Boolean(entry))
    .sort((a, b) => {
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      return b.createdAtMs - a.createdAtMs;
    })[0] || null;

  const templateCandidate = (input.templates || [])
    .map((entry) => (entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null))
    .filter((entry): entry is Record<string, unknown> => Boolean(entry))
    .map((template) => buildTemplateRecord(template, diagnosis, productKey))
    .filter((entry): entry is FlatPlanRecord => Boolean(entry))
    .sort((a, b) => {
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      return b.createdAtMs - a.createdAtMs;
    })[0] || null;

  const doctorPatternCandidate = buildDoctorPatternRecords(doctorPrescriptions, diagnosis, productKey)[0] || null;

  const candidates = [patientCandidate, doctorPatternCandidate, templateCandidate]
    .filter((entry): entry is FlatPlanRecord => Boolean(entry))
    .sort((a, b) => rankCandidate(b) - rankCandidate(a));

  const primary = candidates[0];
  if (!primary || primary.confidence < 0.52) return null;

  const fallbackFields = candidates.filter(
    (entry) => entry.signature !== primary.signature && (!primary.exactDiagnosis || entry.exactDiagnosis),
  );
  const followUpInstructions =
    primary.followUpInstructions ||
    fallbackFields.map((entry) => entry.followUpInstructions).find(Boolean) ||
    '';
  const reviewDays =
    primary.reviewDays ??
    fallbackFields.map((entry) => entry.reviewDays).find((entry) => entry != null) ??
    null;
  const investigations =
    primary.investigations.length > 0
      ? primary.investigations
      : (fallbackFields.map((entry) => entry.investigations).find((entry) => entry.length > 0) || []);

  return {
    sourceKind: primary.sourceKind,
    sourceLabel: primary.sourceLabel,
    supportingLabel: buildSupportingLabel(primary, doctorPatternCandidate, templateCandidate),
    diagnosisText: primary.diagnosisText,
    diagnosisMatch: primary.exactDiagnosis ? 'exact' : 'partial',
    confidence: Number(primary.confidence.toFixed(2)),
    evidenceCount: primary.evidenceCount,
    items: primary.items,
    investigations,
    followUpInstructions,
    reviewDays,
    comboDrugNames: primary.comboDrugNames,
    signature: [
      primary.sourceKind,
      primary.signature,
      primary.diagnosisText,
      reviewDays ?? '',
      investigations.join('|'),
      followUpInstructions,
    ].join('::'),
  };
}

/**
 * @cc [owner:nareshshah139,label:safety] ignores-other-doctors-prescriptions
 * A doctor prescription that records a doctor other than doctorId MUST NOT be learned from or
 * counted as evidence, so another doctor's pattern is never presented as the current doctor's. A
 * prescription that records no doctor, or a call without doctorId, is kept.
 */
/**
 * @cc [owner:nareshshah139,label:safety] suggested-sig-belongs-to-the-typed-drug
 * A suggested dose, frequency and duration MUST be learned only from entries of the typed product
 * and the same diagnosis, never from a different drug whose name merely contains it, and MUST
 * return null for a short drug name or diagnosis. A product is the drug its stocked item links,
 * else its standard name ignoring case and spacing; lines of another batch or an earlier name of
 * the same stocked item are the same product, lines linked to a different drug never are.
 */
export function buildLearnedMedicationSuggestion(input: {
  drugName: string;
  drugId?: string | null;
  inventoryItemId?: string | null;
  diagnosis: string;
  patientVisits?: unknown[];
  doctorPrescriptions?: unknown[];
  currentVisitId?: string | null;
  doctorId?: string;
}): LearnedMedicationSuggestion | null {
  const drugName = normalizeWhitespace(input.drugName);
  const diagnosis = normalizeWhitespace(input.diagnosis);
  if (drugName.length < 2 || diagnosis.length < 3) return null;
  const typed = { drugName, drugId: input.drugId, inventoryItemId: input.inventoryItemId };
  const doctorPrescriptions = prescriptionsOfDoctor(input.doctorPrescriptions, input.doctorId);
  const productKey = productIdentity([
    typed,
    ...linesOf(input.patientVisits, 'prescriptionItems', 'items'),
    ...linesOf(doctorPrescriptions, 'items'),
  ]);
  const product = productKey(typed);

  const patientCandidate = buildPatientMedicationRecords({
    visits: input.patientVisits || [],
    diagnosis,
    product,
    productKey,
    currentVisitId: input.currentVisitId,
    doctorId: input.doctorId,
  })[0] || null;

  const doctorCandidate = buildDoctorMedicationRecords({
    prescriptions: doctorPrescriptions,
    diagnosis,
    product,
    productKey,
  })[0] || null;

  const primary = [patientCandidate, doctorCandidate]
    .filter((entry): entry is FlatMedicationRecord => Boolean(entry))
    .sort((a, b) => rankMedicationCandidate(b) - rankMedicationCandidate(a))[0];

  if (!primary || primary.confidence < 0.58) return null;

  return {
    sourceKind: primary.sourceKind,
    sourceLabel: primary.sourceLabel,
    diagnosisText: primary.diagnosisText,
    confidence: Number(primary.confidence.toFixed(2)),
    evidenceCount: primary.evidenceCount,
    item: { ...primary.item },
    signature: [
      primary.sourceKind,
      primary.signature,
      primary.diagnosisText,
    ].join('::'),
  };
}
