import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DrugManagement } from '@/components/pharmacy/DrugManagement';
import { PharmacyPackageCreator } from '@/components/pharmacy/PharmacyPackageCreator';
import { apiClient } from '@/lib/api';

jest.mock('@/lib/api', () => ({ apiClient: { get: jest.fn(), post: jest.fn() } }));
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: jest.fn() }) }));
const get = apiClient.get as jest.Mock;
const post = apiClient.post as jest.Mock;
const dolo = { id: 'drug-dolo', name: 'Dolo 650 Tablet', price: 30, manufacturerName: 'Micro Labs', packSizeLabel: '15 tablets', isActive: true, isDiscontinued: false };
const drugCalls = () => get.mock.calls.filter(([url]) => url === '/drugs');

beforeEach(() => {
  jest.clearAllMocks();
  get.mockImplementation(async (url: string) => (url === '/drugs' ? { data: [dolo], pagination: { total: 1, pages: 1 } } : []));
  post.mockResolvedValue({});
});

it('opens the drug catalogue with recently viewed and changed drugs first', async () => {
  render(<DrugManagement />);
  expect(await screen.findByText('Dolo 650 Tablet')).toBeInTheDocument();
  expect(drugCalls()[0][1]).toMatchObject({ page: 1, sortBy: 'recent' });
});

it('searches drugs for a package recent-first and records the one staff add', async () => {
  render(<PharmacyPackageCreator onCreated={() => {}} onCancel={() => {}} />);
  await userEvent.type(screen.getByLabelText('Add drugs'), 'dolo');
  const add = await screen.findByRole('button', { name: /Add/ });
  expect(drugCalls().at(-1)![1]).toEqual({ search: 'dolo', limit: 10, isActive: true, sortBy: 'recent' });
  expect(post).not.toHaveBeenCalled();
  await userEvent.click(add);
  expect(post.mock.calls).toEqual([['/prescriptions/drugs/recent-views', { id: 'drug-dolo' }]]);
});

it('turns browser suggestions off on the package drug search', () => {
  render(<PharmacyPackageCreator onCreated={() => {}} onCancel={() => {}} />);
  expect(screen.getByLabelText('Add drugs')).toHaveAttribute('autocomplete', 'off');
});
