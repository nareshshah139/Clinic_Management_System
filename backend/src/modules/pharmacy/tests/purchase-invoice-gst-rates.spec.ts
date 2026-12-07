import { PharmacyPurchaseInvoiceService } from '../pharmacy-purchase-invoice.service';

describe('GST rates of a scanned purchase bill', () => {
  const scan = (raw: Record<string, unknown>) =>
    (new PharmacyPurchaseInvoiceService({} as any) as any).normalizeExtractedPurchaseDraft(raw, []);
  const row = (productName: string, taxableAmount: number, extra: Record<string, unknown> = {}) => ({
    productName, packSize: '10S', packUnitType: 'Strip', hsnCode: '30049099', batchNumber: `B-${productName}`,
    expiryMonth: 12, expiryYear: 2028, quantityPurchased: 10, freeQuantity: 0, mrp: 500,
    purchaseRate: taxableAmount / 10, taxableAmount, ...extra,
  });
  const bill = (items: Record<string, unknown>[], header: Record<string, unknown> = {}) => ({
    distributorName: 'Example Supplies', distributorGstin: '36ABCDE1234F1Z5', distributorDlNo: 'TEST-DL', invoiceNumber: 'SYN-GST', invoiceDate: '2026-12-01',
    taxableAmount: 8000, totalCgst: 720, totalSgst: 720, totalIgst: 0, totalGst: 1440, netPayable: 9440,
    items, ...header,
  });
  const rows = (extra: Record<string, unknown> = {}) => [
    row('Alpha', 4000, extra), row('Beta', 2500, extra), row('Gamma', 1500, extra),
  ];
  const rates = (draft: any) => draft.items.map((item: any) => [item.cgstPercent, item.sgstPercent, item.igstPercent]);
  const lineGst = (draft: any) => draft.items.reduce((sum: number, item: any) => sum + item.gstAmount, 0);
  const lineTotal = (draft: any) => draft.items.reduce((sum: number, item: any) => sum + item.lineTotal, 0);
  const INFERRED = 'gst_rate_inferred_from_bill_total';

  describe('rows that print no rate while the bill prints its GST total', () => {
    it.each([['absent', {}], ['null', { cgstPercent: null, sgstPercent: null, igstPercent: null }],
      ['zero', { cgstPercent: 0, sgstPercent: 0, igstPercent: 0 }]])('adds the bill GST to every row when the rates are %s', (_, extra) => {
      const draft = scan(bill(rows(extra)));
      expect(rates(draft)).toEqual([[9, 9, 0], [9, 9, 0], [9, 9, 0]]);
      expect(draft.items.map((item: any) => item.gstAmount)).toEqual([720, 450, 270]);
      expect(draft.items.map((item: any) => item.lineTotal)).toEqual([4720, 2950, 1770]);
      expect(lineGst(draft)).toBe(draft.totalGst);
      expect(lineTotal(draft)).toBe(draft.netPayable);
      expect(draft.ocrFlags).toEqual([INFERRED]);
      expect(draft.items.map((item: any) => item.ocrFlags)).toEqual([[], [], []]);
    });

    it('uses IGST when the bill prints only IGST', () => {
      const draft = scan(bill(rows(), { totalCgst: 0, totalSgst: 0, totalIgst: 1440 }));
      expect(rates(draft)).toEqual([[0, 0, 18], [0, 0, 18], [0, 0, 18]]);
      expect(lineGst(draft)).toBe(1440);
      expect(draft.ocrFlags).toEqual([INFERRED]);
    });

    it('splits a 5% bill into 2.5% CGST and SGST', () => {
      const draft = scan(bill(rows(), { totalCgst: 200, totalSgst: 200, totalGst: 400, netPayable: 8400 }));
      expect(rates(draft)).toEqual([[2.5, 2.5, 0], [2.5, 2.5, 0], [2.5, 2.5, 0]]);
      expect(lineTotal(draft)).toBe(8400);
    });
  });

  describe('rows whose printed amounts already include the tax', () => {
    const printed = [
      { gstAmount: 720, lineTotal: 4720 }, { gstAmount: 450, lineTotal: 2950 }, { gstAmount: 270, lineTotal: 1770 },
    ];
    const taxInclusive = () => [
      row('Alpha', 4000, printed[0]), row('Beta', 2500, printed[1]), row('Gamma', 1500, printed[2]),
    ];

    it('keeps each printed GST amount and line total instead of adding the tax again', () => {
      const draft = scan(bill(taxInclusive()));
      expect(rates(draft)).toEqual([[9, 9, 0], [9, 9, 0], [9, 9, 0]]);
      expect(draft.items.map((item: any) => item.gstAmount)).toEqual([720, 450, 270]);
      expect(draft.items.map((item: any) => item.lineTotal)).toEqual([4720, 2950, 1770]);
      expect(lineTotal(draft)).toBe(draft.netPayable);
    });

    it('does not add the bill GST on top of rows that read their own rates', () => {
      const draft = scan(bill(taxInclusive().map(item => ({ ...item, cgstPercent: 9, sgstPercent: 9, igstPercent: 0 }))));
      expect(rates(draft)).toEqual([[9, 9, 0], [9, 9, 0], [9, 9, 0]]);
      expect(lineGst(draft)).toBe(1440);
      expect(lineTotal(draft)).toBe(9440);
    });
  });

  describe('bills where one rate for every row would be a guess', () => {
    it('keeps each rate the rows read on a mixed-rate bill', () => {
      const mixed = [row('Alpha', 4000, { cgstPercent: 2.5, sgstPercent: 2.5 }), row('Beta', 2500, { cgstPercent: 6, sgstPercent: 6 }),
        row('Gamma', 1500, { cgstPercent: 9, sgstPercent: 9 })];
      const draft = scan(bill(mixed, { totalCgst: 385, totalSgst: 385, totalGst: 770, netPayable: 8770 }));
      expect(rates(draft)).toEqual([[2.5, 2.5, 0], [6, 6, 0], [9, 9, 0]]);
    });

    it('keeps the rate of the one row that read it and leaves the others alone', () => {
      const draft = scan(bill([row('Alpha', 4000, { cgstPercent: 9, sgstPercent: 9 }), row('Beta', 2500), row('Gamma', 1500)]));
      expect(rates(draft)).toEqual([[9, 9, 0], [0, 0, 0], [0, 0, 0]]);
    });

    it('leaves rows at 0% when the bill prints no GST', () => {
      const draft = scan(bill(rows(), { totalCgst: 0, totalSgst: 0, totalGst: 0, netPayable: 8000 }));
      expect(rates(draft)).toEqual([[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
      expect(lineTotal(draft)).toBe(8000);
    });

    it('leaves rows at 0% when the printed GST fits no standard rate', () => {
      const draft = scan(bill(rows(), { totalCgst: 500, totalSgst: 500, totalGst: 1000, netPayable: 9000 }));
      expect(rates(draft)).toEqual([[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
    });

    it('leaves rows at 0% when the rows do not add up to the printed taxable amount', () => {
      const draft = scan(bill(rows().slice(0, 2), { taxableAmount: 8000 }));
      expect(rates(draft)).toEqual([[0, 0, 0], [0, 0, 0]]);
    });
  });

  describe('a rate that only the bill total supports', () => {
    it('flags a mixed 5% and 18% bill whose total lands on one slab, so it cannot pass as verified', () => {
      const draft = scan(bill([row('Alpha', 600), row('Beta', 700)], {
        taxableAmount: 1300, totalCgst: 78, totalSgst: 78, totalGst: 156, netPayable: 1456,
      }));
      expect(rates(draft)).toEqual([[6, 6, 0], [6, 6, 0]]);
      expect(draft.items.map((item: any) => item.gstAmount)).toEqual([72, 84]);
      expect(lineTotal(draft)).toBe(draft.netPayable);
      expect(draft.ocrFlags).toEqual([INFERRED]);
    });

    it.each([
      ['every row reads its own rate', rows({ cgstPercent: 9, sgstPercent: 9 }), {}],
      ['the bill prints no GST', rows(), { totalCgst: 0, totalSgst: 0, totalGst: 0, netPayable: 8000 }],
      ['the printed GST fits no standard rate', rows(), { totalCgst: 500, totalSgst: 500, totalGst: 1000, netPayable: 9000 }],
    ])('does not flag a bill when %s', (_, items, header) => {
      expect(scan(bill(items, header)).ocrFlags).toEqual([]);
    });

    it('keeps the flag beside the flags the model raised', () => {
      expect(scan(bill(rows(), { ocrFlags: ['uncertain_bill_type'] })).ocrFlags).toEqual(['uncertain_bill_type', INFERRED]);
    });
  });

  describe('a bill total that does not say which tax it is', () => {
    it.each([
      ['no CGST, SGST or IGST', { totalCgst: 0, totalSgst: 0, totalIgst: 0 }],
      ['null components', { totalCgst: null, totalSgst: null, totalIgst: null }],
      ['components left out', { totalCgst: undefined, totalSgst: undefined, totalIgst: undefined }],
    ])('does not choose CGST and SGST or IGST when the bill prints only a total GST with %s', (_, components) => {
      const draft = scan(bill(rows(), { ...components, totalGst: 1440 }));
      expect(rates(draft)).toEqual([[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
      expect(draft.ocrFlags).toEqual([]);
    });

    it('does not choose a type from the GST amounts the rows print', () => {
      const printed = [{ gstAmount: 720, lineTotal: 4720 }, { gstAmount: 450, lineTotal: 2950 }, { gstAmount: 270, lineTotal: 1770 }];
      const items = [row('Alpha', 4000, printed[0]), row('Beta', 2500, printed[1]), row('Gamma', 1500, printed[2])];
      const draft = scan(bill(items, { totalCgst: 0, totalSgst: 0, totalIgst: 0 }));
      expect(rates(draft)).toEqual([[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
      expect(draft.items.map((item: any) => item.gstAmount)).toEqual([720, 450, 270]);
    });

    it('does not choose a type when the bill prints both CGST and SGST and IGST', () => {
      const draft = scan(bill(rows(), { totalCgst: 360, totalSgst: 360, totalIgst: 720 }));
      expect(rates(draft)).toEqual([[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
      expect(draft.ocrFlags).toEqual([]);
    });
  });
});
