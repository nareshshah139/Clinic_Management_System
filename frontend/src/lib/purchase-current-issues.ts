type Amounts = Record<string, any>;

const TOLERANCE = 1;
const money = (value: unknown) => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
};
const paise = (value: unknown) => Math.round(money(value) * 100);
const within = (expected: number, actual: unknown) => Math.abs(paise(expected) - paise(actual)) <= TOLERANCE * 100;
const sum = (items: Amounts[], key: string) => items.reduce((total, item) => total + money(item[key]), 0);

const lineRules: [RegExp, (item: Amounts) => boolean][] = [
  [/^quantity, rate and discounts do not reconcile with the taxable amount/i, item =>
    within(Number(item.quantityPurchased) * Number(item.purchaseRate) *
      (1 - (Number(item.discountPercent) + Number(item.specialDiscountPercent || 0)) / 100) - Number(item.schemeAmount || 0), item.taxableAmount)],
  [/^GST mismatch, expected/i, item =>
    within((money(item.taxableAmount) * (money(item.cgstPercent) + money(item.sgstPercent) + money(item.igstPercent))) / 100, item.gstAmount)],
  [/^line total mismatch, taxable plus GST is/i, item => within(money(item.taxableAmount) + money(item.gstAmount), item.lineTotal)],
];

const headerRules: [RegExp, (p: Amounts) => boolean][] = [
  [/^Header taxable mismatch/i, p => within(money(p.grossAmount) - ['tradeDiscount', 'specialDiscount', 'cashDiscount', 'damageAdjustment', 'visibilityAmount', 'creditDebitAdjustment']
    .reduce((total, key) => total + money(p[key]), 0), p.taxableAmount)],
  [/^Header GST mismatch/i, p => within(money(p.totalCgst) + money(p.totalSgst) + money(p.totalIgst), p.totalGst)],
  [/^Header net payable mismatch/i, p => within(money(p.taxableAmount) + money(p.totalGst) + money(p.tcsAmount) + money(p.rounding), p.netPayable)],
  [/^Line taxable sum /i, p => within(sum(p.items || [], 'taxableAmount'), p.taxableAmount)],
  [/^Line GST sum /i, p => within(sum(p.items || [], 'gstAmount'), p.totalGst)],
  [/^Line total sum /i, p => within(sum(p.items || [], 'lineTotal'), Number(p.netPayable) - money(p.tcsAmount) - money(p.rounding))],
];

/**
 * @cc [owner:nareshshah139,label:product] purchase-resolved-server-issues
 * A server reconciliation issue MUST be reported resolved only when the payload Save would send
 * satisfies the same rule within Rs 1, compared in whole paise: header taxable, GST and net, line taxable, GST and total sums,
 * and each line's taxable, GST and total. An unrecognised issue, or a line issue whose line is gone,
 * MUST stay. Once a row was removed since the save (linesMoved), every line issue MUST stay, because
 * its number may name another row. The function MUST NOT change the payload or the saved issues.
 */
export function resolvedServerIssues(issues: readonly string[], payload: Amounts, { linesMoved = false }: { linesMoved?: boolean } = {}): Set<string> {
  const items: Amounts[] = Array.isArray(payload.items) ? payload.items : [];
  const resolved = new Set<string>();
  for (const raw of issues) {
    const text = raw.trim().replace(/^(?:(?:AUTO|OCR):\s*)+/i, '');
    const header = headerRules.find(([pattern]) => pattern.test(text));
    if (header) { if (header[1](payload)) resolved.add(raw); continue; }
    const line = /^Line (\d+):\s*([\s\S]*)$/i.exec(text);
    const item = line && !linesMoved ? items[Number(line[1]) - 1] : undefined;
    const rule = line && lineRules.find(([pattern]) => pattern.test(line[2]));
    if (item && rule && rule[1](item)) resolved.add(raw);
  }
  return resolved;
}
