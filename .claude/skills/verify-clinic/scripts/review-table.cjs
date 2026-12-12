// Library, not a CLI: locators and readers for the purchase-bill verification table, shared by the drivers.
//
// The table is one header row, one row per bill line and a computed totals row. Every row is a `role="group"` named
// "Bill header", "Line N · <product>" or "Totals", carries `data-review-row` and a `data-status` of `open`, `verified`,
// `entered` (a typed row the policy lets through), `agree` or `differ` (totals). Cells keep the old DOM ids and accessible
// names (`#distributor-gstin`, "Batch", "Paid Qty"). Row buttons are "Verify header", "Verify line N", "View crop",
// "Line N details" and "Bill header details". The bar's main button is `[data-purchase-next-step]`, whose value is
// `next-row`, `check-totals` or `final`.
const TABLE = "#purchase-line-items";
const FINAL = /^Confirm (reviewed values & (add stock|mark reviewed)|& post bill)$/;

const bill = (page) => page.locator(TABLE);
const header = (page) => page.getByRole("group", { name: "Bill header" });
const totals = (page) => page.getByRole("group", { name: "Totals" });
const line = (page, n) => page.getByRole("group", { name: new RegExp(`^Line ${n} ·`) });
const cell = (row, label) => row.getByLabel(label, { exact: true });
const mainButton = (page) => page.locator("[data-purchase-next-step]").first();
const bar = (page) => page.getByRole("region", { name: "Invoice actions" });

/** Opens a row's detail (`<details>`) through its own button when it is shown and closed. */
async function openDetail(row, name) {
  const toggle = row.getByRole("button", { name, exact: true });
  if (!(await toggle.isVisible().catch(() => false))) return false;
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  return true;
}

/** Row name, status and the Verify button state of the header and every line, in table order. The totals row has no Verify. */
const rows = (page) => page.evaluate(() => [...document.querySelectorAll('#purchase-line-items [data-review-row]:not([data-review-row="totals"])')].map((el) => {
  const verify = el.querySelector('button[aria-label^="Verify "]');
  return { row: el.getAttribute("aria-label"), id: el.dataset.reviewRow, status: el.dataset.status, verify: verify ? (verify.disabled ? "disabled" : "enabled") : "none" };
}));

/** The bar: its step, label, guidance line and height. */
const barState = (page) => page.evaluate(() => {
  const main = document.querySelector("[data-purchase-next-step]");
  const region = document.querySelector('section[aria-label="Invoice actions"]');
  return {
    step: main?.dataset.purchaseNextStep ?? null, label: main?.innerText.trim() ?? null, disabled: main ? main.disabled || main.getAttribute("aria-disabled") === "true" : null,
    guidance: document.querySelector("#purchase-posting-guidance")?.innerText.trim() ?? "", height: region ? Math.round(region.getBoundingClientRect().height) : null,
  };
});

/**
 * Presses every Verify the table allows, one at a time, until none is enabled. Returns how many rows it verified.
 * A press is the reviewer's claim that the row matches the bill, so drivers call this only after checking the values.
 */
async function verifyRows(page, { wait = 20000 } = {}) {
  let pressed = 0;
  const deadline = Date.now() + wait;
  for (;;) {
    const open = (await rows(page)).filter((r) => r.status === "open");
    if (!open.length) return pressed;
    const ready = open.find((r) => r.verify === "enabled");
    if (!ready) {
      if (Date.now() > deadline) return pressed;
      await page.waitForTimeout(250);
      continue;
    }
    const name = ready.id === "header" ? "Verify header" : `Verify ${ready.row.match(/^Line \d+/)[0].toLowerCase()}`;
    await page.getByRole("button", { name, exact: true }).click();
    pressed += 1;
    await page.waitForTimeout(150);
  }
}

/**
 * Value cells whose value does not fit the cell: scroll size more than 1px over client size in either direction (a text cell
 * wraps, so a cut-off value shows as extra height). A date keeps its text in the browser's own shadow tree, which scroll sizes
 * do not see, so its text (the date, or the "dd/mm/yyyy" pattern when blank, in the browser's date order) is laid out in a
 * hidden text field of the same size, font and padding, and measured there with no slack. Chromium pads each of a date's three
 * parts by 1px on either side, so the copy carries 6px more padding: at 1280 a blank due date of 86.3px of text in an 89px
 * field showed "dd/mm/yyy", while an invoice date of 82.4px showed whole. Cells in a closed detail are not shown, so they
 * are not counted.
 */
const cutOffCells = (page) => page.evaluate(() => {
  const pattern = { day: "dd", month: "mm", year: "yyyy" };
  const DATE_PART_PADDING = 6;
  const dateText = (value) => {
    const date = value ? new Date(`${value}T00:00:00Z`) : new Date(Date.UTC(2026, 11, 28));
    return new Intl.DateTimeFormat(undefined, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).formatToParts(date)
      .map((part) => (value || part.type === "literal" ? part.value : pattern[part.type] ?? part.value)).join("");
  };
  const measured = (input) => {
    if (input.type !== "date") return input;
    const copy = document.createElement("input");
    copy.type = "text";
    copy.className = input.className;
    const box = input.getBoundingClientRect();
    copy.style.cssText = `position:absolute;visibility:hidden;left:0;top:0;width:${box.width}px;height:${box.height}px;padding-right:${parseFloat(getComputedStyle(input).paddingRight) + DATE_PART_PADDING}px`;
    input.parentElement.append(copy);
    copy.value = dateText(input.value);
    return copy;
  };
  return [...document.querySelectorAll("#purchase-line-items :is(input, textarea)[data-review-cell]")]
    .filter((input) => input.getBoundingClientRect().width > 0 && !input.closest("details:not([open])"))
    .map((input) => {
      const field = measured(input);
      const size = { shown: field.value, scrollWidth: field.scrollWidth, clientWidth: field.clientWidth, scrollHeight: field.scrollHeight, clientHeight: field.clientHeight };
      if (field !== input) field.remove();
      const slack = input.type === "date" ? 0 : 1;
      const cut = size.shown !== "" && (size.scrollWidth > size.clientWidth + slack || size.scrollHeight > size.clientHeight + 1);
      return cut && { id: input.id, field: input.dataset.reviewCell, value: input.value, ...size };
    })
    .filter(Boolean);
});

/**
 * Visible text in the table and the bar that an ellipsis or a line clamp may cut, or that is wider than its own box: its
 * scroll width over its client width, whether the box hides the overflow or lets it spill onto its neighbours.
 */
const clippedText = (page) => page.evaluate(() => {
  const table = document.querySelector("#purchase-line-items");
  const bar = document.querySelector('section[aria-label="Invoice actions"]');
  const out = [];
  for (const el of [table, bar].filter(Boolean).flatMap((root) => [root, ...root.querySelectorAll("*")])) {
    const box = el.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1 || el.closest("details:not([open]) > :not(summary), .sr-only, [data-field-mirror]") || ["TEXTAREA", "INPUT", "SELECT", "svg"].includes(el.tagName)) continue;
    const text = (el.innerText || "").trim();
    if (!text) continue;
    const style = getComputedStyle(el);
    const over = el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1;
    const ellipsis = style.textOverflow === "ellipsis";
    const clamp = !!style.webkitLineClamp && style.webkitLineClamp !== "none";
    if (ellipsis || clamp || over) out.push({ text: text.slice(0, 60), ellipsis, clamp, over, overflow: style.overflowX, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth });
  }
  return out;
});

/**
 * Visible text that starts left of, or ends right of, a box that holds it: any element between the text and its row (or the
 * bar) that is laid out as a box. Scroll widths only see overflow past the right edge, so text pushed out on the left (an
 * end-aligned flex line wider than its column) is caught only here. Text escaping its box is clipped by it or painted over
 * by the next cell.
 */
const escapedText = (page) => page.evaluate(() => {
  const roots = [document.querySelector("#purchase-line-items"), document.querySelector('section[aria-label="Invoice actions"]')].filter(Boolean);
  const out = [];
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode()) && out.length < 12;) {
      const parent = node.parentElement;
      const own = parent.getBoundingClientRect();
      // A visually hidden label (a 1px box) is for screen readers; it is not laid out as text.
      if (!node.textContent.trim() || own.width <= 1 || own.height <= 1 || parent.closest("details:not([open]) > :not(summary), .sr-only, textarea, [data-field-mirror], option, select") || getComputedStyle(parent).visibility !== "visible") continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0.5);
      if (!rects.length) continue;
      const left = Math.min(...rects.map((r) => r.left));
      const right = Math.max(...rects.map((r) => r.right));
      const stop = parent.closest("[data-review-row]") ?? root;
      for (let box = parent; box && stop.contains(box); box = box.parentElement) {
        const style = getComputedStyle(box);
        if (style.display === "contents" || style.display.startsWith("inline") && box !== parent) continue;
        const b = box.getBoundingClientRect();
        if (b.width <= 0) continue;
        if (left < b.left - 1 || right > b.right + 1) {
          out.push({ text: node.textContent.trim().slice(0, 60), side: left < b.left - 1 ? "left" : "right", by: Math.round(left < b.left - 1 ? b.left - left : right - b.right), box: `${box.tagName.toLowerCase()}${box.id ? `#${box.id}` : ""}${box.dataset.reviewCellBox !== undefined ? "[cell]" : ""}`, row: parent.closest("[data-review-row]")?.dataset.reviewRow ?? "bar" });
          break;
        }
        if (box === stop) break;
      }
    }
  }
  return out;
});

/**
 * Machine keys a person can see or hear on the review screen: snake_case ("missing_taxableAmount") or camelCase
 * ("netPayable") words in visible text, titles and accessible names. Field values are left out, since a batch or an invoice
 * number may be written that way on the bill.
 */
const rawKeys = (page) => page.evaluate(() => {
  const root = document.querySelector("main") ?? document.body;
  const KEY = /\b(?:[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+|[a-z]+(?:[A-Z][a-z0-9]+)+)\b/g;
  const out = [];
  const seen = new Set();
  const note = (text, where) => {
    for (const [word] of String(text).matchAll(KEY)) if (!seen.has(word) && out.length < 12) { seen.add(word); out.push({ word, where, text: String(text).trim().slice(0, 80) }); }
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode());) {
    const parent = node.parentElement;
    if (!node.textContent.trim() || parent.closest("textarea, [data-field-mirror], script, style, option, details:not([open]) > :not(summary)") || !parent.getClientRects().length || getComputedStyle(parent).visibility !== "visible") continue;
    note(node.textContent, "text");
  }
  for (const el of root.querySelectorAll("[title], [aria-label]")) {
    if (!el.getClientRects().length || el.closest("details:not([open]) > :not(summary)")) continue;
    if (el.title) note(el.title, "title");
    if (el.getAttribute("aria-label")) note(el.getAttribute("aria-label"), "name");
  }
  return out;
});

/**
 * Check messages that have less than `minEm` of their own font size to wrap in, so a sentence stacks a word or two per line.
 * A message is a `[data-review-why]` element, or any other red text inside a cell that is not the field, its sizing copy or a
 * fix button, so a message that loses its marker is still measured. Its room is its parent's content width.
 */
const narrowMessages = (page, { minEm = 8 } = {}) => page.evaluate(({ minEm }) => {
  const table = document.querySelector("#purchase-line-items");
  const found = new Set([...table.querySelectorAll("[data-review-why], [data-review-cell-box] .text-destructive-text:not([data-review-cell]):not([data-field-mirror]):not(button)")]);
  return [...found].flatMap((el) => {
    const text = (el.innerText || "").trim();
    if (!text || el.getBoundingClientRect().width <= 1 || el.closest("details:not([open]) > :not(summary)")) return [];
    const parent = getComputedStyle(el.parentElement);
    const room = el.parentElement.clientWidth - parseFloat(parent.paddingLeft) - parseFloat(parent.paddingRight);
    const em = room / parseFloat(getComputedStyle(el).fontSize);
    return em < minEm ? [{ text: text.slice(0, 60), roomPx: Math.round(room), roomEm: +em.toFixed(1), row: el.closest("[data-review-row]")?.dataset.reviewRow }] : [];
  });
}, { minEm });

/**
 * Words that break across lines. Labels (column headings, captions, every aria-hidden label) never break inside a word.
 * With `values` set, nor does any value or text token of up to 16 characters, even at a hyphen: that is the rule at
 * desktop width and default text, where typical batches, invoice numbers, quantities and amounts all fit one line. A longer
 * token may break only after a hyphen or a slash. A value is read from the copy of the field that sizes it.
 */
const brokenWords = (page, { values = false } = {}) => page.evaluate(({ values }) => {
  const root = document.querySelector("#purchase-line-items");
  const out = [];
  const lineCount = (node, start, end) => {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    const tops = [];
    for (const r of range.getClientRects()) if (r.width > 0.5 && !tops.some((top) => Math.abs(top - r.top) < 3)) tops.push(r.top);
    return tops.length;
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode());) {
    const parent = node.parentElement;
    const box = parent.getBoundingClientRect();
    if (!box.width || parent.closest("details:not([open]) > :not(summary), .sr-only, textarea")) continue;
    const mirror = !!parent.closest("[data-field-mirror]");
    const label = !mirror && !!parent.closest('[aria-hidden="true"]');
    if (!label && !values) continue;
    for (const match of node.textContent.matchAll(/[^\s\u200b]+/g)) {
      const word = match[0];
      const parts = label || word.length <= 16 ? [[match.index, word]] : [...word.matchAll(/[^-/]+[-/]?/g)].map((part) => [match.index + part.index, part[0]]);
      for (const [at, part] of parts) {
        if (lineCount(node, at, at + part.length) > 1) out.push({ kind: label ? "label" : mirror ? "value" : "text", word: part, in: word.slice(0, 40), cell: parent.closest("[data-review-cell-box]")?.querySelector("[data-review-cell]")?.id ?? null });
      }
    }
  }
  return out.slice(0, 12);
}, { values });

/** Money fields: printed and typed amounts, rates and adjustments. */
const AMOUNT_FIELDS = ["purchaseRate", "mrp", "oldMrp", "schemeAmount", "lineTotal", "taxableAmount", "gstAmount", "grossAmount", "totalGst", "totalCgst", "totalSgst", "totalIgst", "netPayable",
  "tradeDiscount", "specialDiscount", "cashDiscount", "damageAdjustment", "visibilityAmount", "creditDebitAdjustment", "tcsAmount", "rounding"];

/**
 * Amounts not shown in the table's one format, en-IN with two decimals ("1,120.00", "17,48,12,280.00", "−0.01"): money cells
 * that are not being edited, and every number in the table's text (notes, fix labels, status lines) written like money, with
 * a thousands comma or two or more decimals. A number with one decimal is taken as a quantity ("1.5" free units).
 */
const rawAmounts = (page) => page.evaluate((fields) => {
  const root = document.querySelector("#purchase-line-items");
  const FORMAT = /^[−-]?(?:\d{1,3}|\d{1,2}(?:,\d{2})*,\d{3})\.\d{2}$/;
  const out = [];
  for (const cell of root.querySelectorAll("[data-review-cell]")) {
    if (!fields.includes(cell.dataset.reviewCell) || cell === document.activeElement || !cell.getBoundingClientRect().width || cell.closest("details:not([open])")) continue;
    if (cell.value.trim() !== "" && Number.isFinite(Number(cell.value.replace(/,/g, "").replace("−", "-"))) && !FORMAT.test(cell.value.trim())) out.push({ cell: cell.id, value: cell.value });
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode());) {
    const parent = node.parentElement;
    if (!parent.getBoundingClientRect().width || parent.closest("details:not([open]) > :not(summary), .sr-only, [data-field-mirror], textarea")) continue;
    for (const [word] of node.textContent.matchAll(/[−-]?\d[\d,]*\.\d+/g)) if ((word.includes(",") || /\.\d{2,}$/.test(word)) && !FORMAT.test(word)) out.push({ text: node.textContent.trim().slice(0, 60), value: word });
  }
  return out.slice(0, 12);
}, AMOUNT_FIELDS);

/**
 * Page text that shows below the pinned bar: text placed before the bar in the page that sits between the bar's bottom edge
 * and the bottom of the window, across the bar's width. The bar pinned flush to the window bottom leaves no such band.
 */
const underBar = (page) => page.evaluate(() => {
  const bar = document.querySelector('section[aria-label="Invoice actions"]');
  if (!bar) return [];
  const b = bar.getBoundingClientRect();
  const out = [];
  if (b.bottom >= innerHeight - 0.5) return out;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode()) && out.length < 6;) {
    const parent = node.parentElement;
    if (!node.textContent.trim() || !(bar.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING) || getComputedStyle(parent).visibility !== "visible" || parent.closest("details:not([open]) > :not(summary), .sr-only, textarea")) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const hit = [...range.getClientRects()].find((r) => r.width > 0 && r.bottom > b.bottom + 0.5 && r.top < innerHeight && r.right > b.left && r.left < b.right);
    if (hit) out.push({ text: node.textContent.trim().slice(0, 48), textTop: Math.round(hit.top), barBottom: Math.round(b.bottom), windowHeight: innerHeight });
  }
  return out;
});

/** Whether the table (or the page) is wider than the box that holds it. */
const tableWidth = (page) => page.evaluate(() => {
  const root = document.querySelector("#purchase-line-items");
  const table = root?.querySelector("[data-review-row]")?.parentElement;
  const box = (el) => el ? { width: Math.round(el.getBoundingClientRect().width), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth } : null;
  return { section: box(root), table: box(table), page: { scrollWidth: document.documentElement.scrollWidth, innerWidth } };
});

/** An amount as the table shows it outside editing: en-IN with two decimals, a leading "−" when negative. */
const amount = (value) => (Number(value) < -0.004 ? "−" : "") + Math.abs(Number(value)).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** The number a shown amount stands for ("12,345.50" → 12345.5, "−0.01" → -0.01). */
const amountOf = (text) => Number(String(text).replace(/,/g, "").replace("−", "-"));
/** A cell's stored value: a money cell shows its amount format until focused, and shows the stored value while edited. */
async function storedValue(cell) {
  await cell.focus();
  return cell.inputValue();
}

module.exports = { TABLE, FINAL, AMOUNT_FIELDS, amount, amountOf, storedValue, bill, header, totals, line, cell, mainButton, bar, openDetail, rows, barState, verifyRows, cutOffCells, clippedText, escapedText, rawKeys, narrowMessages, brokenWords, rawAmounts, underBar, tableWidth };
