/**
 * @cc [owner:nareshshah139,label:security] whatsapp-template-html-allowlist
 * WhatsApp template HTML MUST keep only these formatting tags and no attributes of any kind.
 * Script, style, frames, svg, math, links, URLs and event handlers MUST NOT survive, both on the
 * server before storage and in the browser before the editor receives the HTML.
 */
export const TEMPLATE_HTML_TAGS: readonly string[] = ['b', 'strong', 'i', 'em', 'u', 's', 'br', 'p', 'div', 'span', 'ul', 'ol', 'li'];
