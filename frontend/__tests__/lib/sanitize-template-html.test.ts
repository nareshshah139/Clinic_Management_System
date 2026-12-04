import { sanitizeTemplateHtml, templateHtmlToText } from '@/lib/sanitize-template-html';
import { TEMPLATE_HTML_TAGS } from '@/lib/template-html-tags';

const ALLOWED = new Set(TEMPLATE_HTML_TAGS);

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html').body;
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

const payloads: Array<[string, string]> = [
  ['an image with an error handler', '<img src=x onerror="window.__xss=1">'],
  ['a script element', '<script>window.__xss=1</script>'],
  ['a javascript: link', '<a href="javascript:window.__xss=1">open</a>'],
  ['an svg with a load handler', '<svg onload="window.__xss=1"><circle r="1"/></svg>'],
  ['an iframe', '<iframe src="javascript:window.__xss=1"></iframe>'],
  ['a math element', '<math><mi xlink:href="javascript:window.__xss=1">x</mi></math>'],
  ['a style element', '<style>body{display:none}</style>'],
  ['a form with an autofocus handler', '<form><input autofocus onfocus="window.__xss=1"></form>'],
  ['a details toggle handler', '<details open ontoggle="window.__xss=1">more</details>'],
  ['a handler on a formatting tag', '<b onmouseover="window.__xss=1">bold</b>'],
  ['style, class, id, data and aria attributes', '<p style="color:red" class="a" id="b" data-x="1" aria-label="c">p</p>'],
];

beforeEach(() => {
  delete (window as unknown as { __xss?: number }).__xss;
});

describe('sanitizeTemplateHtml', () => {
  it.each(payloads)('removes %s but keeps the formatting around it', async (_label, payload) => {
    const out = sanitizeTemplateHtml(`<b>Hello {{patient_name}}</b><br>${payload}<i>bye</i>`);
    const body = parse(out);

    const elements = Array.from(body.querySelectorAll('*'));
    expect(elements.every((el) => ALLOWED.has(el.tagName.toLowerCase()))).toBe(true);
    expect(elements.every((el) => el.attributes.length === 0)).toBe(true);
    expect(out).not.toMatch(/__xss|javascript:|display:none/);
    expect(body.querySelector('b')?.textContent).toBe('Hello {{patient_name}}');
    expect(body.querySelector('br')).not.toBeNull();
    expect(body.querySelector('i')?.textContent).toBe('bye');

    const live = document.createElement('div');
    live.innerHTML = out;
    await tick();
    expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
  });

  it('keeps every allowed formatting tag', () => {
    const html = '<p><b>a</b><strong>b</strong><i>c</i><em>d</em><u>e</u><s>f</s><span>g</span></p><div>h<br></div><ul><li>i</li></ul><ol><li>j</li></ol>';
    expect(sanitizeTemplateHtml(html)).toBe(html);
  });

  it('leaves plain text and placeholders untouched', () => {
    expect(sanitizeTemplateHtml('Hi {{patient_name}}, see you on {{appointment_date}}')).toBe('Hi {{patient_name}}, see you on {{appointment_date}}');
  });

  it('accepts the self-closing line breaks the server stores', () => {
    expect(sanitizeTemplateHtml('<p>a<br />b</p>')).toBe('<p>a<br>b</p>');
  });

  it('returns an empty string for empty input', () => {
    expect(sanitizeTemplateHtml('')).toBe('');
  });
});

describe('templateHtmlToText', () => {
  it('returns the visible text, trimmed', () => {
    expect(templateHtmlToText('  <p>Hi <b>{{patient_name}}</b></p>  ')).toBe('Hi {{patient_name}}');
  });

  it('does not run handlers or create elements in the page while reading markup', async () => {
    const text = templateHtmlToText('<b>Hi</b><img src=x onerror="window.__xss=1"><details open ontoggle="window.__xss=2">more</details>');
    await tick();

    expect(text).toBe('Himore');
    expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
    expect(document.images).toHaveLength(0);
    expect(document.querySelector('details')).toBeNull();
  });
});
