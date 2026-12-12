import { reportedHeaderAmounts } from './calc';
import type { PrintedKey, ReviewState, RowEvidence, RowValues, Verifier } from './model';

/**
 * Row verifications saved beside an invoice revision. Line rows are keyed by position. The server stamps each verifier.
 * `totalsNotPrinted` names the header totals the bill did not print, since the saved invoice stores calculated totals there.
 */
export type EvidenceRecord = {
  version: 1;
  revision: string;
  rows: { key: 'header' | number; base: RowValues; verified: RowEvidence['verified'] }[];
  totalsNotPrinted: PrintedKey[];
};

const TOTAL_KEYS = Object.keys(reportedHeaderAmounts) as PrintedKey[];

export function encodeEvidence(state: Pick<ReviewState, 'lines' | 'evidence' | 'printed'>, revision: string): EvidenceRecord {
  const rows: EvidenceRecord['rows'] = [];
  const header = state.evidence.header;
  if (header) rows.push({ key: 'header', base: header.base, verified: header.verified });
  state.lines.forEach((line, index) => {
    const evidence = state.evidence[line.localId];
    if (evidence) rows.push({ key: index, base: evidence.base, verified: evidence.verified });
  });
  return { version: 1, revision, rows, totalsNotPrinted: TOTAL_KEYS.filter(key => state.printed.header[key] === null) };
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isValues = (value: unknown): value is RowValues => isRecord(value) && Object.values(value).every(entry => typeof entry === 'string');
const isVerifier = (value: unknown): value is Verifier =>
  isRecord(value) && typeof value.id === 'string' && value.id !== '' && (value.name === undefined || typeof value.name === 'string');
const isVerified = (value: unknown): value is RowEvidence['verified'] =>
  value === null || (isRecord(value) && typeof value.crop === 'boolean' && typeof value.at === 'string' && (value.by === undefined || isVerifier(value.by)));
const verified = (value: RowEvidence['verified']): RowEvidence['verified'] =>
  value && { crop: value.crop, at: value.at, ...(value.by ? { by: { id: value.by.id, ...(value.by.name ? { name: value.by.name } : {}) } } : {}) };
const isTotalsList = (value: unknown): value is PrintedKey[] => Array.isArray(value) && value.every(key => (TOTAL_KEYS as unknown[]).includes(key));

/** Anything that is not a well-formed record decodes to null, so a bad record only costs red rows. A record saved before totals were recorded names none. */
export function decodeEvidence(raw: unknown): EvidenceRecord | null {
  if (!isRecord(raw) || raw.version !== 1 || typeof raw.revision !== 'string' || !Array.isArray(raw.rows)) return null;
  if (raw.totalsNotPrinted !== undefined && !isTotalsList(raw.totalsNotPrinted)) return null;
  const rows: EvidenceRecord['rows'] = [];
  for (const row of raw.rows) {
    if (!isRecord(row) || !isValues(row.base) || !isVerified(row.verified)) return null;
    if (row.key !== 'header' && !(typeof row.key === 'number' && Number.isInteger(row.key) && row.key >= 0)) return null;
    rows.push({ key: row.key, base: row.base, verified: verified(row.verified) });
  }
  return { version: 1, revision: raw.revision, rows, totalsNotPrinted: [...new Set(raw.totalsNotPrinted ?? [])] };
}
