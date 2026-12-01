import { billPrintFromInvoice, renderPharmacyBillHtml } from '@/lib/pharmacy-invoice-print';
import twoSlabBill from '../fixtures/two-slab-pharmacy-bill.json';

it('omits print-data-only HSN and batch fields from rendered stored-invoice bills', () => {
  const { invoice, lines } = twoSlabBill;
  const html = renderPharmacyBillHtml(billPrintFromInvoice({ ...invoice, items: lines }));
  const document = new DOMParser().parseFromString(html, 'text/html');

  expect(Array.from(document.querySelectorAll('th'), (header) => header.textContent)).toEqual([
    'Item', 'Qty', 'Rate', 'Disc%', 'GST%', 'Amount',
  ]);
});
