import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PrescriptionInventoryLink } from '@/components/pharmacy/PrescriptionInventoryLink';
import { apiClient } from '@/lib/api';

jest.mock('@/lib/api', () => ({ apiClient: { get: jest.fn(), post: jest.fn() } }));
const get = apiClient.get as jest.Mock;
const post = apiClient.post as jest.Mock;
const crocin = { inventoryItemId: 'inv-crocin', name: 'Tab. Crocin', unit: 'STRIPS', totalStock: 12 };

it('records the inventory item the pharmacist chooses as a recent pick', async () => {
  get.mockResolvedValue([crocin]);
  post.mockResolvedValue({});
  render(<PrescriptionInventoryLink prescriptionId="rx-1" lineIndex={0} name="Crocin" onLinked={async () => {}} />);
  await userEvent.click(screen.getByRole('button', { name: 'Link inventory for Crocin' }));
  expect(screen.getByLabelText('Search clinic inventory')).toHaveAttribute('autocomplete', 'off');
  const choice = await screen.findByRole('radio');
  expect(post).not.toHaveBeenCalled();
  await userEvent.click(choice);
  expect(post.mock.calls).toEqual([['/prescriptions/drugs/recent-views', { id: 'inv-crocin' }]]);
});
