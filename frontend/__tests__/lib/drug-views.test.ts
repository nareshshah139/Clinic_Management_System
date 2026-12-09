import { recordDrugView } from '@/lib/drug-views';
import { apiClient } from '@/lib/api';

jest.mock('@/lib/api', () => ({ apiClient: { post: jest.fn() } }));
const post = apiClient.post as jest.Mock;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => jest.resetAllMocks());

it('posts the picked product id and returns at once', async () => {
  post.mockResolvedValue({ recorded: true });
  expect(recordDrugView('drug-1')).toBeUndefined();
  await settle();
  expect(post.mock.calls).toEqual([['/prescriptions/drugs/recent-views', { id: 'drug-1' }]]);
});

it('does nothing without an id', async () => {
  recordDrugView(undefined);
  recordDrugView('');
  await settle();
  expect(post).not.toHaveBeenCalled();
});

it('never surfaces a failed or unavailable request', async () => {
  const unhandled = jest.fn();
  process.on('unhandledRejection', unhandled);
  post.mockRejectedValue(new Error('offline'));
  recordDrugView('drug-1');
  post.mockImplementation(() => { throw new Error('no network layer'); });
  recordDrugView('drug-2');
  await settle();
  process.off('unhandledRejection', unhandled);
  expect(post).toHaveBeenCalledTimes(2);
  expect(unhandled).not.toHaveBeenCalled();
});
