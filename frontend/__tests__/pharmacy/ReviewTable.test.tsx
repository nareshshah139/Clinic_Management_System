import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { loadReview, rowValues } from '@/lib/purchase-review/model';
import { BILLS, ReviewHost, SKIN_GSTIN_FIXED, SKIN_GSTIN_READ, type SyntheticBill } from './review-table.fixture';

const rowsNeedingVerification = () => screen.getAllByRole('group').filter(row => row.dataset.reviewRow && row.dataset.status === 'open');
const lineRow = (n: number) => screen.getByRole('group', { name: new RegExp(`^Line ${n} ·`) });
const headerRow = () => screen.getByRole('group', { name: 'Bill header' });
const totalsRow = () => screen.getByRole('group', { name: 'Totals' });
const cell = (id: string) => document.getElementById(id) as HTMLInputElement;
const totalsStatus = () => within(totalsRow()).getByRole('status');

let consoleError: jest.SpyInstance;
beforeEach(() => { consoleError = jest.spyOn(console, 'error'); });
afterEach(() => {
  // Rule 27, "no page errors": no flow below may log a React or runtime error.
  expect(consoleError).not.toHaveBeenCalled();
  consoleError.mockRestore();
});

function skin() {
  const user = userEvent.setup();
  render(<ReviewHost bill={BILLS.skin} />);
  return user;
}

async function pickSameStateGst(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('radio', { name: /CGST 9% \+ SGST 9%/ }));
}

describe('ReviewTable: the prototype rules on a ten-line bill', () => {
  it('1. opens with every row needing verification', () => {
    skin();
    expect(rowsNeedingVerification()).toHaveLength(11);
    expect(within(headerRow()).getByText('Needs verification')).toBeInTheDocument();
  });

  it('2. applies no fix on load: GSTIN as read, GST 0+0, no bill-wide choice picked', () => {
    skin();
    expect(cell('distributor-gstin')).toHaveValue(SKIN_GSTIN_READ);
    expect(cell('l1-cgst')).toHaveValue('0+0');
    expect(screen.getAllByRole('radio').filter(radio => (radio as HTMLInputElement).checked)).toHaveLength(0);
  });

  it('3. shows no applied-fixes strip', () => {
    skin();
    expect(screen.queryByText(/Applied \d+ /)).not.toBeInTheDocument();
  });

  it('4. names the next step in the bar', () => {
    skin();
    expect(screen.getByRole('button', { name: 'Next to verify · 11 left' })).toBeInTheDocument();
  });

  it('5. blocks Verify while a row has open checks', () => {
    skin();
    expect(within(lineRow(1)).getByRole('button', { name: 'Verify line 1' })).toBeDisabled();
  });

  it('6. shows totals differing on GST and net before the GST pick', () => {
    skin();
    expect(totalsStatus()).toHaveTextContent('Totals differ');
    expect(totalsStatus()).toHaveTextContent('GST total, Net payable');
  });

  it('7-9. moves Tab across a row, on to the next row, and Shift+Tab back', async () => {
    const user = skin();
    await user.click(cell('l1-rate'));
    await user.tab();
    expect(document.activeElement).toBe(cell('l1-cgst'));
    await user.tab();
    expect(document.activeElement).toBe(cell('l1-reported-lineTotal'));
    await user.tab();
    expect(document.activeElement).toBe(cell('l2-product'));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(cell('l1-reported-lineTotal'));
  });

  it('10. moves Enter down the column', async () => {
    const user = skin();
    await user.click(cell('l3-qty'));
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(cell('l4-qty'));
  });

  it('11-12. recomputes totals live while typing, and Esc restores the cell and the totals', async () => {
    const user = skin();
    await user.click(cell('l4-qty'));
    await user.keyboard('{Control>}a{/Control}99');
    expect(totalsStatus()).toHaveTextContent('Gross');
    await user.keyboard('{Escape}');
    expect(cell('l4-qty')).toHaveValue('4');
    expect(totalsStatus()).toHaveTextContent('GST total, Net payable');
    expect(totalsStatus()).not.toHaveTextContent('Gross');
  });

  it('13. types J into a cell instead of walking', async () => {
    const user = skin();
    await user.click(cell('l2-batch'));
    await user.keyboard('{End}j');
    expect(cell('l2-batch')).toHaveValue('T1002j');
    expect(screen.queryByRole('region', { name: /crop$/ })).not.toBeInTheDocument();
  });

  it('14. walks J outside a cell to the next red row, opens its crop and focuses the row', async () => {
    const user = skin();
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await user.keyboard('j');
    expect(screen.getByRole('region', { name: 'Bill header crop' })).toBeInTheDocument();
    expect(document.activeElement).toBe(headerRow());
    await user.keyboard('j');
    expect(document.activeElement).toBe(lineRow(1));
    expect(cell('l1-product')).toHaveValue('LUMEDERM CREME 200ML');
  });

  it('15. verifies the header with one click after its GSTIN fix saves the supplier', async () => {
    const user = skin();
    await user.click(within(headerRow()).getByRole('button', { name: `→ ${SKIN_GSTIN_FIXED} + save supplier` }));
    await user.click(within(headerRow()).getByRole('button', { name: 'Verify header' }));
    expect(headerRow()).toHaveAttribute('data-status', 'verified');
    expect(rowsNeedingVerification()).toHaveLength(10);
  });

  it('16-17. turns a verified row red again on an edit and strikes through the verified value', async () => {
    const user = skin();
    await user.click(within(headerRow()).getByRole('button', { name: `→ ${SKIN_GSTIN_FIXED} + save supplier` }));
    await user.click(within(headerRow()).getByRole('button', { name: 'Verify header' }));
    await user.click(cell('invoice-number'));
    await user.keyboard('{End}X');
    expect(rowsNeedingVerification()).toHaveLength(11);
    expect(within(headerRow()).getByText('SYN4001', { selector: 's' })).toBeInTheDocument();
  });

  it('18. GST pick makes totals agree but verifies nothing', async () => {
    const user = skin();
    await pickSameStateGst(user);
    expect(totalsStatus()).toHaveTextContent('Totals agree');
    expect(rowsNeedingVerification().length).toBeGreaterThanOrEqual(10);
    expect(cell('l1-cgst')).toHaveValue('9+9');
  });

  it('19. creates lines 6, 7 and 8 as cosmetic with one press', async () => {
    const user = skin();
    await user.click(within(lineRow(6)).getByRole('button', { name: 'Create as cosmetic / skin care for lines 6, 7, 8' }));
    for (const n of [6, 7, 8]) expect(within(lineRow(n)).queryByRole('button', { name: /Create as cosmetic/ })).not.toBeInTheDocument();
    expect(within(lineRow(9)).getByRole('button', { name: 'Create as cosmetic / skin care' })).toBeInTheDocument();
  });

  it('20. edits the row detail inline and recomputes totals', async () => {
    const user = skin();
    await user.click(within(lineRow(2)).getByRole('button', { name: 'Line 2 details' }));
    await user.click(cell('l2-discount'));
    await user.keyboard('{Control>}a{/Control}10');
    expect(totalsStatus()).toHaveTextContent('Taxable');
  });

  it('21-22. focuses the new row\'s product cell after Add line, and removes a row', async () => {
    const user = skin();
    await user.click(screen.getByRole('button', { name: '+ Add line' }));
    expect(document.activeElement).toBe(cell('l11-product'));
    await user.keyboard('TEST');
    await user.click(within(lineRow(11)).getByRole('button', { name: 'Line 11 details' }));
    const remove = within(lineRow(11)).getByRole('button', { name: 'Remove line 11' });
    expect(remove.closest('details')).toHaveAttribute('open');
    await user.click(remove);
    expect(screen.queryByRole('group', { name: /^Line 11 ·/ })).not.toBeInTheDocument();
  });

  it('23. labels a crowded line crop approximate', async () => {
    const user = skin();
    await user.click(within(lineRow(1)).getByRole('button', { name: 'View crop' }));
    expect(within(screen.getByRole('region', { name: 'Line 1 crop' })).getByText('approximate')).toBeInTheDocument();
  });

  it('24. counts a verify from the crop as crop-backed', async () => {
    const user = skin();
    await pickSameStateGst(user);
    await user.click(within(lineRow(1)).getByRole('button', { name: 'Create as cosmetic / skin care' }));
    await user.click(within(lineRow(1)).getByRole('button', { name: 'View crop' }));
    await user.click(within(screen.getByRole('region', { name: 'Line 1 crop' })).getByRole('button', { name: /^Matches the bill · verify/ }));
    expect(lineRow(1)).toHaveAttribute('data-status', 'verified');
    expect(within(lineRow(1)).getByText('with crop')).toBeInTheDocument();
  });
});

describe('ReviewTable: the prototype rules on a one-line bill', () => {
  it('25. does not label a well-separated line crop approximate', async () => {
    const user = userEvent.setup();
    render(<ReviewHost bill={BILLS.serum} />);
    await user.click(within(lineRow(1)).getByRole('button', { name: 'View crop' }));
    const crop = screen.getByRole('region', { name: 'Line 1 crop' });
    expect(within(crop).queryByText('approximate')).not.toBeInTheDocument();
    expect(within(crop).getByRole('img', { name: 'Where the scan read line 1' })).toBeInTheDocument();
  });

  it('26. offers the not-printed line total fix with the calculated amount', () => {
    render(<ReviewHost bill={BILLS.serum} />);
    expect(within(lineRow(1)).getByRole('button', { name: /^→ 27,806\.41 \(not printed\)$/ })).toBeInTheDocument();
  });

  it('27. reaches the final step with no errors logged', async () => {
    const user = userEvent.setup();
    render(<ReviewHost bill={BILLS.serum} />);
    await user.click(within(lineRow(1)).getByRole('button', { name: /\(not printed\)$/ }));
    await user.click(within(lineRow(1)).getByRole('button', { name: 'Create as cosmetic / skin care' }));
    await user.click(within(headerRow()).getByRole('button', { name: 'Verify header' }));
    await user.click(within(lineRow(1)).getByRole('button', { name: 'Verify line 1' }));
    expect(rowsNeedingVerification()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Add stock' })).toBeInTheDocument();
  });
});

describe('ReviewTable: the design departures and owner rules', () => {
  it('offers Remove line only in the row\'s details, never beside Verify', () => {
    skin();
    const remove = within(lineRow(1)).getAllByRole('button', { name: /^Remove/ });
    expect(remove).toHaveLength(1);
    expect(remove[0]).toHaveAccessibleName('Remove line 1');
    expect(remove[0].closest('details')).not.toBeNull();
  });

  it('shows a narrow cell\'s check message under the row, red cell kept and named by the field', async () => {
    const user = userEvent.setup();
    render(<ReviewHost bill={BILLS.serum} />);
    await user.click(cell('l1-free-qty'));
    await user.keyboard('{Control>}a{/Control}4.5');
    await user.tab();
    const free = cell('l1-free-qty');
    expect(free).toHaveAttribute('aria-invalid', 'true');
    expect(free).toHaveAccessibleDescription(/whole numbers/);
    expect(free.closest('[data-review-cell-box]')).not.toHaveTextContent(/whole numbers/);
    expect(within(lineRow(1)).getByText(/whole numbers/)).toHaveTextContent(/^Free Qty · .*whole numbers/);
  });

  it('keeps a pasted value on one line', async () => {
    const user = skin();
    await user.click(cell('l1-batch'));
    await user.keyboard('{Control>}a{/Control}');
    await user.paste('B77\n001');
    expect(cell('l1-batch')).toHaveValue('B77 001');
  });

  it('J and K focus the row, so a second J never types into a cell', async () => {
    const user = skin();
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await user.keyboard('jj');
    expect(document.activeElement).toBe(lineRow(1));
    expect(cell('l1-product')).toHaveValue('LUMEDERM CREME 200ML');
    await user.keyboard('k');
    expect(document.activeElement).toBe(headerRow());
  });

  it('Enter on a focused row puts the caret in its first red cell', async () => {
    const user = skin();
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await user.keyboard('j');
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(cell('distributor-gstin'));
  });

  it('turns a row green again when Esc brings back exactly the verified values', async () => {
    const user = userEvent.setup();
    render(<ReviewHost bill={BILLS.serum} />);
    await user.click(within(headerRow()).getByRole('button', { name: 'Verify header' }));
    await user.click(cell('invoice-number'));
    await user.keyboard('{End}9');
    expect(headerRow()).toHaveAttribute('data-status', 'open');
    await user.keyboard('{Escape}');
    expect(headerRow()).toHaveAttribute('data-status', 'verified');
  });

  it('shows a totals difference within Rs 1 as information, with its amount, and agrees', async () => {
    const user = userEvent.setup();
    render(<ReviewHost bill={BILLS.serum} />);
    expect(totalsStatus()).toHaveTextContent('Totals differ');
    await user.click(within(lineRow(1)).getByRole('button', { name: /\(not printed\)$/ }));
    expect(totalsStatus()).toHaveTextContent('Totals agree');
    expect(within(totalsRow()).getByText(/within Rs 1/)).toHaveTextContent('0.41');
  });

  it('never applies a fix on Enter', async () => {
    const user = userEvent.setup();
    render(<ReviewHost bill={BILLS.serum} />);
    await user.click(cell('l1-reported-lineTotal'));
    await user.keyboard('{Enter}');
    expect(cell('l1-reported-lineTotal')).toHaveValue('24,805.00');
  });

  it('keeps product kind an explicit click: nothing is created on load', () => {
    skin();
    for (let n = 1; n <= 10; n++) expect(within(lineRow(n)).getByText('Not in inventory')).toBeInTheDocument();
  });

  it('the bar\'s Next to verify focuses the first red cell and opens the detail that holds it', async () => {
    const user = skin();
    await user.click(within(headerRow()).getByRole('button', { name: `→ ${SKIN_GSTIN_FIXED} + save supplier` }));
    await user.clear(cell('distributor-dl'));
    await user.click(screen.getByRole('button', { name: /^Next to verify/ }));
    expect(document.activeElement).toBe(cell('distributor-dl'));
    expect(cell('distributor-dl').closest('details')).toHaveAttribute('open');
  });

  it('keeps the old composite ids reachable: the expiry year id focuses the expiry cell', () => {
    skin();
    act(() => document.getElementById('l1-expiry-year')!.focus());
    expect(document.activeElement).toBe(cell('l1-expiry-month'));
    expect(cell('l1-expiry-month')).toHaveValue('03/2029');
  });

  it('names each row group so Workbench label queries keep working inside it', () => {
    skin();
    expect(within(lineRow(3)).getByRole('textbox', { name: 'Batch' })).toHaveValue('T1003');
    expect(within(headerRow()).getByRole('textbox', { name: 'Invoice No.' })).toHaveValue('SYN4001');
    expect(within(totalsRow()).getByRole('textbox', { name: 'Reported Net payable' })).toHaveValue('71,036.00');
  });

  it('hides navigation and every edit on a locked bill', async () => {
    const user = userEvent.setup();
    render(<ReviewHost bill={BILLS.serum} locked />);
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await user.keyboard('j');
    expect(document.activeElement).toBe(document.body);
    expect(cell('invoice-number')).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: /^Verify/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ Add line' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^→/ })).not.toBeInTheDocument();
  });

  it.each([['committed', 'Posted'], ['reviewed', 'Reviewed']] as const)('shows a %s bill\'s rows green as %s, with no fix, shortcut or open check', (settled, words) => {
    render(<ReviewHost bill={BILLS.skin} settled={settled} />);
    const rows = screen.getAllByRole('group').filter(row => row.dataset.reviewRow && row.dataset.reviewRow !== 'totals');
    expect(rows).toHaveLength(11);
    for (const row of rows) {
      expect(row).toHaveAttribute('data-status', settled);
      expect(row).toHaveTextContent(words);
      expect(row).not.toHaveTextContent(/Needs verification|Not in inventory|open/);
      expect(row.querySelector('[data-hot]')).toBeNull();
    }
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^→|^Verify|Create as cosmetic|Create new item|Save as new supplier|\+ Add line/ })).not.toBeInTheDocument();
    expect(cell(`l1-batch`)).toHaveAttribute('readonly');
    expect(screen.queryByLabelText('Row colours')).not.toBeInTheDocument();
    expect(screen.queryByText(/J and K walk/)).not.toBeInTheDocument();
  });

  it('shows a cancelled bill\'s rows as Cancelled, neither green nor needing verification', () => {
    render(<ReviewHost bill={BILLS.serum} settled="cancelled" />);
    for (const row of [headerRow(), lineRow(1)]) {
      expect(row).toHaveAttribute('data-status', 'cancelled');
      expect(row).toHaveTextContent('Cancelled');
      expect(row).not.toHaveTextContent(/Needs verification|Verified/);
    }
    expect(screen.queryByRole('button', { name: /^Verify/ })).not.toBeInTheDocument();
  });
});

describe('ReviewTable: amounts and whole text', () => {
  it('shows money cells as en-IN with two decimals and edits from the stored value without changing it', async () => {
    const user = userEvent.setup();
    render(<ReviewHost bill={BILLS.serum} />);
    const net = cell('invoice-reported-netPayable');
    expect(cell('l1-rate')).toHaveValue('2,480.50');
    expect(cell('l1-reported-lineTotal')).toHaveValue('24,805.00');
    expect(net).toHaveValue('27,806.00');
    const before = totalsStatus().textContent;

    await user.click(net);
    expect(net).toHaveValue('27806.00');
    await user.tab();
    expect(net).toHaveValue('27,806.00');
    expect(totalsStatus().textContent).toBe(before);

    await user.click(net);
    await user.keyboard('{Control>}a{/Control}1234567.5');
    await user.tab();
    expect(net).toHaveValue('12,34,567.50');
    await user.click(net);
    expect(net).toHaveValue('1234567.5');
    await user.keyboard('{Control>}a{/Control}12x');
    await user.tab();
    expect(net).toHaveValue('12x');
  });

  it('cuts no caption, note or label with an ellipsis, with every detail open', async () => {
    const user = userEvent.setup();
    const { container } = render(<ReviewHost bill={BILLS.serum} />);
    for (const name of ['Bill header details', 'Line 1 details', 'Totals details']) await user.click(screen.getByRole('button', { name }));
    expect(within(headerRow()).getByText('Goods Received')).toBeInTheDocument();
    expect(within(lineRow(1)).getByText('Line total (calc)')).toBeInTheDocument();
    expect(container.querySelectorAll('.truncate, .text-ellipsis, [class*="line-clamp"]')).toHaveLength(0);
  });
});

describe('ReviewTable: defects found in review', () => {
  const serum = (load: Partial<SyntheticBill['load']>): SyntheticBill => ({ ...BILLS.serum, load: { ...BILLS.serum.load, ...load } });

  it('names a scan\'s header flags in plain words, with no machine key in any text or title', () => {
    const { container } = render(<ReviewHost bill={serum({ headerFlags: ['missing_netPayable', 'missing_taxableAmount', 'independent_read_disagrees_netPayable=1792'], header: { ...BILLS.serum.load.header, billType: 'CREDIT', dueDate: '' } })} />);
    expect(headerRow()).toHaveTextContent('Net payable is missing.');
    expect(headerRow()).toHaveTextContent('Taxable amount is missing.');
    const words: string[] = [];
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!node.parentElement?.closest('textarea, [data-field-mirror], option')) words.push(node.textContent ?? '');
    for (const el of container.querySelectorAll('[title], [aria-label]')) words.push(el.getAttribute('title') ?? '', el.getAttribute('aria-label') ?? '');
    expect(words.filter(text => /\b[A-Za-z]+_[A-Za-z0-9_]+\b|\b[a-z]+[A-Z][a-z]+\b/.test(text))).toEqual([]);
  });

  it('reaches Verify with Tab once a row can be verified, verifies it with Enter and keeps focus on that row', async () => {
    const user = userEvent.setup();
    render(<ReviewHost bill={BILLS.serum} />);
    expect(headerRow()).toHaveAttribute('data-status', 'open');
    await user.click(cell('due-date'));
    await user.tab();
    expect(document.activeElement).toBe(within(headerRow()).getByRole('button', { name: 'Verify header' }));
    await user.keyboard('{Enter}');
    expect(headerRow()).toHaveAttribute('data-status', 'verified');
    expect(document.activeElement).toBe(headerRow());
    await user.keyboard('j');
    expect(document.activeElement).toBe(lineRow(1));
  });

  it('skips a Verify that cannot be pressed when tabbing out of a row', async () => {
    const user = skin();
    expect(within(lineRow(1)).getByRole('button', { name: 'Verify line 1' })).toBeDisabled();
    await user.click(cell('l1-reported-lineTotal'));
    await user.tab();
    expect(document.activeElement).toBe(cell('l2-product'));
  });

  it('names who verified each row: by you for the signed-in user, otherwise by their name', async () => {
    const user = userEvent.setup();
    const base = rowValues(loadReview(BILLS.serum.load), 'header');
    const bill = serum({ evidence: { version: 1, revision: BILLS.serum.load.revision!, rows: [{ key: 'header', base, verified: { crop: false, at: '2026-12-08T10:00:00.000Z', by: { id: 'u-asha', name: 'Asha Rao' } } }], totalsNotPrinted: [] } });
    const { rerender } = render(<ReviewHost bill={bill} userId="u-me" />);
    expect(headerRow()).toHaveAttribute('data-status', 'verified');
    expect(within(headerRow()).getByText('by Asha Rao')).toBeInTheDocument();
    rerender(<ReviewHost bill={bill} userId="u-asha" />);
    expect(within(headerRow()).getByText('by you')).toBeInTheDocument();
    rerender(<ReviewHost bill={bill} userId="u-me" />);
    await user.click(within(headerRow()).getByRole('button', { name: 'Mark header as needing verification again' }));
    await user.click(within(headerRow()).getByRole('button', { name: 'Verify header' }));
    expect(within(headerRow()).getByText('by you')).toBeInTheDocument();
  });

  it('shows every typed decimal of a rate, and amounts rounded to paise as posting rounds them', async () => {
    const user = userEvent.setup();
    render(<ReviewHost bill={serum({
      lines: [{ ...BILLS.serum.load.lines[0], quantityPurchased: '1', freeQuantity: '0', discountPercent: '0', cgstPercent: '0', sgstPercent: '0', purchaseRate: '2.675' }],
      reported: { ...BILLS.serum.load.reported, items: [{ lineTotal: '2.675' }] },
    })} />);
    expect(cell('l1-rate')).toHaveValue('2.675');
    expect(cell('l1-reported-lineTotal')).toHaveValue('2.68');
    await user.click(within(lineRow(1)).getByRole('button', { name: 'Line 1 details' }));
    expect(within(lineRow(1)).getByText('Line total (calc)').parentElement).toHaveTextContent('2.68');
  });

  it('accepts a grouped amount typed in TCS and keeps text that is not an amount red', async () => {
    const user = userEvent.setup();
    render(<ReviewHost bill={BILLS.serum} />);
    await user.click(within(totalsRow()).getByRole('button', { name: 'Totals details' }));
    const tcs = cell('tcs-amount');
    await user.click(tcs);
    await user.keyboard('{Control>}a{/Control}1,000.00');
    await user.tab();
    expect(tcs).toHaveValue('1,000.00');
    expect(tcs).not.toHaveAttribute('aria-invalid');
    await user.click(tcs);
    expect(tcs).toHaveValue('1000.00');
    await user.keyboard('{Control>}a{/Control}Rs 10');
    await user.tab();
    expect(tcs).toHaveAttribute('aria-invalid', 'true');
    expect(totalsStatus()).toHaveTextContent('TCS must be an amount, such as 1000.00');
  });

  it('reads "No printed totals to compare" for a bill that prints no total, and asks for the net payable', () => {
    render(<ReviewHost bill={serum({ reported: { items: [{}] } })} />);
    expect(totalsRow()).toHaveAttribute('data-status', 'differ');
    expect(totalsStatus()).toHaveTextContent('No printed totals to compare');
    expect(cell('invoice-reported-netPayable')).toHaveAttribute('aria-invalid', 'true');
  });
});
