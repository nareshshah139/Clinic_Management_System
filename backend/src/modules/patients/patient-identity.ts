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
  const value = String(abhaId || '');
  const digits = value.replace(/\D/g, '');
  return /^[0-9\s-]+$/.test(value) && digits.length === 14 ? digits : '';
}
