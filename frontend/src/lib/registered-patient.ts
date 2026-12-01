import type { Patient } from './types';

/** The patient already on file, from the 409 that registering the same name and phone again gets. */
export function existingPatientFrom(error: unknown): Patient | null {
  const e = error as { status?: number; body?: { existingPatient?: Patient } } | null;
  return e?.status === 409 && e.body?.existingPatient?.id ? e.body.existingPatient : null;
}
