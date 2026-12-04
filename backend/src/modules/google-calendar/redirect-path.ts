export const DEFAULT_CALENDAR_REDIRECT = '/dashboard/appointments';

const ORIGIN = 'http://local.invalid';

/**
 * @cc [owner:nareshshah139,label:security] google-calendar-local-redirect
 * The page a user lands on after connecting Google Calendar MUST be a local absolute path: it
 * starts with a single `/`, has no scheme, no backslash, no control character and no encoded
 * leading slash. Anything else, including a non-string, MUST fall back to
 * /dashboard/appointments, and the accepted value MUST be returned exactly as given.
 */
export function localRedirectPath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return DEFAULT_CALENDAR_REDIRECT;
  if (!value.startsWith('/') || value.startsWith('//')) return DEFAULT_CALENDAR_REDIRECT;
  if (/[\\\u0000-\u001f\u007f]/.test(value) || /^\/(?:%2f|%5c)/i.test(value)) return DEFAULT_CALENDAR_REDIRECT;
  try {
    if (new URL(value, ORIGIN).origin !== ORIGIN) return DEFAULT_CALENDAR_REDIRECT;
  } catch {
    return DEFAULT_CALENDAR_REDIRECT;
  }
  return value;
}
