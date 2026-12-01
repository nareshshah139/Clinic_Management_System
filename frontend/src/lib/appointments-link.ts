const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isAppointmentDate(value?: string | null): value is string {
  if (!value || !ISO_DATE.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * @cc [owner:nareshshah139,label:product] appointments-deep-link
 * A link to the Appointments page MAY name a day as ?date=YYYY-MM-DD, a doctor as ?doctorId= and a patient as ?patientId=.
 * The page MUST open on that day and doctor, MUST ignore a malformed date, and MUST preselect the patient for booking.
 */
export function appointmentsHref(date?: string | null, doctorId?: string | null, patientId?: string | null): string {
  const params = new URLSearchParams();
  if (isAppointmentDate(date)) params.set('date', date);
  if (doctorId) params.set('doctorId', doctorId);
  if (patientId) params.set('patientId', patientId);
  const query = params.toString();
  return query ? `/dashboard/appointments?${query}` : '/dashboard/appointments';
}

export function readAppointmentsLink(search: Pick<URLSearchParams, 'get'>): { date?: string; doctorId?: string } {
  const date = search.get('date');
  return { date: isAppointmentDate(date) ? date : undefined, doctorId: search.get('doctorId') || undefined };
}
