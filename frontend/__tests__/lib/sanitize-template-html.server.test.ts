/**
 * @jest-environment node
 */
import { sanitizeTemplateHtml } from '@/lib/sanitize-template-html';

describe('sanitizeTemplateHtml without a browser DOM', () => {
  it('returns nothing rather than passing markup through', () => {
    expect(typeof window).toBe('undefined');
    expect(sanitizeTemplateHtml('<b>Hello</b><img src=x onerror=alert(1)>')).toBe('');
  });
});
