import { preserveInvoiceTotals, printedHeaderAmounts } from '@/lib/purchase-invoice-totals';

describe('printed header amounts of a purchase bill', () => {
  // Footer of a real combined-GST% distributor bill: one GST total, no CGST/SGST/IGST printed.
  const combined = { grossAmount: 69109.66, taxableAmount: 69109.66, totalCgst: 0, totalSgst: 0, totalIgst: 0, totalGst: 12439.74, netPayable: 81549 };
  const calculated = { grossAmount: 69109.66, taxableAmount: 69109.66, totalCgst: 6219.87, totalSgst: 6219.87, totalIgst: 0, totalGst: 12439.74, netPayable: 81549, items: [] };

  it.each([['0', 0], ['null', null], ['absent', undefined]])('leaves out CGST, SGST and IGST read as %s when the bill prints only a GST total', (_, split) => {
    const keys = Object.keys(printedHeaderAmounts({ ...combined, totalCgst: split, totalSgst: split, totalIgst: split }));
    expect(keys).toEqual(['grossAmount', 'taxableAmount', 'totalGst', 'netPayable']);
  });

  it('saves the unprinted split as 0, so a reopened draft still treats it as unprinted', () => {
    const saved = preserveInvoiceTotals(calculated, combined);
    expect(saved).toMatchObject({ totalCgst: 0, totalSgst: 0, totalIgst: 0, totalGst: 12439.74, netPayable: 81549 });
    expect(Object.keys(printedHeaderAmounts(saved))).not.toContain('totalCgst');
    // A later correction to 18% on a bill first read at 12% is compared with the GST total only.
    expect(Object.keys(printedHeaderAmounts({ ...saved, totalGst: 18659.61 }))).toEqual(['grossAmount', 'taxableAmount', 'totalGst', 'netPayable']);
  });

  it.each([
    ['CGST and SGST', { totalCgst: 6219.87, totalSgst: 6219.87, totalIgst: 0 }],
    ['IGST', { totalCgst: 0, totalSgst: 0, totalIgst: 12439.74 }],
  ])('keeps every split amount when the bill prints %s', (_, split) => {
    expect(Object.keys(printedHeaderAmounts({ ...combined, ...split }))).toContain('totalCgst');
    expect(preserveInvoiceTotals({ ...calculated, totalCgst: 1, totalSgst: 1, totalIgst: 1 }, { ...combined, ...split })).toMatchObject(split);
  });

  it('keeps a printed 0 split on a bill without GST', () => {
    expect(Object.keys(printedHeaderAmounts({ ...combined, totalGst: 0 }))).toContain('totalCgst');
  });
});
