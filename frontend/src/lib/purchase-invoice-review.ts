export type PurchaseReviewIssue = {
  catalogueReason?: 'missing' | 'ambiguous' | 'incomplete';
  missingFields?: readonly string[];
  key: string;
  message: string;
  label: string;
  help: string;
  field?: string;
  target?: string;
  /** The target is a cell of the issue's row (an id suffix after the row's local id), though no single field is to blame. */
  rowTarget?: boolean;
  lineIndex?: number;
  requiresUpload?: boolean;
  uploadLabel?: { text: string; accessibleName: string };
  category?: 'manual' | 'supplier' | 'product' | 'totals' | 'historical';
};

function reachPurchaseElement(target: HTMLElement) {
  for (let parent: HTMLElement | null = target; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
    if (parent.hidden && 'revealOnFocus' in parent.dataset) parent.hidden = false;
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

const fields = [
  ['billType', 'bill type', 'bill-type', /bill.?type|cash or credit/i],
  ['distributorGstin', 'supplier GSTIN', 'distributor-gstin', /distributor.?gstin|supplier.*gstin/i],
  ['distributorName', 'supplier', 'distributor-name', /distributor.?name/i],
  ['distributorDlNo', 'supplier drug license', 'distributor-dl', /distributor.?dl/i],
  ['invoiceNumber', 'invoice number', 'invoice-number', /invoice.?number/i],
  ['goodsReceivedDate', 'goods received date', 'goods-date', /goods.?received/i],
  ['dueDate', 'due date', 'due-date', /due.?date/i],
  ['netPayable', 'net payable', 'invoice-reported-netPayable', /independent_read_disagrees_net.?payable/i],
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
] as const;

/**
 * @cc [owner:nareshshah139,label:accessibility] purchase-structured-field-target
 * Known structured fields MUST resolve through the same registry as legacy issues. Unknown fields MUST NOT create arbitrary DOM targets.
 */
export function purchaseReviewField(field: string, lineIndex?: number) {
  const entry = fields.find(([key]) => key === field);
  return entry ? { field: entry[0], label: entry[1], target: entry[2], lineIndex } : undefined;
}

/** Words for keys the field registry does not target: printed totals, rates and the other amounts a flag or check may name. */
const KEY_WORDS: Record<string, string> = {
  taxableAmount: 'taxable amount', grossAmount: 'gross amount', totalGst: 'GST total', totalCgst: 'CGST total', totalSgst: 'SGST total',
  totalIgst: 'IGST total', lineTotal: 'line total', gstAmount: 'GST amount', items: 'line items', oldMrp: 'old MRP', expiryYear: 'expiry',
  discountPercent: 'discount %', specialDiscountPercent: 'special discount %', schemeAmount: 'scheme amount', cgstPercent: 'CGST %',
  sgstPercent: 'SGST %', igstPercent: 'IGST %', ocrConfidence: 'OCR confidence',
};

/**
 * @cc [owner:nareshshah139,label:accessibility] purchase-field-words
 * A field key MUST read as the words a person uses: the registry's label, else the known amount's words, else the key
 * split at its capitals and underscores in lower case ("dueDate" → "due date", "netPayable" → "net payable").
 */
export function fieldWords(key: string) {
  return purchaseReviewField(key)?.label ?? KEY_WORDS[key] ?? key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
}

const MACHINE_KEY = /^[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+$/;
const KEY_WORD = /\b(?:[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+|[a-z]+(?:[A-Z][a-z0-9]*)+)\b/g;
const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/**
 * @cc [owner:nareshshah139,label:accessibility] purchase-issue-plain-words
 * Issue text shown to a person MUST be plain words. A flag key MUST become a sentence: `missing_<field>` reads
 * "<Field> is missing.", a second-read, uncertain or invalid flag reads "Check <field>.", any other key its words. A key
 * inside a sentence MUST read as its words ("schemeAmount must be…" → "scheme amount must be…"). Other text MUST pass
 * through unchanged.
 */
export function plainIssueText(body: string) {
  if (!MACHINE_KEY.test(body)) return body.replace(KEY_WORD, fieldWords);
  const missing = /^missing_(.+)$/i.exec(body)?.[1];
  if (missing) { const words = fieldWords(missing); return `${sentence(words)} ${words.endsWith('s') ? 'are' : 'is'} missing.`; }
  const check = /^(?:independent_read_disagrees|uncertain|invalid)_(.+)$/i.exec(body)?.[1];
  if (check) return `Check ${fieldWords(check)}.`;
  return `${sentence(fieldWords(body))}.`;
}

const POSITIVE_GST_SLABS = [5, 12, 18, 28, 40];
const RATE_REQUIRED_CHECK = /:gst-rate-(?:not-slab|missing)$/;

/** Whether an issue is a missing or non-standard GST rate on a line, which only a rate or a 0% confirmation settles. */
export const purchaseRateRequired = (issue: { key: string }) => RATE_REQUIRED_CHECK.test(issue.key);

/**
 * @cc [owner:nareshshah139,label:product;validation] purchase-line-gst-rate-settled
 * A line flagged for a non-standard or missing GST rate MUST NOT be settled by verifying the row
 * alone. It is settled only when CGST+SGST+IGST is a positive standard slab, or when staff
 * explicitly confirmed the line as 0% GST.
 */
export function purchaseRateCheckUnsettled(issue: { key: string }, values: Record<string, unknown>) {
  if (!purchaseRateRequired(issue)) return false;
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
 * Combined quantity or rate/MRP errors MUST retain their message and target the row's quantity and rate cells,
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
  if (/gst_rate_inferred_from_bill_total/i.test(body)) {
    return { ...base, category: 'manual', key: `${index ?? 'header'}:gst-rate-inferred`, label: 'GST rates', target: 'purchase-line-items',
      message: `${prefix}The GST rate was taken from the bill total, not read from each product.`,
      help: 'Compare every product\'s GST rate with the original bill. If the bill mixes rates, correct each product. Then confirm the invoice.' };
  }
  const rateCell = { target: index === undefined ? 'purchase-line-items' : 'cgst', rowTarget: index !== undefined };
  if (/gst_rate_missing/i.test(body)) {
    return { ...base, ...rateCell, category: 'manual', key: `${index ?? 'header'}:gst-rate-missing`, label: 'GST rate',
      message: `${prefix}This product shows a GST amount but no GST rate was read.`,
      help: 'Enter the product\'s GST % from the original bill. If the product really is 0% GST, tick "This product is 0% GST" under the row. Then verify the row.' };
  }
  if (/gst_rate_not_standard_slab/i.test(body)) {
    return { ...base, ...rateCell, category: 'manual', key: `${index ?? 'header'}:gst-rate-not-slab`, label: 'GST rate',
      message: `${prefix}The GST rate read from this product is not a standard GST rate, so it was left at 0%.`,
      help: 'Compare the product\'s GST % with the original bill and enter the correct rate. If the product really is 0% GST, tick "This product is 0% GST" under the row. Then verify the row.' };
  }
  if (/gst_amount_disagrees_with_rate/i.test(body)) {
    return { ...base, ...rateCell, category: 'manual', key: `${index ?? 'header'}:gst-amount-vs-rate`, label: 'GST amount',
      message: `${prefix}The GST amount printed for this product does not match its GST rate.`,
      help: 'Compare the product\'s taxable amount, GST % and GST amount with the original bill. Correct whichever was misread, then verify the row.' };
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
      field, label, target, message: prefix + message, help };
  }
  if (/total|taxable|gst|discount|rounding|rate|quantit(?:y|ies)|scheme.?amount/i.test(body)) {
    return { ...base, category: 'totals', label: index === undefined ? 'invoice totals' : 'product amounts',
      target: index === undefined ? 'review-row-totals' : 'qty', rowTarget: index !== undefined,
      message: prefix + plainIssueText(body),
      help: 'Compare the quantities, rates, discounts, taxes and printed amounts with the original. Correct the affected values, then Save & Process to check them again.' };
  }
  return { ...base, label: 'invoice details', message: prefix + plainIssueText(body),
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
