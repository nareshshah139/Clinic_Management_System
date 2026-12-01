export type PatientIdentity = { phone: string; name: string };

export function patientIdentity(name: string | null | undefined, phone: string | null | undefined): PatientIdentity | null {
  const digits = String(phone || '').replace(/\D/g, '');
  const normalizedName = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ');
  if (digits.length < 7 || !normalizedName) return null;
  return { phone: digits, name: normalizedName };
}

export function abhaKey(abhaId: string | null | undefined): string {
  return String(abhaId || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}
