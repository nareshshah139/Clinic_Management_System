type Json = Record<string, unknown>;
type Draft = { requestKey: string; payload: unknown };
type Verified = Json & { at?: unknown; crop?: unknown; by?: unknown };
type VerifiedRow = Json & { base?: unknown; verified: Verified };

const isObject = (value: unknown): value is Json =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isVerifiedRow = (row: unknown): row is VerifiedRow =>
  isObject(row) && isObject(row.verified);
const verifierId = (row: VerifiedRow) =>
  isObject(row.verified.by) && typeof row.verified.by.id === 'string'
    ? row.verified.by.id
    : null;

/** The row verifications a saved intake carries: a review sidecar is the record itself, an ordinary draft holds it as `evidence`. */
function evidenceRows(requestKey: string, payload: unknown): unknown[] | null {
  const record = requestKey.startsWith('review:')
    ? payload
    : isObject(payload)
      ? payload.evidence
      : null;
  return isObject(record) && Array.isArray(record.rows) ? record.rows : null;
}

const verifiedRows = (draft: Draft) =>
  (evidenceRows(draft.requestKey, draft.payload) ?? []).filter(isVerifiedRow);

/** Stored JSON may come back with its keys in another order, so values compare by key. */
function sameValues(a: unknown, b: unknown) {
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => a[key] === b[key])
  );
}

const sameVerification = (a: VerifiedRow, b: VerifiedRow) =>
  sameValues(a.base, b.base) &&
  a.verified.at === b.verified.at &&
  a.verified.crop === b.verified.crop;

function withRows(requestKey: string, payload: Json, rows: unknown[]): Json {
  if (requestKey.startsWith('review:')) return { ...payload, rows };
  const evidence = isObject(payload.evidence) ? payload.evidence : {};
  return { ...payload, evidence: { ...evidence, rows } };
}

/**
 * @cc [owner:nareshshah139,label:security] review-verifier-server-stamp
 * Every verified row of a saved intake's evidence MUST carry its verifier as stamped here, never as the client sent it:
 * the verifier already stored for the same verification (the same values, time and crop) in a prior draft, or else the
 * authenticated actor. A verifier name or id in the client payload MUST NOT reach storage. Rows that are not verified and
 * the rest of the payload MUST be stored unchanged.
 */
export function stampVerifiers(
  requestKey: string,
  payload: unknown,
  prior: readonly Draft[],
  actorId: string,
): unknown {
  const rows = evidenceRows(requestKey, payload);
  if (!rows || !isObject(payload) || !rows.some(isVerifiedRow)) return payload;
  const known = prior.flatMap(verifiedRows).filter((row) => verifierId(row));
  const stamped = rows.map((row) => {
    if (!isVerifiedRow(row)) return row;
    const earlier = known.find((entry) => sameVerification(entry, row));
    const id = earlier ? verifierId(earlier) : actorId;
    return { ...row, verified: { ...row.verified, by: { id } } };
  });
  return withRows(requestKey, payload, stamped);
}

/** Every verifier id in the drafts' evidence. */
export function verifierIds(drafts: readonly Draft[]): string[] {
  return drafts.flatMap(verifiedRows).flatMap((row) => verifierId(row) ?? []);
}

/**
 * @cc [owner:nareshshah139,label:product] review-verifier-names
 * Reading saved evidence MUST name each stamped verifier with that user's display name, and MUST leave a verifier whose
 * user is not found unnamed rather than drop the verification.
 */
export function nameVerifiers<T extends Draft>(
  draft: T,
  names: ReadonlyMap<string, { name: string }>,
): T {
  const rows = evidenceRows(draft.requestKey, draft.payload);
  if (!rows || !isObject(draft.payload) || !verifierIds([draft]).length)
    return draft;
  const named = rows.map((row) => {
    const id = isVerifiedRow(row) ? verifierId(row) : null;
    if (!isVerifiedRow(row) || !id) return row;
    const name = names.get(id)?.name;
    return {
      ...row,
      verified: { ...row.verified, by: name ? { id, name } : { id } },
    };
  });
  return {
    ...draft,
    payload: withRows(draft.requestKey, draft.payload, named),
  };
}
