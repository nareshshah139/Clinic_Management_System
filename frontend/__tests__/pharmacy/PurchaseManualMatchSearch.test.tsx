import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PurchaseManualMatchSearch } from '@/components/pharmacy/PurchaseManualMatchSearch';
import { apiClient } from '@/lib/api';

jest.mock('@/lib/api', () => ({ apiClient: { get: jest.fn(), post: jest.fn() } }));
const get = apiClient.get as jest.Mock;
const post = apiClient.post as jest.Mock;
const product = { id: 'abzorb', name: 'Abzorb 1% Cream', manufacturerName: 'Sun Pharma', packSizeLabel: '15 gm', price: 429 };

describe('PurchaseManualMatchSearch', () => {
  beforeEach(() => { get.mockReset(); post.mockReset(); });

  it('turns browser suggestions off on the product search', () => {
    render(<PurchaseManualMatchSearch lineNumber={1} disabled={false} onSelect={jest.fn()} />);
    expect(screen.getByLabelText('Search saved products')).toHaveAttribute('autocomplete', 'off');
  });

  it('records the product staff match as a recent pick, once they choose it', async () => {
    get.mockResolvedValue([product]);
    const onSelect = jest.fn();
    render(<PurchaseManualMatchSearch lineNumber={1} disabled={false} onSelect={onSelect} />);
    fireEvent.change(screen.getByLabelText('Search saved products'), { target: { value: 'Abzorb' } });
    const match = await screen.findByRole('button', { name: 'Match Abzorb 1% Cream' });
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(match);
    expect(onSelect).toHaveBeenCalledWith(product);
    await waitFor(() => expect(post.mock.calls).toEqual([['/prescriptions/drugs/recent-views', { id: 'abzorb' }]]));
  });

  it('says when the products listed are only the closest names', async () => {
    get.mockResolvedValue([{ ...product, closestOnly: true }]);
    render(<PurchaseManualMatchSearch lineNumber={1} disabled={false} onSelect={jest.fn()} />);
    fireEvent.change(screen.getByLabelText('Search saved products'), { target: { value: 'zzzzqq' } });
    expect(await screen.findByText('No product matches. These are the closest names.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Match Abzorb 1% Cream' })).toBeEnabled();
  });

  it('discards a late result after clearing the search and never selects it', async () => {
    let resolve!: (value: unknown) => void;
    get.mockReturnValue(new Promise(done => { resolve = done; }));
    const onSelect = jest.fn();
    render(<PurchaseManualMatchSearch lineNumber={1} disabled={false} onSelect={onSelect} />);
    fireEvent.change(screen.getByLabelText('Search saved products'), { target: { value: 'Abzorb' } });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('Search saved products'), { target: { value: '' } });
    await act(async () => resolve([product]));
    expect(screen.queryByRole('button', { name: 'Match Abzorb 1% Cream' })).not.toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('shows search failure instead of asserting there is no matching product', async () => {
    get.mockRejectedValue(new Error('unavailable'));
    render(<PurchaseManualMatchSearch lineNumber={1} disabled={false} onSelect={jest.fn()} />);
    fireEvent.change(screen.getByLabelText('Search saved products'), { target: { value: 'Abzorb' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not search saved products');
    expect(screen.queryByText('No saved products found.')).not.toBeInTheDocument();
  });
});
