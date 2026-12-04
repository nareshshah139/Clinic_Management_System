import DOMPurify from 'dompurify';
import { TEMPLATE_HTML_TAGS } from './template-html-tags';

/**
 * @cc [owner:nareshshah139,label:security] sanitize-template-html-for-editor
 * Template HTML MUST pass through this function before it enters the designer, whether it was
 * loaded from storage or returned by the AI generator, so a stored payload never runs in an
 * administrator's session. Without a browser DOM it MUST return an empty string.
 */
export function sanitizeTemplateHtml(html: string): string {
  if (!DOMPurify.isSupported) return '';
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [...TEMPLATE_HTML_TAGS],
    ALLOWED_ATTR: [],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
}

export function templateHtmlToText(html: string): string {
  return (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '').trim();
}
