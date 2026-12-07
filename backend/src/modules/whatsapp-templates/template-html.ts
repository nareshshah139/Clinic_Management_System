import sanitizeHtml from 'sanitize-html';
import { TEMPLATE_HTML_TAGS } from '../../common/template-html-tags';

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [...TEMPLATE_HTML_TAGS],
  allowedAttributes: {},
  disallowedTagsMode: 'discard',
  nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'template', 'svg', 'math', 'iframe', 'object', 'embed'],
};

/**
 * @cc [owner:nareshshah139,label:security] sanitize-template-html
 * Every template contentHtml MUST pass through this function before it is stored and before AI
 * generated HTML is returned. It keeps only the allowlisted formatting tags without attributes, drops
 * disallowed tags and the content of script, style and foreign-content tags, and escapes remaining text.
 */
export function sanitizeTemplateHtml(html: string): string {
  return sanitizeHtml(html, OPTIONS);
}
