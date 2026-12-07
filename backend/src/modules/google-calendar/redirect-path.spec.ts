import { DEFAULT_CALENDAR_REDIRECT, localRedirectPath } from './redirect-path';

describe('google calendar redirect path', () => {
  it.each([
    '/dashboard/patients',
    '/dashboard/appointments?date=2026-12-04#top',
    '/a/b%20c',
  ])('keeps the local path %s exactly', (path) => {
    expect(localRedirectPath(path)).toBe(path);
  });

  it.each([
    'https://evil.example',
    'http://evil.example/x',
    '//evil.example',
    '///evil.example',
    '/\\evil.example',
    '\\\\evil.example',
    '/\\/evil.example',
    'javascript:alert(1)',
    'evil.example',
    '',
    '/%2fevil.example',
    '/%5Cevil.example',
    '/\t/evil.example',
    '/\n/evil.example',
    '/\r/evil.example',
    '/ok\u0000',
    `/${'a'.repeat(600)}`,
    undefined,
    null,
    42,
    ['/dashboard'],
    { toString: () => '/dashboard' },
  ])('falls back to the default for %j', (value) => {
    expect(localRedirectPath(value)).toBe(DEFAULT_CALENDAR_REDIRECT);
  });
});
