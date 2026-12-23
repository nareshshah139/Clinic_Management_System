import { amountsAsRead } from '@/lib/purchase-invoice-totals';

it('drops only the stand-ins of a partly read bill', () => {
  const unreadRow = { ocrFlags: ['missing_taxableAmount'], taxableAmount: 0, gstAmount: 0, lineTotal: 0 };
  const readRow = { ocrFlags: [], taxableAmount: 500, gstAmount: 90, lineTotal: 590 };
  const rowWithPrintedGst = { ocrFlags: ['missing_taxableAmount'], taxableAmount: 0, gstAmount: 36, lineTotal: 236 };
  const read = amountsAsRead({
    ocrFlags: ['missing_taxableAmount'], grossAmount: 500, taxableAmount: 500, totalGst: 306, totalCgst: 153, totalSgst: 153, netPayable: 2006,
    items: [unreadRow, readRow, rowWithPrintedGst],
  });

  expect(read).toEqual({
    ocrFlags: ['missing_taxableAmount'], totalGst: 306, totalCgst: 153, totalSgst: 153, netPayable: 2006,
    items: [{ ocrFlags: ['missing_taxableAmount'] }, readRow, { ocrFlags: ['missing_taxableAmount'], gstAmount: 36, lineTotal: 236 }],
  });
});

it('keeps printed zeros on a bill whose amounts were read', () => {
  const draft = { ocrFlags: [], grossAmount: 0, taxableAmount: 0, totalGst: 0, items: [{ ocrFlags: [], taxableAmount: 0, gstAmount: 0, lineTotal: 0 }] };
  expect(amountsAsRead(draft)).toEqual(draft);
});
