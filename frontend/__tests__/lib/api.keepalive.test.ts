import { ApiClient } from '@/lib/api';

const jsonResponse = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? 'application/json' : null },
  json: async () => body,
});

describe('ApiClient saves that must outlive the page', () => {
  beforeEach(() => { global.fetch = jest.fn().mockResolvedValue(jsonResponse({ id: 'v1' })); });
  afterEach(() => { jest.restoreAllMocks(); });

  it('sends a keepalive PATCH with the same cookie auth and idempotency key as a normal save', async () => {
    await new ApiClient().updateVisit('v1', { version: 3 }, { idempotencyKey: 'save-1', keepalive: true });
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toBe('/api/visits/v1');
    expect(init).toMatchObject({ method: 'PATCH', keepalive: true, credentials: 'include', body: '{"version":3}' });
    expect(init.headers['Idempotency-Key']).toBe('save-1');
    expect(init.headers.Authorization).toBeUndefined();
  });

  it('sends a keepalive POST that creates a visit with the same cookie auth and idempotency key', async () => {
    await new ApiClient().createVisit({ patientId: 'p1' }, { idempotencyKey: 'create-1', keepalive: true });
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toBe('/api/visits');
    expect(init).toMatchObject({ method: 'POST', keepalive: true, credentials: 'include', body: '{"patientId":"p1"}' });
    expect(init.headers['Idempotency-Key']).toBe('create-1');
  });

  it('does not ask for keepalive unless the caller does', async () => {
    await new ApiClient().updateVisit('v1', { version: 3 }, { idempotencyKey: 'save-1' });
    expect((global.fetch as jest.Mock).mock.calls[0][1].keepalive).toBeUndefined();
  });

  it('does not ask for keepalive on a create unless the caller does', async () => {
    await new ApiClient().createVisit({ patientId: 'p1' }, { idempotencyKey: 'create-1' });
    expect((global.fetch as jest.Mock).mock.calls[0][1].keepalive).toBeUndefined();
  });
});
