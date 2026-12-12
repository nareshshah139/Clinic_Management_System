export type KindLine = {
  localId: string;
  /** 1-based line number as the reviewer sees it. */
  lineNumber: number;
  productName: string;
  packSize: string;
  packUnitType: string;
  manufacturer: string;
  hsnCode: string;
  recommendedAction?: 'MATCH_EXISTING' | 'REVIEW_MATCHES' | 'CREATE_NEW';
  /** The saved products the server offered, with whether it reported their names as different. */
  candidates: readonly { drugId: string; namesDiffer: boolean }[];
};

export type CosmeticCreateGroup = {
  key: string;
  localIds: string[];
  lineNumbers: number[];
  label: string;
  hint: string;
};

const fold = (value: string | undefined | null) => (value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** HSN chapter headings 3303 to 3307 (perfumery, beauty, hair, oral and shaving preparations). */
export function isCosmeticHsn(hsn: string | undefined | null): boolean {
  const digits = (hsn ?? '').replace(/[\s.]/g, '');
  if (!/^\d{4,}$/.test(digits)) return false;
  const heading = Number(digits.slice(0, 4));
  return heading >= 3303 && heading <= 3307;
}

/**
 * A line has no saved product to weigh: the server found none, or it only offered differently named
 * products the reviewer created from this bill's lines.
 */
function noSavedCandidate(line: KindLine, createdOnBill: ReadonlySet<string>): boolean {
  if (line.recommendedAction === 'CREATE_NEW') return line.candidates.length === 0;
  return line.recommendedAction === 'REVIEW_MATCHES' && line.candidates.length > 0
    && line.candidates.every(candidate => candidate.namesDiffer && createdOnBill.has(candidate.drugId));
}

/**
 * @cc [owner:nareshshah139,label:product] purchase-cosmetic-create-shortcut
 * A one-press product kind MAY be offered only for a line whose HSN is in headings 3303 to 3307 and
 * whose server answer is CREATE_NEW with no candidate, or REVIEW_MATCHES whose every candidate has a
 * different name and was created from this bill's lines since it was loaded. The label MUST name the kind. A line
 * with a missing or other HSN, a candidate saved before this bill or with the same name, or another
 * server answer MUST get none, so medicines never do.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-create-for-identical-lines
 * Lines MAY share one create only when product name, pack, unit and manufacturer are identical after
 * trimming and case folding. A group label MUST name every line it covers, and a line that differs in
 * any of those four MUST NOT join the group. The function MUST NOT change its input.
 */
export function cosmeticCreateGroups(lines: readonly KindLine[], createdOnBill: ReadonlySet<string> = new Set()): CosmeticCreateGroup[] {
  const groups = new Map<string, CosmeticCreateGroup & { hsn: string }>();
  for (const line of lines) {
    if (!noSavedCandidate(line, createdOnBill)) continue;
    if (!isCosmeticHsn(line.hsnCode) || !fold(line.productName)) continue;
    const key = [line.productName, line.packSize, line.packUnitType, line.manufacturer].map(fold).join('\u0001');
    const group = groups.get(key);
    if (group) {
      group.localIds.push(line.localId);
      group.lineNumbers.push(line.lineNumber);
    } else {
      groups.set(key, { key, localIds: [line.localId], lineNumbers: [line.lineNumber], label: '', hint: '', hsn: line.hsnCode.trim() });
    }
  }
  return [...groups.values()].map(({ hsn, ...group }) => ({
    ...group,
    label: group.lineNumbers.length > 1
      ? `Create as cosmetic / skin care for lines ${group.lineNumbers.join(', ')}`
      : 'Create as cosmetic / skin care',
    hint: `HSN ${hsn} is skin care. Choose another kind under Create new item.`,
  }));
}
