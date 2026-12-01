export type PatientIdentity = { phone: string; name: string };

export function patientIdentity(name: string | null | undefined, phone: string | null | undefined): PatientIdentity | null {
  const digits = String(phone || '').replace(/\D/g, '');
  const normalizedName = String(name || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (digits.length < 7 || !normalizedName) return null;
  return { phone: digits, name: normalizedName };
}
