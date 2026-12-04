import { PATIENT_HISTORY_CHANGED } from './patient-history';
import { handleUnauthorizedRedirect, sendSessionEvent } from './authRedirect';
import { diagnosticResource, newRequestId, recordApiDiagnostic, validRequestId, type DiagnosticCode } from './api-diagnostics';
const API_BASE_URL = '/api';
/** Replace the framework's bare refusals so staff read what happened and what to do. */
export const NO_ACCESS_MESSAGE = "You don't have access to this. Ask an admin to grant it.";
export const TOO_MANY_REQUESTS_MESSAGE = 'Too many attempts. Wait a minute, then try again.';
export const SESSION_EXPIRED_MESSAGE = 'Your session expired. Sign in again, then retry.';

export interface ApiError extends Error {
  status?: number;
  body?: { message?: string } | null;
  requestId?: string;
  diagnosticCode?: DiagnosticCode;
}

import type {
  AppointmentCalendar,
  ClinicDetails,
  DrugInventoryCatalogRow,
  DrugInventoryChangeRequest,
  DrugInventoryChangeRequestResponse,
  DrugInventoryChangeStatus,
  InventoryItem,
  RescheduleAppointmentPayload,
  UserPermissions,
} from './types';
import type { InventoryItemRequest, InventoryItemRequestStatus, PendingApprovalResponse } from './inventory-item-requests';
import type { InboxKind, InboxNewerMessages, InboxOlderMessages, InboxStaff, InboxThreadDetail, InboxThreadPage, InboxUnread, SentInboxMessage } from './inbox';

export type DoctorLetterhead = { id: string; url: string; source: 'uploaded' | 'bundled' };

const INVENTORY_EDITOR_REQUEST = /^\/inventory\/workspace\/(documents(\/by-request)?(\/[^/?#]+(\/(resolve|transition))?)?|reconciliation\/counts\/[^/?#]+)$/;
const LONG_RUNNING_REQUEST = /^\/(prescriptions\/[^/?#]+\/(pdf|share)|pharmacy\/purchase-invoices\/[^/?#]+\/process|visits\/(translate|([^/?#]+\/)?transcribe(\/[^/?#]+)?)|auth\/backup)([?#]|$)/;
const DEFAULT_TIMEOUT_MS = 30000;
const LONG_RUNNING_TIMEOUT_MS = 120000;
const MAX_RETRY_DELAY_MS = 5000;

/** Status 0 means no response arrived. */
function plainFailureMessage(status: number, isSafeMethod: boolean): string {
  if (!status) {
    return `Can't reach the server. Check your internet connection, then ${isSafeMethod ? 'try again' : 'check whether the save went through before trying again'}.`;
  }
  const problem = status >= 500 ? 'The server is having trouble right now.' : "The server sent a reply the app couldn't read.";
  return `${problem} ${isSafeMethod ? 'Try again in a moment.' : 'Check whether the save went through before trying again.'}`;
}

export class ApiClient {
  private baseURL: string;
  private token: string | null = null;
  private purchaseSaveAttempt?: { payload: string; key: string };

  constructor(baseURL: string = API_BASE_URL) {
    this.baseURL = baseURL;
    // Do not read tokens from localStorage or document.cookie; rely on HttpOnly cookie set by server
    this.token = null;
  }

  // Lightweight deterministic hash for idempotency keys
  private newOperationKey(): string {
    // getRandomValues also works on local HTTP deployments where randomUUID
    // (a secure-context API) may not be exposed.
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  private djb2Hash(input: string): string {
    let hash = 5381;
    for (let i = 0; i < input.length; i++) {
      hash = ((hash << 5) + hash) + input.charCodeAt(i);
      hash |= 0; // Force 32-bit
    }
    return Math.abs(hash).toString(36);
  }

  // Legacy method retained as no-op for compatibility
  setToken(_token: string) {
    // Intentionally not storing tokens on client to reduce XSS/CSRF risk
    this.token = null;
  }

  async logout() {
    try {
      await this.post('/auth/logout', {});
    } catch {}
    this.clearToken();
  }

  clearToken() {
    this.token = null;
    if (typeof window !== 'undefined') {
      try { localStorage.removeItem('auth_token'); } catch {}
      // Clear any legacy non-HttpOnly cookie that may exist
      try { document.cookie = 'auth_token=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT'; } catch {}
    }
  }

  // Auth
  async issueResetCode(userId: string) {
    return this.post<{ code: string; expiresAt: string }>(`/auth/users/${encodeURIComponent(userId)}/reset-code`, {});
  }

  async resetPassword(code: string, password: string, confirmPassword: string) {
    return this.post<{ message: string }>('/auth/reset-password', { code, password, confirmPassword });
  }

  async login(identifier: string, password: string) {
    // Server sets HttpOnly cookie via Set-Cookie. Do not persist token client-side.
    const session = await this.post<{ access_token?: string; user: any }>(`/auth/login`, { identifier, password });
    sendSessionEvent('signedIn');
    return session;
  }

  /**
   * @cc [owner:nareshshah139,label:observability] correlated-api-outcome
   * Every API operation MUST send a UUID reference shared across its retries and record a
   * payload-free final outcome. Failures expose that reference for support; diagnostic storage
   * failures MUST NOT change the API result or retry a mutation.
   */
  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
    extra?: { timeoutMs?: number; retryUnsafe?: boolean },
  ): Promise<T> {
    let requestId = newRequestId();
    const started = Date.now();
    let attempts = 0;
    let status = 0;
    let code: DiagnosticCode = 'success';
    const method = (options.method || 'GET').toUpperCase();
    try {
      return await this.performRequest<T>(endpoint, {
        ...options,
        headers: { ...options.headers, 'X-Request-Id': requestId },
      }, {
        ...extra,
        onAttempt: () => { attempts++; status = 0; },
        onResponse: response => {
          status = response.status;
          const returnedId = response.headers?.get('X-Request-Id');
          if (validRequestId(returnedId)) requestId = returnedId;
        },
      });
    } catch (error) {
      const original = error as ApiError;
      status = original?.status || status;
      code = original?.diagnosticCode || (status === 408 ? 'timeout' : status >= 400 ? 'http_error' : 'network_error');
      const apiError: ApiError = Object.assign(new Error(original?.message || 'Unable to reach the server'), {
        status: status || undefined, body: original?.body, requestId, diagnosticCode: code,
      });
      apiError.message += ` (Reference: ${requestId})`;
      throw apiError;
    } finally {
      recordApiDiagnostic({
        timestamp: new Date().toISOString(), requestId, resource: diagnosticResource(endpoint),
        method, status, code, durationMs: Date.now() - started, attempts,
      });
    }
  }

  /**
   * @cc [owner:nareshshah139,label:reliability] bounded-clinical-request
   * Every request times out after 30 seconds unless explicitly overridden. Uploads, PDF rendering
   * and sharing, translation, transcription, invoice processing, backups and inventory editor
   * mutations get 120 seconds. A caller's own abort signal cancels the request without a retry.
   * Only safe methods or mutations explicitly marked retryable may retry; deterministic 4xx
   * responses never retry.
   */
  private async performRequest<T>(
    endpoint: string,
    options: RequestInit = {},
    extra?: { timeoutMs?: number; retryUnsafe?: boolean; onAttempt: () => void; onResponse: (response: Response) => void }
  ): Promise<T> {
    const url = `${this.baseURL}${endpoint}`;
    const baseHeaders: Record<string, string> = {
      ...((options.headers as Record<string, string>) || {}),
    };
    if (options.body !== undefined && !(options.body instanceof FormData)) {
      baseHeaders['Content-Type'] = baseHeaders['Content-Type'] || 'application/json';
    }

    // Do not attach Authorization header; rely on HttpOnly cookie

    const method = ((options.method || 'GET') as string).toUpperCase();
    const isSafeMethod = method === 'GET' || method === 'HEAD';
    // Save mutations opt into retries by supplying an idempotency key. If the
    // response is lost after the server commits, the retry returns the cached
    // response instead of applying the mutation twice.
    const maxRetries = isSafeMethod || extra?.retryUnsafe ? 2 : 0;

    const callerSignal = options.signal;
    const timeoutMs = extra?.timeoutMs && extra.timeoutMs > 0 ? extra.timeoutMs :
      options.body instanceof FormData || LONG_RUNNING_REQUEST.test(endpoint) ||
        (!isSafeMethod && INVENTORY_EDITOR_REQUEST.test(endpoint)) ? LONG_RUNNING_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      extra?.onAttempt();
      baseHeaders['X-Request-Attempt'] = String(attempt + 1);
      const controller = new AbortController();
      const abortFromCaller = () => controller.abort();
      if (callerSignal?.aborted) controller.abort();
      callerSignal?.addEventListener('abort', abortFromCaller);
      const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

      try {
        let response: Response;
        try {
          response = await fetch(url, {
            ...options,
            headers: baseHeaders,
            credentials: 'include',
            signal: controller.signal,
          });
          extra?.onResponse(response);
        } catch (err: any) {
          if (err?.name === 'AbortError') {
            if (callerSignal?.aborted) throw err;
            if (attempt < maxRetries) {
              const backoffMs = Math.min(3000, 500 * Math.pow(2, attempt));
              await new Promise((r) => setTimeout(r, backoffMs));
              continue;
            }
            const timeoutMessage = isSafeMethod ? 'Request timed out' : 'The save timed out. Check whether it completed before trying again.';
            const apiErr: ApiError = new Error(timeoutMessage);
            apiErr.status = 408;
            apiErr.body = { message: timeoutMessage };
            throw apiErr;
          }
          // For network errors, do not auto-retry unsafe methods
          if (attempt < maxRetries) {
            const backoffMs = Math.min(2000, 500 * Math.pow(2, attempt)) + Math.floor(Math.random() * 250);
            await new Promise((r) => setTimeout(r, backoffMs));
            continue;
          }
          const message = plainFailureMessage(0, isSafeMethod);
          const apiErr: ApiError = new Error(message);
          apiErr.body = { message };
          apiErr.diagnosticCode = 'network_error';
          throw apiErr;
        }

        if (!response.ok) {
          // Retry only transient failures. Validation, auth, and permission
          // errors are deterministic and should be surfaced immediately.
          const transient = response.status === 408 || response.status === 425 ||
            response.status === 429 || response.status >= 500;
          if (transient && attempt < maxRetries) {
            const retryAfter = response.headers.get('Retry-After');
            let delayMs = 0;
            if (retryAfter) {
              const seconds = parseInt(retryAfter, 10);
              if (!Number.isNaN(seconds)) {
                delayMs = seconds * 1000;
              } else {
                const dateMs = Date.parse(retryAfter);
                if (!Number.isNaN(dateMs)) {
                  delayMs = Math.max(0, dateMs - Date.now());
                }
              }
            }
            if (delayMs <= 0) {
              delayMs = Math.min(3000, 500 * Math.pow(2, attempt)) + Math.floor(Math.random() * 250);
            }
            if (delayMs <= MAX_RETRY_DELAY_MS) {
              await new Promise((r) => setTimeout(r, delayMs));
              continue;
            }
          }

          let body: { message?: string } | null = null;
          try {
            body = (await response.json()) as { message?: string };
          } catch {}

          if (response.status === 401 && endpoint !== '/auth/login') {
            this.clearToken();
            handleUnauthorizedRedirect(401);
            if (!body?.message || body.message === 'Unauthorized') body = { ...body, message: SESSION_EXPIRED_MESSAGE };
          }

          if (response.status === 403 && (!body?.message || body.message === 'Forbidden resource')) {
            body = { ...body, message: NO_ACCESS_MESSAGE };
          }
          if (response.status === 429 && (!body?.message || body.message.startsWith('ThrottlerException'))) {
            body = { ...body, message: TOO_MANY_REQUESTS_MESSAGE };
          }
          if (!body?.message || (response.status >= 500 && body.message === 'Internal server error')) {
            body = { ...body, message: plainFailureMessage(response.status, isSafeMethod) };
          }
          const apiErr: ApiError = new Error(body.message);
          apiErr.status = response.status;
          apiErr.body = body;
          throw apiErr;
        }

        if (method !== 'GET' && /^\/(visits|prescriptions|appointments)(\/|$)/.test(endpoint) && typeof window !== 'undefined') {
          window.dispatchEvent(new Event(PATIENT_HISTORY_CHANGED));
        }
        if (response.status === 204) {
          return undefined as T;
        }
        const contentType = response.headers.get('content-type') || '';
        if (!contentType.includes('application/json')) {
          const message = plainFailureMessage(response.status, isSafeMethod);
          const apiErr: ApiError = new Error(message);
          apiErr.status = response.status;
          apiErr.body = { message };
          apiErr.diagnosticCode = 'invalid_response';
          throw apiErr;
        }
        try {
          return (await response.json()) as T;
        } catch {
          const apiErr: ApiError = new Error('The server returned an incomplete response. Check whether the save completed before trying again.');
          apiErr.status = controller.signal.aborted ? 408 : response.status;
          apiErr.diagnosticCode = controller.signal.aborted ? 'timeout' : 'invalid_response';
          throw apiErr;
        }
      } finally {
        clearTimeout(timeoutHandle);
        callerSignal?.removeEventListener('abort', abortFromCaller);
      }
    }

    // Should not reach here
    const apiErr: ApiError = new Error('Request failed');
    apiErr.status = 500;
    apiErr.body = { message: 'Request failed' };
    throw apiErr;
  }

  // Generic CRUD operations
  async get<T>(endpoint: string, params?: Record<string, unknown>): Promise<T> {
    let url = endpoint;
    if (params) {
      const sp = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && value !== '') {
          sp.append(key, String(value));
        }
      }
      const qs = sp.toString();
      if (qs) {
        url = `${endpoint}?${qs}`;
      }
    }
    return this.request<T>(url);
  }

  async post<T>(endpoint: string, data?: unknown, opts?: { idempotencyKey?: string; timeoutMs?: number; keepalive?: boolean }): Promise<T> {
    const headers: Record<string, string> = {};
    if (opts?.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
    return this.request<T>(
      endpoint,
      {
        method: 'POST',
        body: data ? JSON.stringify(data) : undefined,
        headers,
        ...(opts?.keepalive && { keepalive: true }),
      },
      { timeoutMs: opts?.timeoutMs, retryUnsafe: Boolean(opts?.idempotencyKey) }
    );
  }

  async patch<T>(endpoint: string, data: unknown, opts?: { idempotencyKey?: string; keepalive?: boolean }): Promise<T> {
    const headers: Record<string, string> = {};
    if (opts?.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
    return this.request<T>(endpoint, {
      method: 'PATCH',
      body: JSON.stringify(data),
      headers,
      ...(opts?.keepalive && { keepalive: true }),
    }, { retryUnsafe: Boolean(opts?.idempotencyKey) });
  }

  async put<T>(endpoint: string, data: unknown): Promise<T> {
    return this.request<T>(endpoint, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async delete<T>(endpoint: string, opts?: { idempotencyKey?: string }): Promise<T> {
    const headers: Record<string, string> = {};
    if (opts?.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
    return this.request<T>(endpoint, {
      method: 'DELETE',
      headers,
    }, { retryUnsafe: Boolean(opts?.idempotencyKey) });
  }

  // Specific API methods
  // Patients
  async getPatients(params?: Record<string, unknown>) {
    return this.get<import('./types').GetPatientsResponse>('/patients', params);
  }

  async createPatient(data: Record<string, unknown>) {
    return this.post('/patients', data);
  }

  async getPatient(id: string) {
    return this.get(`/patients/${id}`);
  }

  async updatePatient(id: string, data: Record<string, unknown>) {
    return this.patch(`/patients/${id}`, data);
  }

  async archivePatient(id: string) {
    return this.post(`/patients/${id}/archive`, {});
  }

  async unarchivePatient(id: string) {
    return this.post(`/patients/${id}/unarchive`, {});
  }

  async linkPortalUser(patientId: string, data: Record<string, unknown>) {
    return this.post(`/patients/${patientId}/link-user`, data);
  }

  async unlinkPortalUser(patientId: string) {
    return this.post(`/patients/${patientId}/unlink-user`, {});
  }

  async getPortalUser(patientId: string) {
    return this.get(`/patients/${patientId}/portal-user`);
  }

  async getPatientNextAppointment(patientId: string) {
    return this.get<{ appointment: { id: string; date: string; slot: string; doctor?: { firstName?: string; lastName?: string } | null } | null }>(`/patients/${patientId}/next-appointment`);
  }

  async sendAppointmentReminder(patientId: string) {
    return this.post(`/patients/${patientId}/send-appointment-reminder`, {});
  }

  // Appointments
  async getAppointments(params?: Record<string, unknown>) {
    return this.get('/appointments', params);
  }

  async createAppointment(data: Record<string, unknown>, opts?: { idempotencyKey?: string }) {
    return this.post<import('./types').Appointment>('/appointments', data, opts);
  }

  async getAppointment<T = unknown>(id: string): Promise<T> {
    return this.get<T>(`/appointments/${id}`);
  }

  async updateAppointment(id: string, data: Record<string, unknown>, opts?: { idempotencyKey?: string }) {
    return this.patch(`/appointments/${id}`, data, opts);
  }

  async deleteAppointment(id: string, opts?: { idempotencyKey?: string }) {
    return this.delete(`/appointments/${id}`, opts);
  }

  async getAvailableSlots(params: Record<string, unknown>) {
    return this.get<import('./types').GetAvailableSlotsResponse>('/appointments/available-slots', params);
  }

  async rescheduleAppointment(id: string, data: RescheduleAppointmentPayload, opts?: { idempotencyKey?: string }) {
    return this.post<import('./types').Appointment>(`/appointments/${id}/reschedule`, data, opts);
  }

  async getDoctorSchedule(doctorId: string, date: string) {
    return this.get<import('./types').GetDoctorScheduleResponse>(`/appointments/doctor/${doctorId}/schedule`, { date });
  }

  async getRooms() {
    return this.get<import('./types').GetRoomsResponse>('/appointments/rooms');
  }

  // Fee list
  async getClinicFees() {
    return this.get<{ fees: import('./types').ClinicFee[] }>('/billing/fees');
  }

  async setClinicFee(billType: import('./types').BillType, amount: number | null, version: number) {
    return this.put<import('./types').ClinicFee>(`/billing/fees/${billType}`, { amount, version });
  }

  // Clinic investigations
  async getClinicInvestigations() {
    return this.get<Array<{ id: string; name: string }>>('/clinic-investigations');
  }

  async createClinicInvestigation(data: { name: string }) {
    return this.post<{ id: string; name: string }>('/clinic-investigations', data);
  }

  async renameClinicInvestigation(id: string, name: string) {
    return this.patch<{ id: string; name: string }>(`/clinic-investigations/${id}`, { name });
  }

  async deleteClinicInvestigation(id: string) {
    return this.delete<{ id: string }>(`/clinic-investigations/${id}`);
  }

  // Doctor availability
  async getDoctorAvailability(doctorId: string, params?: { from?: string; to?: string }) {
    return this.get<import('./doctor-availability').DoctorAvailability>(`/doctor-availability/${doctorId}`, params);
  }

  async getDoctorDay(doctorId: string, date: string) {
    return this.get<import('./doctor-availability').DoctorDay>(`/doctor-availability/${doctorId}/day`, { date });
  }

  async replaceDoctorHours(doctorId: string, hours: import('./doctor-availability').WeeklyShift[]) {
    return this.put<import('./doctor-availability').DoctorAvailability>(`/doctor-availability/${doctorId}/hours`, { hours });
  }

  async setDoctorBookingLimit(doctorId: string, maxBookingsPerSlot: number) {
    return this.put<import('./doctor-availability').DoctorAvailability>(`/doctor-availability/${doctorId}/booking-limit`, { maxBookingsPerSlot });
  }

  async getBranchHolidays(params?: { from?: string; to?: string }) {
    return this.get<import('./doctor-availability').TimeOff[]>('/doctor-availability/holidays', params);
  }

  async createTimeOff(body: import('./doctor-availability').NewTimeOff) {
    return this.post<import('./doctor-availability').TimeOff>('/doctor-availability/time-off', body);
  }

  async deleteTimeOff(id: string) {
    return this.delete<{ deleted: boolean; id: string }>(`/doctor-availability/time-off/${id}`);
  }

  async getAllRooms() {
    return this.get<import('./types').GetRoomsResponse>('/appointments/rooms/all');
  }

  async createRoom(roomData: { name: string; type: string; capacity: number; isActive: boolean }) {
    return this.post('/appointments/rooms', roomData);
  }

  async updateRoom(roomId: string, roomData: { name: string; type: string; capacity: number; isActive: boolean }) {
    return this.patch(`/appointments/rooms/${roomId}`, roomData);
  }

  async deleteRoom(roomId: string) {
    return this.delete(`/appointments/rooms/${roomId}`);
  }

  async getRoomSchedule(roomId: string, date: string, calendar?: AppointmentCalendar) {
    return this.get<import('./types').RoomSchedule>(`/appointments/room/${roomId}/schedule`, { date, calendar });
  }

  // Visits
  async getVisits(params?: Record<string, unknown>) {
    return this.get('/visits', params);
  }

  async getOpenVisit(patientId: string, doctorId: string) {
    return this.get<{ visit: import('./types').OpenVisitSummary | null }>('/visits/open', { patientId, doctorId });
  }

  async createVisit(data: Record<string, unknown>, opts?: { idempotencyKey?: string; keepalive?: boolean }) {
    return this.post('/visits', data, opts);
  }

  async updateVisit(id: string, data: Record<string, unknown>, opts?: { idempotencyKey?: string; keepalive?: boolean }) {
    return this.patch(`/visits/${id}`, data, opts);
  }

  async completeVisit(id: string, data: Record<string, unknown>, opts?: { idempotencyKey?: string }) {
    return this.post<Partial<import('./types').VisitDetails>>(`/visits/${id}/complete`, data, opts);
  }

  // Procedures
  async getMyProcedureAccess() {
    return this.get<import('@/components/procedures/procedure-access').MyProcedureAccess>('/procedures/access/me');
  }

  async getProcedureAccess() {
    return this.get<import('@/components/procedures/procedure-access').ProcedureAccess>('/procedures/access');
  }

  async updateProcedureAccess(data: import('@/components/procedures/procedure-access').ProcedureAccess) {
    return this.put<import('@/components/procedures/procedure-access').ProcedureAccess>('/procedures/access', data);
  }

  async createProcedure(data: Record<string, unknown>) {
    return this.post('/procedures', data);
  }

  async updateProcedure(id: string, data: Record<string, unknown>) {
    return this.patch(`/procedures/${id}`, data);
  }

  async getPatientVisitHistory<T = unknown>(patientId: string, params?: { limit?: number; offset?: number; includeAppointments?: boolean; startDate?: string; endDate?: string }): Promise<T> {
    return this.get<T>(`/visits/patient/${patientId}/history`, params || {});
  }

  async getAllPatientVisitHistory<T = Record<string, any>>(patientId: string, includeAppointments = false): Promise<T[]> {
    const result: T[] = [];
    let offset = 0;
    for (;;) {
      const page = await this.getPatientVisitHistory<{ visits: T[]; pagination?: { hasMore: boolean } }>(patientId, { limit: 100, offset, includeAppointments });
      const entries = Array.isArray(page) ? page : page.visits || [];
      result.push(...entries);
      if (!page.pagination?.hasMore) return result;
      if (!entries.length) throw new Error('History pagination returned an empty page. Please refresh.');
      offset += entries.length;
    }
  }

  // Billing
  async getInvoices(params?: Record<string, unknown>) {
    return this.get('/billing/invoices', params);
  }

  async getInvoiceById(id: string) {
    return this.get(`/billing/invoices/${id}`);
  }

  async createInvoice(data: Record<string, unknown>) {
    return this.post('/billing/invoices', data);
  }

  async getClinicBillRegister(params: Record<string, unknown>) {
    return this.get<import('@/components/billing/clinic-bill-model').ClinicBillRegister>('/billing/register', params);
  }

  async getClinicReceipt(invoiceId: string) {
    return this.get<import('@/components/billing/clinic-bill-model').ClinicReceipt>(`/billing/invoices/${encodeURIComponent(invoiceId)}/receipt`);
  }

  async collectClinicPayment(payment: { invoiceId: string; amount: number; method: string; reference?: string; receivedOn?: string }, idempotencyKey: string) {
    return this.post('/billing/payments', payment, { idempotencyKey });
  }

  async voidInvoice(invoiceId: string, reason: string) {
    return this.delete(`/billing/invoices/${encodeURIComponent(invoiceId)}?reason=${encodeURIComponent(reason)}`);
  }

  async refundPayment(data: { paymentId: string; amount: number; notes?: string }) {
    return this.post('/billing/refunds', data);
  }

  async getPharmacyInvoices(params?: Record<string, unknown>) {
    return this.get<import('./types').PharmacyInvoiceListResponse>('/pharmacy/invoices', params);
  }

  async getPharmacyInvoiceById(id: string) {
    return this.get<import('./types').PharmacyInvoiceSummary>(`/pharmacy/invoices/${id}`);
  }

  async getPharmacyInvoicePrintData(
    id: string,
    params?: { format?: 'A5' | 'THERMAL_80MM'; copyType?: 'ORIGINAL' | 'DUPLICATE' }
  ) {
    return this.get(`/pharmacy/invoices/${id}/print-data`, params || {});
  }

  async getPharmacyPurchaseDistributorAnalytics<T = unknown>(
    params?: Record<string, unknown>
  ): Promise<T> {
    return this.get<T>('/pharmacy/purchase-invoices/analytics/distributors', params || {});
  }

  async getPharmacyPurchaseInvoices<T = unknown>(
    params?: Record<string, unknown>
  ): Promise<T> {
    return this.get<T>('/pharmacy/purchase-invoices', params || {});
  }

  async getPharmacyPurchaseInvoiceById<T = unknown>(id: string): Promise<T> {
    return this.get<T>(`/pharmacy/purchase-invoices/${id}`);
  }

  async getUnlinkedPurchaseDocuments<T = unknown>(): Promise<T> {
    return this.get<T>('/pharmacy/purchase-invoices/documents');
  }

  async createPharmacyPurchaseInvoiceDraft<T = unknown>(
    data: Record<string, unknown>
  ): Promise<T> {
    const payload = JSON.stringify(data);
    if (this.purchaseSaveAttempt?.payload !== payload) {
      this.purchaseSaveAttempt = { payload, key: `purchase-${this.newOperationKey()}` };
    }
    const attempt = this.purchaseSaveAttempt;
    const saved = await this.post<T>('/pharmacy/purchase-invoices/drafts', data, { idempotencyKey: attempt.key });
    if (this.purchaseSaveAttempt === attempt) this.purchaseSaveAttempt = undefined;
    return saved;
  }

  async updatePharmacyPurchaseInvoiceDraft<T = unknown>(id: string, data: Record<string, unknown>): Promise<T> {
    return this.patch<T>(`/pharmacy/purchase-invoices/drafts/${id}`, data);
  }

  async suggestPharmacyPurchaseMasterMatches<T = unknown>(
    data: { items: Record<string, unknown>[]; supplierGstin?: string }
  ): Promise<T> {
    return this.post<T>('/pharmacy/purchase-invoices/master-matches', data);
  }

  async getPharmacyPurchaseLearningMetrics<T = unknown>(params: { from: string; to: string }): Promise<T> {
    return this.get<T>('/pharmacy/purchase-invoices/learning/metrics', params);
  }

  async getPharmacyPurchaseLearningLessons<T = unknown>(): Promise<T> {
    return this.get<T>('/pharmacy/purchase-invoices/learning/lessons');
  }

  async forgetPharmacyPurchaseLearningLesson<T = unknown>(lessonKey: string): Promise<T> {
    return this.post<T>('/pharmacy/purchase-invoices/learning/lessons/forget', { lessonKey });
  }

  async confirmPharmacyPurchaseMaster<T = unknown>(
    data: Record<string, unknown>
  ): Promise<T> {
    return this.post<T>('/pharmacy/purchase-invoices/master-confirmations', data);
  }

  async reviewPharmacyPurchaseInvoice<T = unknown>(
    id: string,
    data: Record<string, unknown>
  ): Promise<T> {
    return this.patch<T>(`/pharmacy/purchase-invoices/${id}/review`, data);
  }

  async reopenPharmacyPurchaseInvoiceReview<T = unknown>(id: string, expectedUpdatedAt: string, reason: string): Promise<T> {
    return this.post<T>(`/pharmacy/purchase-invoices/${id}/reopen-review`, { expectedUpdatedAt, reason });
  }

  async commitPharmacyPurchaseInvoiceStock<T = unknown>(id: string): Promise<T> {
    return this.post<T>(`/pharmacy/purchase-invoices/${id}/commit-stock`, {});
  }

  async processPharmacyPurchaseInvoice<T = unknown>(id: string): Promise<T> {
    return this.post<T>(`/pharmacy/purchase-invoices/${id}/process`, {});
  }

  async updatePharmacyInvoice(id: string, data: Record<string, unknown>) {
    return this.patch<import('./types').PharmacyInvoiceSummary>(`/pharmacy/invoices/${id}`, data);
  }

  async getPharmacyDashboard<T = unknown>() {
    return this.get<T>('/pharmacy/dashboard');
  }

  async getPharmacyAgentStatus<T = unknown>() {
    return this.get<T>('/pharmacy/agent/status');
  }

  async listPharmacyAgentSessions<T = unknown>() {
    return this.get<T>('/pharmacy/agent/sessions');
  }

  async createPharmacyAgentSession<T = unknown>(data?: { title?: string }) {
    return this.post<T>('/pharmacy/agent/sessions', data || {});
  }

  async getPharmacyAgentSession<T = unknown>(sessionId: string) {
    return this.get<T>(`/pharmacy/agent/sessions/${sessionId}`);
  }

  async archivePharmacyAgentSession<T = unknown>(sessionId: string) {
    return this.post<T>(`/pharmacy/agent/sessions/${sessionId}/archive`, {});
  }

  async restorePharmacyAgentSession<T = unknown>(sessionId: string) {
    return this.post<T>(`/pharmacy/agent/sessions/${sessionId}/restore`, {});
  }

  async uploadPharmacyAgentAttachment<T = unknown>(sessionId: string, file: File) {
    const formData = new FormData();
    formData.append('file', file);
    return this.request<T>(
      `/pharmacy/agent/sessions/${sessionId}/attachments`,
      {
        method: 'POST',
        body: formData,
      },
      { timeoutMs: 120000 }
    );
  }

  async sendPharmacyAgentMessage<T = unknown>(
    sessionId: string,
    data: { message: string; attachmentIds?: string[] }
  ) {
    return this.post<T>(`/pharmacy/agent/sessions/${sessionId}/messages`, data, {
      timeoutMs: 180000,
    });
  }

  async listPharmacyAgentProposals<T = unknown>(sessionId: string) {
    return this.get<T>(`/pharmacy/agent/sessions/${sessionId}/proposals`);
  }

  async applyPharmacyAgentProposal<T = unknown>(proposalId: string) {
    return this.post<T>(`/pharmacy/agent/proposals/${proposalId}/apply`, {}, {
      timeoutMs: 120000,
    });
  }

  async rejectPharmacyAgentProposal<T = unknown>(proposalId: string, reason?: string) {
    return this.post<T>(`/pharmacy/agent/proposals/${proposalId}/reject`, {
      reason,
    });
  }

  async processPayment(data: Record<string, unknown>) {
    return this.post('/billing/payments', data);
  }

  async generateSampleInvoices(payload?: { maxPatients?: number; perPatient?: number }) {
    return this.post('/billing/invoices/generate-samples', payload || {});
  }

  // Inventory
  async getInventoryItems(
    params?: Record<string, unknown>
  ): Promise<{ items: InventoryItem[]; pagination?: { page: number; limit: number; total: number; totalPages: number }; total?: number } | InventoryItem[]> {
    return this.get<{ items: InventoryItem[]; pagination?: { page: number; limit: number; total: number; totalPages: number }; total?: number } | InventoryItem[]>('/inventory/items', params);
  }

  async createInventoryItem(data: Record<string, unknown>) {
    return this.post<InventoryItem | PendingApprovalResponse>('/inventory/items', data);
  }

  async updateInventoryItem(id: string, data: Record<string, unknown>) {
    return this.patch(`/inventory/items/${id}`, data);
  }

  async importInventoryStarterExcel<T = unknown>(file: File): Promise<T> {
    const formData = new FormData();
    formData.append('file', file);
    return this.request<T>(
      '/inventory/items/import',
      {
        method: 'POST',
        body: formData,
      },
      { timeoutMs: 120000 }
    );
  }

  async getInventoryImportOutcome<T = unknown>(id: string): Promise<T> {
    return this.get<T>(`/inventory/imports/${encodeURIComponent(id)}`);
  }

  async retryInventoryImportRows<T = unknown>(id: string): Promise<T> {
    return this.request<T>(`/inventory/imports/${encodeURIComponent(id)}/retry-failed-rows`, { method: 'POST' }, { timeoutMs: 120000 });
  }

  async deleteInventoryItem(id: string) {
    return this.delete(`/inventory/items/${id}`);
  }

  async adjustStock(data: { operationId: string; itemId: string; adjustmentQuantity: number; reason?: string; notes?: string; batchNumber?: string; expiryDate?: string }) {
    return this.post('/inventory/adjustments', data);
  }

  async getStockOperationOutcome<T = unknown>(operationId: string): Promise<T> {
    return this.get<T>(`/inventory/operations/${encodeURIComponent(operationId)}`);
  }

  async getInventoryStatistics() {
    return this.get('/inventory/statistics');
  }

  async getDrugInventoryCatalog(
    params?: Record<string, unknown>
  ): Promise<{ data: DrugInventoryCatalogRow[]; pagination?: { page: number; limit: number; total: number; pages: number } }> {
    return this.get('/drugs', params);
  }

  async getDrugInventoryChangeRequests(params?: {
    status?: DrugInventoryChangeStatus;
    search?: string;
    page?: number;
    limit?: number;
  }): Promise<DrugInventoryChangeRequestResponse> {
    return this.get('/drugs/inventory-change-requests', params);
  }

  async submitDrugInventoryChanges(
    changes: Array<{
      drugId?: string;
      inventoryItemId?: string;
      scope?: 'BATCH';
      expectedUpdatedAt?: string;
      proposedPrice?: number;
      proposedStock?: number;
      reason?: string;
    }>
  ) {
    return this.post<{ data: DrugInventoryChangeRequest[]; summary: { submitted: number } }>(
      '/drugs/inventory-change-requests',
      { changes }
    );
  }

  async approveDrugInventoryChangeRequest(id: string, reviewNote?: string) {
    return this.post<DrugInventoryChangeRequest>(
      `/drugs/inventory-change-requests/${id}/approve`,
      { reviewNote }
    );
  }

  async rejectDrugInventoryChangeRequest(id: string, reviewNote?: string) {
    return this.post<DrugInventoryChangeRequest>(
      `/drugs/inventory-change-requests/${id}/reject`,
      { reviewNote }
    );
  }

  async getInventoryItemRequests(status?: InventoryItemRequestStatus) {
    return this.get<InventoryItemRequest[]>('/inventory/item-requests', { status });
  }

  async getInventoryItemRequestPendingCount() {
    return this.get<{ count: number }>('/inventory/item-requests/pending-count');
  }

  async approveInventoryItemRequest(id: string) {
    return this.post<InventoryItemRequest>(`/inventory/item-requests/${id}/approve`, {});
  }

  async rejectInventoryItemRequest(id: string, note: string) {
    return this.post<InventoryItemRequest>(`/inventory/item-requests/${id}/reject`, { note });
  }

  // Reports
  async getRevenueReport(params: Record<string, unknown>) {
    return this.get('/reports/revenue', params);
  }

  async getPatientReport(params: Record<string, unknown>) {
    return this.get('/reports/patients', params);
  }

  async getDoctorReport(params: Record<string, unknown>) {
    return this.get('/reports/doctors', params);
  }

  async getSystemAlerts<T = unknown>() {
    return this.get<T>('/reports/alerts');
  }

  // Users
  async getUsers(params?: Record<string, unknown>) {
    return this.get<import('./types').GetUsersResponse>('/users', params);
  }

  async createUser(data: Record<string, unknown>) {
    return this.post('/users', data);
  }

  async updateUser(id: string, data: Record<string, unknown>) {
    return this.patch(`/users/${id}`, data);
  }

  async getUser(id: string) {
    return this.get(`/users/${id}`);
  }

  async getClinicDetails(branchId: string) {
    return this.get<ClinicDetails>(`/users/branches/${encodeURIComponent(branchId)}`);
  }

  async updateClinicDetails(branchId: string, data: Partial<ClinicDetails>) {
    return this.patch<ClinicDetails>(`/users/branches/${encodeURIComponent(branchId)}`, data);
  }

  async updateUserProfile(id: string, data: Record<string, unknown>) {
    return this.patch(`/users/${id}/profile`, data);
  }

  async getDoctorSignature(doctorId: string) {
    return this.get<{ signature: { id: string; url: string; width?: number; height?: number } | null }>(`/users/${encodeURIComponent(doctorId)}/signature`);
  }

  async uploadOwnSignature(file: File) {
    const formData = new FormData();
    formData.append('file', file);
    return this.request<{ signature: { id: string; url: string } }>('/users/me/signature', { method: 'POST', body: formData });
  }

  async removeOwnSignature() {
    return this.delete('/users/me/signature');
  }

  async getIssueReportStatus() {
    return this.get<{ enabled: boolean }>('/issue-reports/status');
  }

  async submitIssueReport(formData: FormData) {
    return this.request<{ number: number; url: string }>('/issue-reports', { method: 'POST', body: formData }, { timeoutMs: 60_000 });
  }

  async getDoctorLetterhead(doctorId: string) {
    return this.get<{ letterhead: DoctorLetterhead | null }>(`/users/${encodeURIComponent(doctorId)}/letterhead`);
  }

  async uploadOwnLetterhead(file: File) {
    const formData = new FormData();
    formData.append('file', file);
    return this.request<{ letterhead: DoctorLetterhead }>('/users/me/letterhead', { method: 'POST', body: formData });
  }

  async removeOwnLetterhead() {
    return this.delete('/users/me/letterhead');
  }

  async deleteUser(id: string) {
    return this.delete(`/users/${id}`);
  }

  async getRoles(params?: Record<string, unknown>) {
    return this.get('/users/roles', params || {});
  }

  async getPermissions(params?: Record<string, unknown>) {
    return this.get('/users/permissions', params || {});
  }

  async assignRole(userId: string, payload: { role: string; permissions?: string[] }) {
    return this.patch(`/users/${userId}/role`, payload);
  }

  async getUserPermissions(userId: string) {
    return this.get<UserPermissions>(`/users/${userId}/permissions`);
  }

  async updateUserPermissions(userId: string, permissions: string[]) {
    return this.patch(`/users/${userId}/permissions`, { permissions });
  }

  async getUserStatistics() {
    return this.get('/users/statistics');
  }

  // Prescriptions
  async createPrescription(
    data: Record<string, unknown>,
    opts?: { idempotencyKey?: string; timeoutMs?: number }
  ) {
    const base = JSON.stringify(data || {});
    const autoKey = `cms:POST:prescriptions:create:${this.djb2Hash(base)}`;
    return this.post('/prescriptions', data, { idempotencyKey: opts?.idempotencyKey || autoKey, timeoutMs: opts?.timeoutMs });
  }

  /** Persist a new prescription and immediately render its server-side PDF. */
  async createPrescriptionAndPdf(
    data: Record<string, unknown>,
    opts?: {
      idempotencyKey?: string;
      timeoutMs?: number;
      pdf?: { profileId?: string; includeAssets?: boolean; grayscale?: boolean; showSignature?: boolean };
    },
  ) {
    const prescription = await this.createPrescription(data, {
      idempotencyKey: opts?.idempotencyKey,
      timeoutMs: opts?.timeoutMs,
    }) as { id?: string };
    if (!prescription?.id) {
      throw new Error('The server did not return a prescription ID, so the PDF could not be generated.');
    }

    const pdf = await this.generatePrescriptionPdf(prescription.id, opts?.pdf);
    let bytes = '';
    try {
      if (pdf?.fileUrl?.startsWith('data:application/pdf;base64,')) bytes = atob(pdf.fileUrl.split(',')[1]);
    } catch { /* Invalid base64 is handled by the validation below. */ }
    if (!bytes.startsWith('%PDF-') || bytes.length !== pdf.fileSize || !pdf.fileName?.endsWith('.pdf')) {
      throw new Error('The server returned an invalid or empty prescription PDF.');
    }
    return { prescription, pdf };
  }

  async createQuickPrescription(
    data: Record<string, unknown>,
    opts?: { idempotencyKey?: string; timeoutMs?: number }
  ) {
    const autoKey = `cms:POST:prescriptions:pad:${this.newOperationKey()}`;
    return this.post('/prescriptions/pad', data, { idempotencyKey: opts?.idempotencyKey || autoKey, timeoutMs: opts?.timeoutMs });
  }

  async updatePrescription(
    id: string,
    data: Record<string, unknown>,
    opts?: { idempotencyKey?: string }
  ) {
    // A new save must not replay an earlier A -> B -> A edit. Transport retries
    // retain this key because patch() constructs the request only once.
    const autoKey = `cms:PATCH:prescriptions:update:${id}:${this.newOperationKey()}`;
    return this.patch(`/prescriptions/${id}`, data, { idempotencyKey: opts?.idempotencyKey || autoKey });
  }

  async getPrescription<T = unknown>(id: string): Promise<T> {
    return this.get<T>(`/prescriptions/${id}`);
  }

  async getPatientPrescriptionHistory<T = unknown>(patientId: string, params?: { limit?: number; drugName?: string }): Promise<T> {
    return this.get<T>('/prescriptions/history', { patientId, ...(params || {}) });
  }

  async searchDrugs(params: Record<string, unknown>) {
    return this.get('/prescriptions/drugs/autocomplete', params);
  }

  async getPrescriptionTemplates(params?: Record<string, unknown>) {
    return this.get('/prescriptions/templates', params || {});
  }

  async createPrescriptionTemplate(data: Record<string, unknown>, opts?: { idempotencyKey?: string; timeoutMs?: number }) {
    const base = JSON.stringify(data || {});
    const autoKey = `cms:POST:prescriptions:template:${this.djb2Hash(base)}`;
    return this.post('/prescriptions/templates', data, {
      idempotencyKey: opts?.idempotencyKey || autoKey,
      timeoutMs: opts?.timeoutMs,
    });
  }

  async deletePrescriptionTemplate(templateId: string) {
    return this.delete(`/prescriptions/templates/${templateId}`);
  }

  async recordTemplateUsage(templateId: string, data: { prescriptionId?: string; variant?: string; alignmentDx?: unknown }) {
    return this.post(`/prescriptions/templates/${templateId}/usage`, data);
  }

  // Prescription Template Versioning
  async getPrescriptionTemplateVersions(templateId: string) {
    return this.get(`/prescriptions/templates/${templateId}/versions`);
  }

  async createPrescriptionTemplateVersion(templateId: string, data: { language?: string; content: unknown; changeNotes?: string }) {
    return this.post(`/prescriptions/templates/${templateId}/versions`, data);
  }

  async submitPrescriptionTemplateVersion(templateId: string, versionId: string) {
    return this.post(`/prescriptions/templates/${templateId}/versions/${versionId}/submit`, {});
  }

  async approvePrescriptionTemplateVersion(templateId: string, versionId: string, note?: string) {
    return this.post(`/prescriptions/templates/${templateId}/versions/${versionId}/approve`, { note });
  }

  async rejectPrescriptionTemplateVersion(templateId: string, versionId: string, note?: string) {
    return this.post(`/prescriptions/templates/${templateId}/versions/${versionId}/reject`, { note });
  }

  // Clinic Asset Library
  async getClinicAssets(params?: { type?: 'LOGO' | 'STAMP' | 'SIGNATURE' }) {
    return this.get('/prescriptions/assets', params || {});
  }

  async upsertClinicAsset(data: { id?: string; type: 'LOGO'|'STAMP'|'SIGNATURE'; name: string; url: string; opacity?: number; scale?: number; rotationDeg?: number; crop?: unknown; placement?: unknown; isActive?: boolean }) {
    return this.post('/prescriptions/assets', data);
  }

  async deleteClinicAsset(id: string) {
    return this.delete(`/prescriptions/assets/${id}`);
  }

  // Printer Profiles
  /** Profiles visible for printing this doctor's prescriptions; `appliesByDefault` marks the one to preselect. */
  async getPrinterProfiles(doctorId?: string) {
    return this.get('/prescriptions/printer-profiles', doctorId ? { doctorId } : undefined);
  }

  async upsertPrinterProfile(data: { id?: string; name: string; paperPreset?: string; topMarginPx?: number; leftMarginPx?: number; rightMarginPx?: number; bottomMarginPx?: number; contentOffsetXPx?: number; contentOffsetYPx?: number; grayscale?: boolean; bleedSafeMm?: number; metadata?: unknown; isDefault?: boolean }) {
    return this.post('/prescriptions/printer-profiles', data);
  }

  async setDefaultPrinterProfile(id: string) {
    return this.post(`/prescriptions/printer-profiles/${id}/default`, {});
  }

  async deletePrinterProfile(id: string) {
    return this.delete(`/prescriptions/printer-profiles/${id}`);
  }

  // PDF Generation & Share
  async generatePrescriptionPdf(id: string, data?: { profileId?: string; includeAssets?: boolean; grayscale?: boolean; showSignature?: boolean }) {
    // Generate from the current saved state, not a permanently cached PDF.
    const autoKey = `cms:POST:prescriptions:pdf:${id}:${this.newOperationKey()}`;
    return this.post<{ fileUrl: string; fileName: string; fileSize: number }>(
      `/prescriptions/${id}/pdf`,
      data || {},
      { idempotencyKey: autoKey },
    );
  }

  async sharePrescription(id: string, data: { channel: 'EMAIL'|'WHATSAPP'; to: string; message?: string; includePdf?: boolean; showSignature?: boolean }) {
    return this.post(`/prescriptions/${id}/share`, data);
  }

  async sharePrescriptionPreview(id: string, file: File, data: { channel: 'EMAIL'|'WHATSAPP'; to: string; message?: string }) {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('channel', data.channel);
    formData.append('to', data.to);
    if (data.message) formData.append('message', data.message);
    return this.request(`/prescriptions/${encodeURIComponent(id)}/share-preview`, { method: 'POST', body: formData }, { timeoutMs: 120000 });
  }

  async recordPrescriptionPrintEvent(id: string, data: { eventType: string; channel?: string; count?: number; metadata?: unknown }) {
    return this.post(`/prescriptions/${id}/print-events`, data);
  }

  async getPrescriptionPrintEvents(id: string) {
    return this.get(`/prescriptions/${id}/print-events`);
  }

  async previewDrugInteractions(items: unknown[]) {
    return this.post('/prescriptions/interactions/preview', { items });
  }

  // Translation Memory
  async listTranslationMemory(params?: { fieldKey?: string; q?: string; targetLanguage?: string }) {
    return this.get('/prescriptions/translations', params || {});
  }

  async upsertTranslationMemory(data: { fieldKey: string; sourceText: string; targetLanguage: string; targetText: string; confidence?: number }) {
    return this.post('/prescriptions/translations', data);
  }

  async autocompletePrescriptionField(params: { field: string; patientId: string; visitId?: string; q?: string; limit?: number }) {
    return this.get('/prescriptions/fields/autocomplete', params);
  }

  // 1MG proxy endpoints
  async oneMgSearch(query: string, limit = 10) {
    return this.get('/pharmacy/1mg/search', { q: query, limit });
  }
  async oneMgProduct(sku: string) {
    return this.get(`/pharmacy/1mg/products/${sku}`);
  }
  async oneMgCheckInventory(payload: Record<string, unknown>) {
    return this.post('/pharmacy/1mg/check-inventory', payload);
  }
  async oneMgCreateOrder(payload: Record<string, unknown>) {
    return this.post('/pharmacy/1mg/orders', payload);
  }

  // Admin operations
  async createDatabaseBackup() {
    return this.post('/auth/backup', {});
  }

  // Utilities
  async translateTexts(target: 'HI' | 'TE', texts: string[]): Promise<{ translations: string[] }> {
    return this.post<{ translations: string[] }>('/visits/translate', { target, texts });
  }

  // WhatsApp Templates
  async getWhatsAppTemplates(params?: { touchpoint?: string }) {
    return this.get('/whatsapp/templates', params || {});
  }

  async createWhatsAppTemplate(data: {
    name: string;
    touchpoint: string;
    language?: string;
    contentHtml?: string;
    contentText: string;
    variables?: string[];
    ownerScope?: 'ME' | 'BRANCH';
  }) {
    return this.post('/whatsapp/templates', data);
  }

  async updateWhatsAppTemplate(id: string, data: {
    name?: string;
    touchpoint?: string;
    language?: string;
    contentHtml?: string;
    contentText?: string;
    variables?: string[];
    isActive?: boolean;
  }) {
    return this.patch(`/whatsapp/templates/${id}`, data);
  }

  async deleteWhatsAppTemplate(id: string) {
    return this.delete(`/whatsapp/templates/${id}`);
  }

  async generateWhatsAppTemplate(data: {
    touchpoint: string;
    language?: string;
    variables?: string[];
    hints?: string;
    tone?: 'formal' | 'friendly' | 'concise' | 'detailed';
  }) {
    return this.post('/whatsapp/templates/generate', data, { timeoutMs: 15000 });
  }

  async testWhatsAppTemplate(id: string, data: { to: string; variables?: Record<string, string> }) {
    return this.post(`/whatsapp/templates/${id}/test`, data);
  }

  // Google Calendar
  async getGoogleCalendarConfigured() {
    return this.get<{ configured: boolean }>('/google-calendar/configured');
  }

  async getGoogleCalendarStatus() {
    return this.get<{ connected: boolean; calendarId?: string | null; email?: string | null }>('/google-calendar/status');
  }

  async getGoogleCalendarDoctorStatus(doctorId: string) {
    return this.get<{ connected: boolean; calendarId?: string | null; email?: string | null }>(`/google-calendar/status/${doctorId}`);
  }

  async getGoogleCalendarAuthUrl(redirect?: string) {
    return this.get<{ url: string }>('/google-calendar/auth-url', redirect ? { redirect } : undefined);
  }

  async exchangeGoogleCalendarCode(code: string, state: string | null) {
    return this.post<{ success: boolean; calendarId?: string; email?: string | null; redirect?: string }>('/google-calendar/exchange', { code, state });
  }

  async disconnectGoogleCalendar() {
    return this.post('/google-calendar/disconnect', {});
  }

  async getInboxRecipients() {
    return this.get<InboxStaff[]>('/inbox/recipients');
  }

  async getInboxThreads(params?: { kind?: InboxKind; cursor?: string; limit?: number }) {
    return this.get<InboxThreadPage>('/inbox/threads', params);
  }

  async getInboxUnreadCount() {
    return this.get<InboxUnread>('/inbox/unread-count');
  }

  async getInboxThread(id: string) {
    return this.get<InboxThreadDetail>(`/inbox/threads/${id}`);
  }

  async getInboxMessagesBefore(threadId: string, before: string) {
    return this.get<InboxOlderMessages>(`/inbox/threads/${threadId}/messages`, { before });
  }

  async getInboxMessagesAfter(threadId: string, after: string) {
    return this.get<InboxNewerMessages>(`/inbox/threads/${threadId}/messages`, { after });
  }

  async createInboxThread(data: { recipientIds: string[]; subject?: string; body: string }) {
    return this.post<InboxThreadDetail>('/inbox/threads', data);
  }

  async sendInboxMessage(threadId: string, body: string) {
    return this.post<SentInboxMessage>(`/inbox/threads/${threadId}/messages`, { body });
  }

  async markInboxThreadRead(threadId: string) {
    return this.post<{ lastReadAt: string }>(`/inbox/threads/${threadId}/read`, {});
  }
}

export const apiClient = new ApiClient();
