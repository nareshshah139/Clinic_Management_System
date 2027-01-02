export type PurchaseReviewIssue = {
  catalogueReason?: 'missing' | 'ambiguous' | 'incomplete';
  missingFields?: readonly string[];
  key: string;
  message: string;
  label: string;
  help: string;
  field?: string;
  target?: string;
  lineIndex?: number;
  requiresUpload?: boolean;
  needsEdit?: boolean;
  uploadLabel?: { text: string; accessibleName: string };
  category?: 'manual' | 'supplier' | 'product' | 'totals' | 'historical';
};

export type PurchaseCheckStop = { id: string; issue: PurchaseReviewIssue };

/**
 * @cc [owner:nareshshah139,label:state] purchase-check-navigation-index
 * Checks MUST be derived from current issues in header/row order, deduplicated by field and
 * identified by stable row ID. Missing rows MUST be omitted; navigation grants no review evidence.
 */
export function purchaseCheckStops(headerFlags: string[], rows: readonly { localId: string; flags: string[] }[], corrections: readonly PurchaseReviewIssue[]): PurchaseCheckStop[] {
  const issues = [
    ...headerFlags.map(flag => purchaseReviewIssue(flag)),
    ...rows.flatMap((row, index) => row.flags.map(flag => ({ ...purchaseReviewIssue(flag, index), lineIndex: index }))),
    ...corrections,
  ].sort((a, b) => (a.lineIndex ?? -1) - (b.lineIndex ?? -1));
  const stops = new Map<string, PurchaseCheckStop>();
  for (const issue of issues) {
    const scope = issue.lineIndex === undefined ? 'header' : rows[issue.lineIndex]?.localId;
    if (!scope) continue;
    const id = `${scope}:${issue.field || issue.key.slice(issue.key.indexOf(':') + 1)}`;
    if (!stops.has(id)) stops.set(id, { id, issue });
  }
  return [...stops.values()];
}

export const TYPING_TARGET = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="searchbox"], [role="spinbutton"], [role="listbox"], [role="menu"]';

function reachPurchaseElement(target: HTMLElement) {
  for (let parent: HTMLElement | null = target; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  if (!target.matches('input, select, textarea, button, a, [tabindex]')) target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: 'center', behavior: 'instant' });
}

/**
 * @cc [owner:nareshshah139,label:accessibility] purchase-correction-target-visible
 * Jumping to a correction MUST open enclosing disclosures and focus the field or section.
 * Missing targets MUST remain a no-op and MUST NOT change invoice data.
 */
export function focusPurchaseField(id: string) {
  const target = document.getElementById(id);
  if (target) reachPurchaseElement(target);
}

/**
 * @cc [owner:nareshshah139,label:accessibility] purchase-check-stop-ring
 * Every field a check can reach from the keyboard MUST sit inside an element with this class, so the
 * label stop that `focusPurchaseCheckStop` focuses shows a visible ring around the label and its field.
 */
export const CHECK_STOP_RING = "rounded-md [&_label:focus]:outline-none has-[label:focus]:outline-2 has-[label:focus]:outline-offset-4 has-[label:focus]:outline-info";

/**
 * @cc [owner:nareshshah139,label:accessibility] purchase-check-stop-never-editable
 * Reaching a check from the keyboard MUST open enclosing disclosures and focus a non-editable stop:
 * the field's own label when the target is an editable control, the target itself otherwise. It MUST
 * NOT put the caret in a field, so a key pressed straight after cannot type into it. Enter or Tab on
 * that label MUST move focus to its field, even when a source link sits between them; when the field
 * is disabled, Tab MUST move on as usual instead of keeping focus on the label. Missing targets
 * MUST remain a no-op and MUST NOT change invoice data.
 */
export function focusPurchaseCheckStop(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  if (!target.matches(TYPING_TARGET)) return reachPurchaseElement(target);
  reachPurchaseElement((target as HTMLInputElement).labels?.[0] ?? target.parentElement ?? target);
}

const SECOND_READ_VALUE = /(independent_read_disagrees_\w+)=[\w.!~*'()%-]*/gi;

export function purchaseIssueText(raw: string) {
  return raw.replace(SECOND_READ_VALUE, '$1');
}

export function purchaseBlockingIssues(issues: string[]) {
  return issues.filter(raw => {
    const body = raw.trim().replace(/^(?:(?:AUTO|OCR):\s*|Line \d+:\s*)+/i, '');
    return !!body && !/^(?:missing[_\s-]+manufacturer|manufacturer (?:is )?(?:missing|required(?: before review)?))\.?$/i.test(body);
  });
}

export function splitFlags(value: string) {
  const flags = purchaseBlockingIssues(value.split(',').map(flag => flag.trim()).filter(Boolean));
  return flags.length ? flags : undefined;
}

const PACK_CONFLICT = /^(?:line \d+:?\s+)?printed pack\b.*\bconflicts? with\b.*\bproduct\b/i;

const fields = [
  ['billType', 'bill type', 'bill-type', /bill.?type|cash or credit/i],
  ['distributorGstin', 'supplier GSTIN', 'distributor-gstin', /distributor.?gstin|supplier.*gstin/i],
  ['distributorName', 'supplier', 'distributor-name', /distributor.?name/i],
  ['distributorDlNo', 'supplier drug license', 'distributor-dl', /distributor.?dl/i],
  ['invoiceNumber', 'invoice number', 'invoice-number', /invoice.?number/i],
  ['goodsReceivedDate', 'goods received date', 'goods-date', /goods.?received/i],
  ['dueDate', 'due date', 'due-date', /due.?date/i],
  ['netPayable', 'net payable', 'invoice-reported-netPayable', /(?:independent_read_disagrees|missing)_net.?payable/i],
  ['invoiceDate', 'invoice date', 'invoice-date', /invoice.?date/i],
  ['manufacturer', 'manufacturer', 'manufacturer', /manufacturer/i],
  ['packUnitType', 'stock unit', 'unit', /pack.?unit.?type|stock unit/i],
  ['packSize', 'pack size', 'pack-size', /pack.?size/i],
  ['productName', 'product', 'product', /product.?name|^product (?:is )?(?:required|missing)/i],
  ['hsnCode', 'HSN', 'hsn', /hsn/i],
  ['batchNumber', 'batch', 'batch', /batch/i],
  ['expiryMonth', 'expiry', 'expiry-month', /expiry/i],
  ['freeQuantity', 'free quantity', 'free-qty', /free.?quantity/i],
  ['quantityPurchased', 'purchased quantity', 'qty', /quantity.?purchased/i],
  ['purchaseRate', 'purchase rate', 'rate', /purchase.?rate/i],
  ['mrp', 'MRP', 'mrp', /mrp/i],
  ['packSize', 'pack size', 'pack-size', /^(?:uncertain[_\s-]+)?pack$/i],
  ['packSize', 'pack size', 'pack-size', PACK_CONFLICT],
] as const;

/**
 * @cc [owner:nareshshah139,label:accessibility] purchase-structured-field-target
 * Known structured fields MUST resolve through the same registry as legacy issues. Unknown fields MUST NOT create arbitrary DOM targets.
 */
export function purchaseReviewField(field: string, lineIndex?: number) {
  const entry = fields.find(([key]) => key === field);
  return entry ? { field: entry[0], label: entry[1], target: entry[2], lineIndex } : undefined;
}

const POSITIVE_GST_SLABS = [5, 12, 18, 28, 40];
const RATE_REQUIRED_CHECK = /:gst-rate-(?:not-slab|missing)$/;

/**
 * @cc [owner:nareshshah139,label:product;validation] purchase-line-gst-rate-settled
 * A line flagged for a non-standard or missing GST rate MUST NOT be confirmable by the general
 * invoice confirmation alone. It is settled only when CGST+SGST+IGST is a positive standard slab,
 * or when staff explicitly confirmed the line as 0% GST; editing a rate MUST undo that confirmation.
 */
export function purchaseRateCheckUnsettled(issue: { key: string }, values: Record<string, unknown>) {
  if (!RATE_REQUIRED_CHECK.test(issue.key)) return false;
  const rate = Math.round(['cgstPercent', 'sgstPercent', 'igstPercent'].reduce((sum, key) => sum + (Number(values[key]) || 0), 0) * 100) / 100;
  return !(POSITIVE_GST_SLABS.includes(rate) || (rate === 0 && values.gstZeroConfirmed === 'yes'));
}

/**
 * @cc [owner:nareshshah139,label:product] purchase-blocker-explanation
 * Known review issues MUST retain their specific cause and correction path. Supplier GSTIN
 * mismatches and missing product fields MUST NOT become generic matching instructions;
 * historical-stock holds MUST NOT recommend posting the invoice as a new receipt. Wrong-document
 * readings MUST request the correct supplier invoice rather than implying only pages are missing.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-expired-batch-correction
 * Expired-batch warnings MUST target expiry and retain their restriction on review and stock posting.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-joint-amount-correction
 * Combined quantity or rate/MRP errors MUST retain their message and target the amounts section,
 * rather than attributing a combined validation failure to one field.
 */
export function purchaseReviewIssue(raw: string, lineIndex?: number): PurchaseReviewIssue {
  const text = purchaseIssueText(raw).trim().replace(/^(?:(?:AUTO|OCR):\s*)+/i, '');
  const line = /^Line (\d+):\s*/i.exec(text);
  const index = line ? Number(line[1]) - 1 : lineIndex;
  const body = line ? text.slice(line[0].length) : text;
  const prefix = index === undefined ? '' : `Line ${index + 1}: `;
  const base = { lineIndex: index, key: `${index ?? 'header'}:${body.toLowerCase()}` };
  const learned = /learned_(product|manufacturer|distributor)_needs_confirmation/i.exec(body)?.[1].toLowerCase();
  if (learned) {
    const [field, label, target, subject] = learned === 'product' ? ['productName', 'learned product match', 'product', 'product name']
      : learned === 'manufacturer' ? ['manufacturer', 'learned manufacturer match', 'manufacturer', 'manufacturer']
      : ['distributorName', 'learned supplier match', 'distributor-name', 'supplier name'];
    return { ...base, key: `${index ?? 'header'}:${field}:learned`, field, label, target,
      message: `${prefix}Check the ${label}.`,
      help: `The ${subject} was corrected using earlier reviews of bills from this supplier. Compare it with the original invoice. Use Undo on the learned note to go back to what was read, or edit it, then confirm this check.` };
  }
  if (/missing_taxableAmount/i.test(body)) {
    return { ...base, category: 'manual', key: `${index ?? 'header'}:taxable-not-read`, label: 'taxable amount', target: index === undefined ? 'purchase-totals' : 'purchase-line-items',
      message: `${prefix}The taxable amount was not read from the bill.`,
      help: 'Compare the quantity, rate, discount and GST % of each product with the original bill and correct anything wrong. Taxable and GST are worked out from them. Then confirm the invoice.' };
  }
  if (/duplicate_invoice_copy_ignored/i.test(body)) {
    return { ...base, category: 'manual', key: `${index ?? 'header'}:repeated-copy`, label: 'repeated bill copy', target: 'purchase-line-items',
      message: `${prefix}This file shows the same bill more than once. Only one copy was entered.`,
      help: 'Check the products and quantities against the bill. If the bill itself lists a product twice, add the line. Then confirm the invoice.' };
  }
  if (/gst_rate_inferred_from_bill_total/i.test(body)) {
    return { ...base, category: 'manual', key: `${index ?? 'header'}:gst-rate-inferred`, label: 'GST rates', target: 'purchase-line-items',
      message: `${prefix}The GST rate was taken from the bill total, not read from each product.`,
      help: 'Compare every product\'s GST rate with the original bill. If the bill mixes rates, correct each product. Then confirm the invoice.' };
  }
  if (/gst_rate_missing/i.test(body)) {
    return { ...base, category: 'manual', key: `${index ?? 'header'}:gst-rate-missing`, label: 'GST rate', target: 'purchase-line-items',
      message: `${prefix}This product shows a GST amount but no GST rate was read.`,
      help: 'Enter the product\'s GST % from the original bill. If the product really is 0% GST, tick "This product is 0% GST" on the line. Then confirm the invoice.' };
  }
  if (/gst_rate_not_standard_slab/i.test(body)) {
    return { ...base, category: 'manual', key: `${index ?? 'header'}:gst-rate-not-slab`, label: 'GST rate', target: 'purchase-line-items',
      message: `${prefix}The GST rate read from this product is not a standard GST rate, so it was left at 0%.`,
      help: 'Compare the product\'s GST % with the original bill and enter the correct rate. If the product really is 0% GST, tick "This product is 0% GST" on the line. Then confirm the invoice.' };
  }
  if (/gst_amount_disagrees_with_rate/i.test(body)) {
    return { ...base, category: 'manual', key: `${index ?? 'header'}:gst-amount-vs-rate`, label: 'GST amount', target: 'purchase-line-items',
      message: `${prefix}The GST amount printed for this product does not match its GST rate.`,
      help: 'Compare the product\'s taxable amount, GST % and GST amount with the original bill. Correct whichever was misread, then confirm the invoice.' };
  }
  if (/\bexpired batch(?:es)?\b/i.test(body)) {
    return { ...base, key: `${index ?? 'header'}:expiryMonth:expired`, field: 'expiryMonth', label: 'expiry', target: 'expiry-month',
      message: prefix + body,
      help: 'Compare the expiry month and year with the original. Correct a misread expiry; expired goods cannot be reviewed or added to stock.' };
  }
  if (/historical invoice|historical before.*stock|already.*inventory backfill/i.test(body)) {
    return { ...base, category: 'historical', label: 'historical stock',
      message: 'This invoice may already be included in opening stock.',
      help: 'Open Stock counts to compare this bill, the opening-stock records and current physical quantities with an inventory administrator. Do not add it as a new receipt. Supplier accounting remains separate.' };
  }
  if (/Supplier GSTIN does not match the saved supplier/i.test(body)) {
    const savedGstin = /saved supplier\s*\(([^)]+)\)/i.exec(body)?.[1];
    return { ...base, category: 'supplier', key: `${index ?? 'header'}:supplier-gstin-mismatch`,
      label: 'supplier GSTIN', target: 'distributor-gstin',
      message: 'Invoice GSTIN differs from the saved supplier.',
      help: `${savedGstin ? `Saved supplier GSTIN: ${savedGstin}. ` : ''}Check both against the original. Correct the invoice if it was misread, or use Correct saved GSTIN if the supplier record is wrong. That action requires supplier-update permission. Do not change a verified GSTIN just to make it match.` };
  }
  if (/independent_read_disagrees_row_count/i.test(body)) {
    return { ...base, label: 'line items', target: 'purchase-line-items', message: 'The OCR reads disagree on the number of invoice rows.',
      help: 'Count every row against the original, including repeated products with different batches. Restore missing rows or remove extra rows before confirming this check.' };
  }
  if (/not_a_purchase_invoice/i.test(body)) {
    return { ...base, key: `${index ?? 'header'}:wrong-document`, label: 'supplier invoice', requiresUpload: true,
      uploadLabel: { text: 'Upload correct invoice', accessibleName: 'Upload correct supplier invoice' },
      message: `${prefix}This document was not recognized as a supplier purchase invoice.`, target: 'purchase-invoice-upload',
      help: 'Upload the correct supplier invoice, including every page, then scan it again. If the document is a supplier invoice and OCR misclassified it, choose Enter complete invoice manually and verify every row against the original before review.' };
  }
  if (/missing.?pages|document_completeness|pdf_truncated|PURCHASE_OCR_PAGE_LIMIT|cropped.*rows/i.test(body)) {
    return { ...base, key: `${index ?? 'header'}:pages`, label: 'complete invoice', requiresUpload: true,
      message: `${prefix}The complete invoice could not be verified.`, target: 'purchase-invoice-upload',
      help: 'Upload a clear file containing every invoice page, then extract it again before approving stock.' };
  }
  if (/confidence|independent_read_unavailable/i.test(body)) {
    return { ...base, category: 'manual', key: `${index ?? 'header'}:confidence`, label: 'invoice details',
      message: `${prefix}A person needs to check the OCR reading.`,
      help: 'Check these details against the original and resolve any corrections first. Then confirm the final review. Retrying automatic processing does not change the original confidence score.' };
  }
  if (/active saved supplier|matching name and GSTIN|saved supplier/i.test(body)) {
    return { ...base, category: 'supplier', key: `${index ?? 'header'}:supplier-match`, label: 'saved supplier', target: 'saved-purchase-supplier',
      message: 'Automatic intake could not match the supplier.',
      help: 'Use Supplier in the review checklist: check the name and GSTIN, then select an existing supplier or Save verified supplier. Save & Process checks the invoice again. Manual review is also available without saving a supplier.' };
  }
  if (/product master|drug master|master record/i.test(body)) {
    const missing = /; missing (.+)$/i.exec(body)?.[1];
    if (missing) {
      const labels: Record<string, string> = { composition1: 'composition', category: 'category', dosageForm: 'dosage form', strength: 'strength' };
      const fields = missing.split(',').map(field => labels[field.trim()] || field.trim()).join(', ');
      return { ...base, category: 'product', label: 'product details', target: 'purchase-master-matching',
        message: `${prefix}Saved product is missing ${fields}.`,
        help: 'Open Check or correct saved product details. Verify the product kind first: medicines require clinical details; cosmetics and consumables do not require composition or strength. Enter verified details, save the product, then check the invoice again.' };
    }
    return { ...base, category: 'product', label: 'product match', target: 'purchase-master-matching', message: `${prefix}Confirm the product record.`,
      help: 'Refresh Matches and confirm the correct product and pack. Manufacturer is optional, but can help distinguish similar products. Create a new product only when no matching record exists. Choose its product kind and known details here. For an incomplete saved record, use Check or correct saved product details.' };
  }
  const jointAmounts = /^(?:purchase and free quantities|quantities cannot|purchased plus free quantity|purchase rate and MRP)\b/i.test(body);
  const match = jointAmounts ? undefined : fields.find(([, , , pattern]) => pattern.test(body));
  if (match) {
    const [field, label, target] = match;
    const missing = /missing|required/i.test(body);
    const message = missing ? `${label[0].toUpperCase()}${label.slice(1)} is missing.` : `Check ${label}.`;
    let help = `Compare ${label} with the original invoice and correct it before confirming it is checked.`;
    if (field === 'billType') help = 'APPROVAL BILLS does not establish payment terms. Confirm the agreed terms, choose Cash or Credit, and enter a due date for Credit.';
    if (field === 'distributorGstin') help = 'Check the supplier GSTIN character by character against the original and the saved supplier. Do not use the buyer GSTIN.';
    if (field === 'manufacturer') help = 'Manufacturer is optional. Compare it with the original and correct it if known, or leave it blank before confirming this check.';
    if (field === 'packUnitType') help = 'Enter the stock unit for the purchased pack, such as Bottle, Tube or Strip. Check the product packaging or saved product.';
    return { ...base, key: `${index ?? 'header'}:${field}:${missing ? 'missing' : 'check'}`,
      field, label, target, message: prefix + message, help, ...(PACK_CONFLICT.test(body) && { needsEdit: true }) };
  }
  if (/total|taxable|gst|discount|rounding|rate|quantit(?:y|ies)|scheme.?amount/i.test(body)) {
    return { ...base, category: 'totals', label: index === undefined ? 'invoice totals' : 'product amounts',
      target: index === undefined ? 'purchase-totals' : 'purchase-line-items',
      message: prefix + body,
      help: 'Compare the quantities, rates, discounts, taxes and printed amounts with the original. Correct the affected values, then Save & Process to check them again.' };
  }
  return { ...base, label: 'invoice details', message: prefix + body.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2'),
    help: 'Check the original invoice, correct the affected details, then save corrections to refresh the checks.' };
}

/**
 * @cc [owner:nareshshah139,label:product] purchase-status-explains-hold
 * A failed invoice MUST be labelled from its saved blockers: historical hold, totals check,
 * corrections or manual review. Missing or unknown reasons MUST remain a review state;
 * presentation MUST NOT change approval eligibility or claim stock was added.
 */
export function purchaseInvoiceStatusLabel(invoice: { status?: string; reconciliationIssues?: string[]; unresolvedOcrFlags?: number; workflowReceiptId?: string | null }) {
  if (invoice.status === 'STOCK_COMMITTED' && invoice.workflowReceiptId) return 'Invoice posted';
  if (invoice.status === 'REVIEWED' && invoice.workflowReceiptId) return 'Ready to post bill';
  if (['RECONCILIATION_FAILED', 'OCR_REVIEW_REQUIRED'].includes(invoice.status || '')) {
    const issues = uniquePurchaseReviewIssues(invoice.reconciliationIssues || []);
    if (issues.some(issue => issue.category === 'historical')) return 'Historical stock check';
    if (issues.some(issue => issue.category === 'totals')) return 'Check invoice totals';
    if (issues.length && !invoice.unresolvedOcrFlags && issues.every(issue => issue.category === 'manual' || issue.key === 'header:supplier-match')) return 'Needs manual review';
    return issues.length ? 'Needs corrections' : 'Needs review';
  }
  return ({ DRAFT: 'Draft', REVIEWED: 'Ready to add stock', STOCK_COMMITTED: 'Stock added', CANCELLED: 'Cancelled' } as Record<string, string>)[invoice.status || 'DRAFT'] || 'Needs review';
}

export function uniquePurchaseReviewIssues(issues: string[]) {
  return [...new Map(purchaseBlockingIssues(issues).map(raw => {
    const issue = purchaseReviewIssue(raw);
    return [issue.key, issue];
  })).values()];
}

export function groupPurchaseOcrFlags(flags:string[],lineIndex?:number) {
  const groups=new Map<string,string[]>();
  for(const flag of purchaseBlockingIssues(flags)) {
    const issue=purchaseReviewIssue(flag,lineIndex);
    const key=`${issue.lineIndex ?? 'header'}:${issue.field || issue.key}`;
    groups.set(key,[...(groups.get(key)||[]),flag]);
  }
  return [...groups.values()];
}

/**
 * @cc [owner:nareshshah139,label:product] invoice-status-color-evidence
 * Only reviewed or stock-committed invoices MAY use success color. Failed invoices with
 * correction blockers MUST use error; manual-review-only or unknown outcomes MUST use review.
 * Cancelled invoices MUST remain neutral rather than appearing verified.
 */
export function purchaseInvoiceReviewTone(invoice: Parameters<typeof purchaseInvoiceStatusLabel>[0]): 'success' | 'error' | 'warning' | 'neutral' {
  if (['REVIEWED', 'STOCK_COMMITTED'].includes(invoice.status || '')) return 'success';
  if (invoice.status === 'CANCELLED') return 'neutral';
  if (['RECONCILIATION_FAILED', 'OCR_REVIEW_REQUIRED'].includes(invoice.status || '')) {
    const issues = uniquePurchaseReviewIssues(invoice.reconciliationIssues || []);
    if (issues.some(issue => issue.category !== 'manual' && issue.category !== 'historical' && issue.key !== 'header:supplier-match')) return 'error';
  }
  return 'warning';
}
