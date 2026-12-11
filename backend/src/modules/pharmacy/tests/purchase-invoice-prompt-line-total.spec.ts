import { PURCHASE_INVOICE_EXTRACTION_PROMPT, PURCHASE_INVOICE_VERIFICATION_PROMPT } from '../purchase-invoice-ocr.prompts';

describe('purchase invoice OCR prompts: unprinted line totals', () => {
  it.each([
    ['extraction', PURCHASE_INVOICE_EXTRACTION_PROMPT],
    ['verification', PURCHASE_INVOICE_VERIFICATION_PROMPT],
  ])('the %s prompt leaves an unprinted line total null and never asks the model to derive it', (_name, prompt) => {
    expect(prompt).toContain('Leave lineTotal null when the row prints no GST-inclusive total');
    expect(prompt).not.toMatch(/unprinted line[^.;]*lineTotal[^.;]*derive|derive[^.;]*lineTotal/i);
  });
});
