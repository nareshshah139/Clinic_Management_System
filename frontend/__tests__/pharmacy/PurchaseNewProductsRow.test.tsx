import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import fixture from '../fixtures/ten-line-new-products.json';
import { PurchaseNewProductsRow } from '@/components/pharmacy/PurchaseNewProductsRow';
import { PurchaseProductDetails } from '@/components/pharmacy/PurchaseProductDetails';
import { bulkCatalog, type BulkApi, type BulkRunContext } from '@/lib/purchase-bulk-products';
import type { CatalogueRow } from '@/lib/purchase-invoice-catalogue';
import { apiClient } from '@/lib/api';

jest.mock('@/lib/api', () => ({ apiClient: { get: jest.fn(), post: jest.fn() } }));
const get = apiClient.get as jest.Mock;

type Props = React.ComponentProps<typeof PurchaseNewProductsRow>;
const lines = fixture.lines as Props['lines'];
const catalogueRows = fixture.catalogueRows as CatalogueRow[];
const masterMatches = fixture.masterMatches as unknown as Props['masterMatches'];

class ServerError extends Error {
  constructor(message: string, readonly status: number, readonly body: Record<string, unknown>) { super(message); }
}

function harness(fail: { match?: Record<number, unknown>; create?: Record<number, unknown> } = {}, gate?: Promise<void>) {
  const calls: string[] = [];
  const finish = jest.fn();
  let isCurrent = true;
  const api: BulkApi = {
    create: async (lineIndex, catalog) => {
      calls.push(`create:${lineIndex}:${catalog.productKind}`);
      await gate;
      if (fail.create?.[lineIndex]) throw fail.create[lineIndex];
      return { drugId: `drug-${lineIndex}` };
    },
    match: async (lineIndex, drugId) => {
      calls.push(`match:${lineIndex}:${drugId}`);
      if (fail.match?.[lineIndex]) throw fail.match[lineIndex];
    },
  };
  const beginRun = jest.fn((): BulkRunContext => ({ api, isCurrent: () => isCurrent, finish }));
  return { calls, finish, beginRun, stop: () => { isCurrent = false; } };
}

function setup(over: Partial<Props> = {}, fail?: Parameters<typeof harness>[0], gate?: Promise<void>) {
  const h = harness(fail, gate);
  const props: Props = {
    lines, catalogueRows, masterMatches, masterStatuses: {},
    access: { create: true, catalogDetails: true },
    disabled: false,
    beginRun: h.beginRun,
    onCreateOne: jest.fn().mockResolvedValue(undefined),
    onMatchSaved: jest.fn(),
    ...over,
  };
  const view = render(<PurchaseNewProductsRow {...props} />);
  return { ...h, props, view };
}

const chip = (name: string) => screen.getByRole('button', { name });

describe('PurchaseNewProductsRow', () => {
  beforeEach(() => get.mockReset());

  it('says how many products are new, and which lines are the same product', () => {
    setup();
    expect(screen.getByRole('heading', { name: 'New products' })).toBeInTheDocument();
    expect(screen.getByText('8 products on 10 lines are not in your inventory.')).toBeInTheDocument();
    expect(screen.getByText('Lines 6, 7 and 8 are the same product.')).toBeInTheDocument();
    expect(screen.queryByText(/OCR/i)).toBeNull();
  });

  it('shows nothing when no line is a new product', () => {
    const { view } = setup({ catalogueRows: [] });
    expect(view.container).toBeEmptyDOMElement();
  });

  it('tells a person without product permission who can add the products, and offers no way to create them', () => {
    setup({ access: { create: true, catalogDetails: false } });
    expect(screen.getByText('A colleague with product permission must add these products.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cosmetic / skin care' })).toBeNull();
  });

  it('picks no kind and keeps Create disabled until one is picked', async () => {
    const { beginRun } = setup();
    for (const name of ['Cosmetic / skin care', 'Other consumable', 'Medicine']) expect(chip(name)).toHaveAttribute('aria-pressed', 'false');
    expect(chip('Create 8 products')).toBeDisabled();
    fireEvent.click(chip('Create 8 products'));
    expect(beginRun).not.toHaveBeenCalled();
    fireEvent.click(chip('Cosmetic / skin care'));
    expect(chip('Cosmetic / skin care')).toHaveAttribute('aria-pressed', 'true');
    expect(chip('Create 8 products')).toBeEnabled();
    fireEvent.click(chip('Cosmetic / skin care'));
    expect(chip('Create 8 products')).toBeDisabled();
  });

  it('creates 8 products and links the 2 repeat lines, with no mismatch acknowledgement and no 409', async () => {
    const { calls, finish } = setup();
    fireEvent.click(chip('Other consumable'));
    fireEvent.click(chip('Create 8 products'));
    expect(await screen.findByRole('status')).toHaveTextContent('8 products created. Stock has not changed.');
    expect(calls.filter(call => call.startsWith('create:'))).toHaveLength(8);
    expect(calls.filter(call => call.startsWith('create:')).every(call => call.endsWith(':CONSUMABLE'))).toBe(true);
    expect(calls.filter(call => call.startsWith('match:'))).toEqual(['match:6:drug-5', 'match:7:drug-5']);
    expect(finish).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledWith(expect.objectContaining({ ready: 8, failed: [] }));
  });

  it('shows progress while the products are created, and ignores a second click', async () => {
    let release!: () => void;
    const { beginRun, calls } = setup({}, undefined, new Promise<void>(resolve => { release = resolve; }));
    fireEvent.click(chip('Cosmetic / skin care'));
    const create = chip('Create 8 products');
    act(() => { create.click(); create.click(); });
    expect(beginRun).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: 'Creating 1 of 8…' })).toBeDisabled();
    expect(chip('Cosmetic / skin care')).toBeDisabled();
    await act(async () => { release(); });
    expect(await screen.findByRole('status')).toHaveTextContent('8 products created.');
    expect(calls.filter(call => call.startsWith('create:'))).toHaveLength(8);
  });

  it('lists the line that was left out with the server message, and says how many need you', async () => {
    const message = 'These look like different products. Confirm anyway?';
    setup({}, { match: { 6: new ServerError(message, 409, { code: 'PURCHASE_PRODUCT_MISMATCH', message, mismatches: ['Pack sizes or types differ'] }) } });
    fireEvent.click(chip('Cosmetic / skin care'));
    fireEvent.click(chip('Create 8 products'));
    expect(await screen.findByRole('status')).toHaveTextContent('8 of 8 products created. 1 needs you below. Stock has not changed.');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(`Line 7: ${message}`);
    expect(alert).toHaveTextContent('Pack sizes or types differ');
    expect(alert).not.toHaveTextContent('Line 8');
  });

  it('offers to link the one repeat line a run left behind, without asking for a kind again', async () => {
    const statuses = Object.fromEntries([0, 1, 2, 3, 4, 5, 7, 8, 9].map(index => [index, { action: 'CREATE_NEW', drug: { id: `drug-${index}` } }]));
    const { calls, finish } = setup({ masterStatuses: statuses });
    expect(screen.queryByText(/not in your inventory/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Show the line' })).toBeInTheDocument();
    fireEvent.click(chip('Link 1 line'));
    await waitFor(() => expect(finish).toHaveBeenCalled());
    expect(calls).toEqual(['match:6:drug-5']);
  });

  it('shows one form per product for medicines, with no Create all', () => {
    const { beginRun } = setup();
    fireEvent.click(chip('Medicine'));
    expect(screen.queryByRole('button', { name: /^Create \d+ products?$/ })).toBeNull();
    expect(screen.getByText('Medicines need composition, form, strength and prescription status. Add them one at a time.')).toBeInTheDocument();
    expect(screen.getAllByRole('region', { name: 'New product details' })).toHaveLength(8);
    for (const kind of screen.getAllByLabelText('Product kind')) expect(kind).toHaveValue('MEDICINE');
    expect(beginRun).not.toHaveBeenCalled();
  });

  it('gives a line already known to be a medicine its own form and leaves it out of Create', () => {
    setup({ lines: lines.map((line, index) => index === 3 ? { ...line, productKind: 'MEDICINE' as const } : line) });
    expect(chip('Create 7 products')).toBeDisabled();
    expect(screen.getByText('7 products on 9 lines are not in your inventory.')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'New product details for line 4' })).toBeInTheDocument();
  });

  it('creates one medicine at a time through the one-product callback, with the line it is for', async () => {
    const { props, calls } = setup();
    fireEvent.click(chip('Medicine'));
    const form = within(screen.getByRole('group', { name: 'New product details for line 4' }));
    fireEvent.change(form.getByLabelText('Category (required)'), { target: { value: 'Antibiotic' } });
    fireEvent.change(form.getByLabelText('Composition (required)'), { target: { value: 'Arnica' } });
    fireEvent.change(form.getByLabelText('Dosage form (required)'), { target: { value: 'Gel' } });
    fireEvent.change(form.getByLabelText('Strength (required)'), { target: { value: '1%' } });
    fireEvent.change(form.getByLabelText('Prescription required'), { target: { value: 'false' } });
    fireEvent.click(form.getByRole('button', { name: 'Create product' }));
    await waitFor(() => expect(props.onCreateOne).toHaveBeenCalledWith(3, expect.objectContaining({ productKind: 'MEDICINE', composition1: 'Arnica', requiresPrescription: false })));
    expect(calls).toEqual([]);
  });

  it('keeps a line overridden to medicine out of Create and gives it its own form', async () => {
    const { calls } = setup();
    fireEvent.click(chip('Cosmetic / skin care'));
    fireEvent.click(chip('Show the 10 lines'));
    fireEvent.change(screen.getByLabelText('Kind for line 3'), { target: { value: 'MEDICINE' } });
    expect(chip('Create 7 products')).toBeEnabled();
    expect(screen.getByRole('group', { name: 'New product details for line 3' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Kind for line 5'), { target: { value: 'CONSUMABLE' } });
    fireEvent.click(chip('Create 7 products'));
    await screen.findByRole('status');
    expect(calls).not.toContain('create:2:COSMETIC');
    expect(calls).toContain('create:4:CONSUMABLE');
    expect(calls.filter(call => call.startsWith('create:'))).toHaveLength(7);
  });

  it('lists every line, marks repeats as the same product, and offers a kind override only for the first line of a product', () => {
    setup();
    expect(screen.queryByText('Line 7 · same product as line 6')).toBeNull();
    const toggle = chip('Show the 10 lines');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(chip('Hide the lines')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('listitem')).toHaveLength(10);
    expect(screen.getByText('Line 7 · same product as line 6')).toBeInTheDocument();
    expect(screen.getByText('Line 8 · same product as line 6')).toBeInTheDocument();
    expect(screen.getByLabelText('Kind for line 6')).toBeInTheDocument();
    expect(screen.queryByLabelText('Kind for line 7')).toBeNull();
    expect(screen.queryByLabelText('Kind for line 8')).toBeNull();
  });

  it('puts a line on a saved product the person searches for, one line at a time', async () => {
    get.mockResolvedValue([{ id: 'saved-9', name: 'Sebium Hydra 40ml', manufacturerName: 'Bioderma', packSizeLabel: '40ML', price: 100 }]);
    const { props } = setup();
    fireEvent.click(chip('Show the 10 lines'));
    fireEvent.click(chip('Search saved products for line 9'));
    fireEvent.change(screen.getByLabelText('Search saved products'), { target: { value: 'Sebium' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Match Sebium Hydra 40ml' }));
    expect(props.onMatchSaved).toHaveBeenCalledWith(8, expect.objectContaining({ id: 'saved-9' }));
  });

  it('is reachable by Tab as real buttons, and the line list opens with Enter', async () => {
    const user = userEvent.setup();
    setup();
    const controls = [chip('Cosmetic / skin care'), chip('Other consumable'), chip('Medicine'), chip('Show the 10 lines')];
    expect(controls.every(control => control.tagName === 'BUTTON' && control.getAttribute('tabindex') !== '-1')).toBe(true);
    await user.tab();
    expect(controls[0]).toHaveFocus();
    await user.tab();
    expect(controls[1]).toHaveFocus();
    await user.tab();
    expect(controls[2]).toHaveFocus();
    await user.tab();
    expect(controls[3]).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getAllByRole('listitem')).toHaveLength(10);
    await user.keyboard('{Enter}');
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('disables the kind chips and Create while another write is running', () => {
    setup({ disabled: true });
    for (const name of ['Cosmetic / skin care', 'Other consumable', 'Medicine', 'Create 8 products']) expect(chip(name)).toBeDisabled();
  });

  it('says nothing about a run that stopped because the invoice changed', async () => {
    const { beginRun, finish, stop, calls } = setup();
    stop();
    fireEvent.click(chip('Cosmetic / skin care'));
    fireEvent.click(chip('Create 8 products'));
    await waitFor(() => expect(finish).toHaveBeenCalled());
    expect(beginRun).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
    expect(screen.queryByRole('status')).toBeNull();
    expect(chip('Create 8 products')).toBeEnabled();
  });

  it('renders with unique keys', () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    setup();
    fireEvent.click(chip('Show the 10 lines'));
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('sends the same values a person gets from the one-product form for a cosmetic and a consumable', async () => {
    for (const kind of ['COSMETIC', 'CONSUMABLE'] as const) {
      const save = jest.fn().mockResolvedValue(undefined);
      const { unmount } = render(<PurchaseProductDetails id={`parity-${kind}`} disabled={false} onSave={save} />);
      fireEvent.change(screen.getByLabelText('Product kind'), { target: { value: kind } });
      fireEvent.click(screen.getByRole('button', { name: 'Save new product' }));
      await waitFor(() => expect(save).toHaveBeenCalledWith(bulkCatalog(kind)));
      unmount();
    }
  });
});
