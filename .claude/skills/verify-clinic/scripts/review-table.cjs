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

/** Value cells whose value does not fit the cell: scroll size more than 1px over client size in either direction (a text cell wraps, so a cut-off value shows as extra height). Cells in a closed detail are not shown, so they are not counted. */
const cutOffCells = (page) => page.evaluate(() => [...document.querySelectorAll("#purchase-line-items :is(input, textarea)[data-review-cell]")]
  .filter((input) => input.value !== "" && input.getBoundingClientRect().width > 0 && !input.closest("details:not([open])") && (input.scrollWidth > input.clientWidth + 1 || input.scrollHeight > input.clientHeight + 1))
  .map((input) => ({ id: input.id, field: input.dataset.reviewCell, value: input.value, scrollWidth: input.scrollWidth, clientWidth: input.clientWidth, scrollHeight: input.scrollHeight, clientHeight: input.clientHeight })));

/** Whether the table (or the page) is wider than the box that holds it. */
const tableWidth = (page) => page.evaluate(() => {
  const root = document.querySelector("#purchase-line-items");
  const table = root?.querySelector("[data-review-row]")?.parentElement;
  const box = (el) => el ? { width: Math.round(el.getBoundingClientRect().width), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth } : null;
  return { section: box(root), table: box(table), page: { scrollWidth: document.documentElement.scrollWidth, innerWidth } };
});

module.exports = { TABLE, FINAL, bill, header, totals, line, cell, mainButton, bar, openDetail, rows, barState, verifyRows, cutOffCells, tableWidth };
