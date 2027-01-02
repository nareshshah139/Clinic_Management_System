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

it('drops the amounts a saved draft calculated for a bill that is still unread', () => {
  const row = { ocrFlags: ['missing_taxableAmount'], cgstPercent: 9, sgstPercent: 9, igstPercent: 0 };
  const read = amountsAsRead({
    ocrFlags: ['missing_taxableAmount'], grossAmount: 500, taxableAmount: 500, totalGst: 90, totalCgst: 45, totalSgst: 45, totalIgst: 0, netPayable: 590,
    items: [{ ...row, taxableAmount: 500, gstAmount: 90, lineTotal: 590 }],
  });

  expect(read).toEqual({ ocrFlags: ['missing_taxableAmount'], netPayable: 590, items: [row] });
});

it('drops a GST total added up from only the rows that were read', () => {
  const unreadRow = { ocrFlags: ['missing_taxableAmount'], taxableAmount: 0, gstAmount: 0, lineTotal: 0 };
  const readRow = { ocrFlags: [], cgstPercent: 9, sgstPercent: 9, taxableAmount: 500, gstAmount: 90, lineTotal: 590 };
  const read = amountsAsRead({ ocrFlags: [], taxableAmount: 1000, totalGst: 90, totalCgst: 0, totalSgst: 0, totalIgst: 0, items: [unreadRow, readRow] });

  expect(read).toEqual({ ocrFlags: [], taxableAmount: 1000, items: [{ ocrFlags: ['missing_taxableAmount'] }, readRow] });
});

it('matches a calculated total on a long bill where each row is rounded', () => {
  const row = { ocrFlags: ['missing_taxableAmount'], cgstPercent: 9, sgstPercent: 9, taxableAmount: 100.05, gstAmount: 18, lineTotal: 118.05 };
  const read = amountsAsRead({ ocrFlags: [], totalGst: 720, totalCgst: 360, totalSgst: 360, items: Array.from({ length: 40 }, () => row) });

  expect(read).not.toHaveProperty('totalGst');
  expect(read).not.toHaveProperty('totalCgst');
});

