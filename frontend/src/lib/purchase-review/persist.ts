import type { ReviewState, RowEvidence, RowValues, Verifier } from './model';

/** Row verifications saved beside an invoice revision. Line rows are keyed by position. The server stamps each verifier. */
export type EvidenceRecord = {
  version: 1;
  revision: string;
  rows: { key: 'header' | number; base: RowValues; verified: RowEvidence['verified'] }[];
};

export function encodeEvidence(state: Pick<ReviewState, 'lines' | 'evidence'>, revision: string): EvidenceRecord {
  const rows: EvidenceRecord['rows'] = [];
  const header = state.evidence.header;
  if (header) rows.push({ key: 'header', base: header.base, verified: header.verified });
  state.lines.forEach((line, index) => {
    const evidence = state.evidence[line.localId];
    if (evidence) rows.push({ key: index, base: evidence.base, verified: evidence.verified });
  });
  return { version: 1, revision, rows };
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isValues = (value: unknown): value is RowValues => isRecord(value) && Object.values(value).every(entry => typeof entry === 'string');
const isVerifier = (value: unknown): value is Verifier =>
  isRecord(value) && typeof value.id === 'string' && value.id !== '' && (value.name === undefined || typeof value.name === 'string');
const isVerified = (value: unknown): value is RowEvidence['verified'] =>
  value === null || (isRecord(value) && typeof value.crop === 'boolean' && typeof value.at === 'string' && (value.by === undefined || isVerifier(value.by)));
const verified = (value: RowEvidence['verified']): RowEvidence['verified'] =>
  value && { crop: value.crop, at: value.at, ...(value.by ? { by: { id: value.by.id, ...(value.by.name ? { name: value.by.name } : {}) } } : {}) };

/** Anything that is not a well-formed record decodes to null, so a bad record only costs red rows. */
export function decodeEvidence(raw: unknown): EvidenceRecord | null {
  if (!isRecord(raw) || raw.version !== 1 || typeof raw.revision !== 'string' || !Array.isArray(raw.rows)) return null;
  const rows: EvidenceRecord['rows'] = [];
  for (const row of raw.rows) {
    if (!isRecord(row) || !isValues(row.base) || !isVerified(row.verified)) return null;
    if (row.key !== 'header' && !(typeof row.key === 'number' && Number.isInteger(row.key) && row.key >= 0)) return null;
    rows.push({ key: row.key, base: row.base, verified: verified(row.verified) });
  }
  return { version: 1, revision: raw.revision, rows };
}
