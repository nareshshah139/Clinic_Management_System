import { apiClient } from './api';

export function recordDrugView(id: string | null | undefined): void {
  if (!id) return;
  void Promise.resolve()
    .then(() => apiClient.post('/prescriptions/drugs/recent-views', { id }))
    .catch(() => undefined);
}
