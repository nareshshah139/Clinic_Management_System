import { act, renderHook, waitFor } from '@testing-library/react';
import { CLINIC_DETAILS_CHANGED, useClinicGstin } from '@/hooks/useClinicGstin';
import { apiClient } from '@/lib/api';

jest.mock('@/lib/api', () => ({ apiClient: { getClinicDetails: jest.fn() } }));
const readClinic = apiClient.getClinicDetails as jest.MockedFunction<typeof apiClient.getClinicDetails>;
const changed = (branchId: string) => act(() => { window.dispatchEvent(new CustomEvent(CLINIC_DETAILS_CHANGED, { detail: { branchId } })); });
beforeEach(() => jest.resetAllMocks());

it('reads the GSTIN of the branch, upper-cased and trimmed', async () => {
  readClinic.mockResolvedValue({ gstNumber: ' 36abcde1234f1z1 ' } as never);
  const { result } = renderHook(() => useClinicGstin('branch-1'));
  await waitFor(() => expect(result.current).toBe('36ABCDE1234F1Z1'));
  expect(readClinic).toHaveBeenCalledWith('branch-1');
});

it('has no GSTIN without a branch or when the clinic cannot be read', async () => {
  const none = renderHook(() => useClinicGstin(undefined));
  expect(none.result.current).toBe('');
  expect(readClinic).not.toHaveBeenCalled();
  readClinic.mockRejectedValue(new Error('offline'));
  const failed = renderHook(() => useClinicGstin('branch-1'));
  await waitFor(() => expect(readClinic).toHaveBeenCalled());
  expect(failed.result.current).toBe('');
});

it('reads the clinic again after its details are saved, and drops the old GSTIN until the new one arrives', async () => {
  readClinic.mockResolvedValue({ gstNumber: '36ABCDE1234F1Z1' } as never);
  const { result } = renderHook(() => useClinicGstin('branch-1'));
  await waitFor(() => expect(result.current).toBe('36ABCDE1234F1Z1'));
  let arrive!: (value: unknown) => void;
  readClinic.mockReturnValue(new Promise(resolve => { arrive = resolve; }) as never);
  changed('branch-1');
  await waitFor(() => expect(result.current).toBe(''));
  await act(async () => arrive({ gstNumber: '29ABCDE1234F1ZW' }));
  expect(result.current).toBe('29ABCDE1234F1ZW');
  expect(readClinic).toHaveBeenCalledTimes(2);
});

it('ignores a save of another branch and stops listening once unmounted', async () => {
  readClinic.mockResolvedValue({ gstNumber: '36ABCDE1234F1Z1' } as never);
  const { result, unmount } = renderHook(() => useClinicGstin('branch-1'));
  await waitFor(() => expect(result.current).toBe('36ABCDE1234F1Z1'));
  changed('branch-2');
  expect(readClinic).toHaveBeenCalledTimes(1);
  unmount();
  changed('branch-1');
  expect(readClinic).toHaveBeenCalledTimes(1);
});
