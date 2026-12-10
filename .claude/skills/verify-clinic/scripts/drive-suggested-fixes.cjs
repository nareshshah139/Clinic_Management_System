#!/usr/bin/env node
// Proves suggested fixes in the purchase-bill verification table. A fix is a "→ value" button inside the cell it changes, or,
// when it changes several lines, one radiogroup above the table. Nothing is picked and nothing applies on load; a click
// applies one fix, and no fix saves, reviews or posts the invoice. Rows turn green only through Verify.
// The bills are saved intake drafts (see review-bill.cjs), so no OCR runs.
// Usage: node drive-suggested-fixes.cjs [--instance NAME]
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { arg, loadState, evidenceDir, sql, openPage, recorder, checker } = require("./lib.cjs");
const { ensureDrugs, seedBill } = require("./review-bill.cjs");
const T = require("./review-table.cjs");

const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };
const tag = Date.now().toString(36).toUpperCase();
const countClicks = () => document.addEventListener("click", (e) => { if (e.isTrusted) sessionStorage.setItem("__clicks", String(Number(sessionStorage.getItem("__clicks") || 0) + 1)); }, true);
const POSTING = /purchase-invoices\/(drafts|[^/]+\/review|[^/]+\/commit-stock)$/;
// Reads that use POST: the agreed-terms lookup and the product check. Everything else a fix sends is a write.
const READ = /\/pharmacy\/(trade-terms\/lookup|purchase-invoices\/master-matches)$/;

async function shot(page, dir, name, target) {
  await (target ?? page).screenshot({ path: path.join(dir, `${name}.png`) });
  return `${name}.png`;
}

async function openReview(page, bill) {
  await page.goto(bill.url, { waitUntil: "domcontentloaded", timeout: 180000 });
  await T.header(page).waitFor({ timeout: 180000 });
  // The product check answers after the rows render; wait until no line still reads "Checking inventory…".
  await page.waitForFunction(() => !document.body.innerText.includes("Checking inventory…"), null, { timeout: 90000 });
}

const values = (page, ids) => page.evaluate((list) => Object.fromEntries(list.map((id) => [id, document.getElementById(id)?.value ?? null])), ids);
const fixButtons = (row) => row.getByRole("button", { name: /^→ / });

// Inline fixes whose label leaves the table's box ("right") or that another control covers at their centre ("covered").
// For "covered" each fix is first scrolled to the middle of the window, where a reviewer would click it, so the pinned
// bar or the window's edge does not count as a cover.
const fixLayout = (page, kind) => page.evaluate((mode) => {
  const tableBox = () => document.querySelector("#purchase-line-items [data-review-row]").parentElement.getBoundingClientRect();
  return [...document.querySelectorAll("#purchase-line-items [data-review-row] button")]
    .filter((b) => b.innerText.trim().startsWith("→") && b.getBoundingClientRect().width > 0)
    .flatMap((b) => {
      if (mode === "covered") b.scrollIntoView({ block: "center" });
      const r = b.getBoundingClientRect();
      const table = tableBox();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      const bad = mode === "right" ? r.right > table.right + 1 : !(hit === b || b.contains(hit));
      return bad ? [{ row: b.closest("[data-review-row]").getAttribute("aria-label"), label: b.innerText.trim().slice(0, 60), right: Math.round(r.right), tableRight: Math.round(table.right), coveredBy: mode === "covered" ? (hit?.innerText ?? hit?.tagName ?? "").trim().slice(0, 60) : undefined }] : [];
    });
}, kind);

async function phone(browser, state, dir, bills, c) {
  const { context, page } = await openPage(browser, state, "pharmacist", { viewport: PHONE, isMobile: true, hasTouch: true });
  await openReview(page, bills.review);
  const fit = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth }));
  c.ok("[phone] no horizontal page scroll at 390px", fit.scrollWidth <= fit.innerWidth, fit);
  const table = await T.tableWidth(page);
  c.ok("[phone] the table fits inside its box", table.table && table.table.scrollWidth <= table.table.clientWidth + 1, table);
  // A fix names the value it proposes, so its whole label must be readable: inside the table, never clipped or over a neighbour.
  const spilled = await fixLayout(page, "right");
  c.ok("[phone] every inline fix sits inside the table, so its whole label can be read", spilled.length === 0, spilled);
  const first = fixButtons(T.header(page)).first();
  await first.scrollIntoViewIfNeeded();
  const box = await first.boundingBox();
  c.ok("[phone] an inline fix is tall enough to tap", box && box.height >= 28, box);
  await shot(page, dir, "phone-inline-fixes");
  await context.close();
  const wide = await openPage(browser, state, "pharmacist", { viewport: PHONE, isMobile: true, hasTouch: true });
  await openReview(wide.page, bills.wide);
  const group = wide.page.getByRole("radiogroup").first();
  await group.scrollIntoViewIfNeeded();
  const gbox = await group.boundingBox();
  c.ok("[phone] the bill-wide choice fits the 390px screen", gbox && gbox.x >= 0 && gbox.x + gbox.width <= PHONE.width, gbox);
  await shot(wide.page, dir, "phone-bill-wide-fix");
  await wide.context.close();
}

async function billWide(browser, state, dir, bill, c) {
  const { context, page } = await openPage(browser, state, "pharmacist", { viewport: DESKTOP });
  const log = recorder(page, state);
  await openReview(page, bill);
  const group = page.getByRole("radiogroup", { name: /^Lines 1–3 · GST rate$/ });
  c.ok("[bill-wide] one radiogroup names the lines and the field it changes", await group.isVisible(), await page.getByRole("radiogroup").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label"))));
  const radios = group.getByRole("radio");
  const states = await radios.evaluateAll((els) => els.map((el) => ({ label: el.closest("label").innerText.trim(), checked: el.checked })));
  c.ok("[bill-wide] both choices are offered and neither is picked", states.length === 2 && states.every((s) => !s.checked) && /CGST 9% \+ SGST 9%/.test(states[0].label) && /IGST 18%/.test(states[1].label), states);
  const gst = (n) => T.cell(T.line(page, n), "GST %");
  const read = async () => [await gst(1).inputValue(), await gst(2).inputValue(), await gst(3).inputValue()];
  c.ok("[bill-wide] nothing applied on load: every line still reads 0%", (await read()).every((v) => v === "0+0"), await read());
  const loaded = await T.rows(page);
  c.ok("[bill-wide] every row starts red", loaded.every((r) => r.status === "open"), loaded);
  await shot(page, dir, "6-bill-wide-before", group);
  const writesBefore = log.writes.length;
  await radios.nth(0).check();
  c.ok("[bill-wide] picking CGST + SGST sets 9+9 on every line", (await read()).every((v) => v === "9+9"), await read());
  const picked = await T.rows(page);
  c.ok("[bill-wide] a pick verifies nothing: every row stays red", picked.every((r) => r.status === "open"), picked);
  await shot(page, dir, "6-bill-wide-picked", group);
  await radios.nth(1).check();
  c.ok("[bill-wide] picking IGST replaces it with IGST 18 on every line", (await read()).every((v) => v === "IGST 18"), await read());
  await group.getByRole("button", { name: "undo" }).click();
  c.ok("[bill-wide] undo restores 0% on every line and leaves both choices unpicked", (await read()).every((v) => v === "0+0") && (await radios.evaluateAll((els) => els.every((el) => !el.checked))), await read());
  const writes = log.writes.slice(writesBefore).filter((w) => !READ.test(w.path));
  c.ok("[bill-wide] picking and undoing wrote nothing to the server", writes.length === 0, writes.map((w) => `${w.method} ${w.path}`));
  c.ok("[bill-wide] no page or console errors", !log.pageErrors.length && !log.consoleErrors.length, { pageErrors: log.pageErrors, consoleErrors: log.consoleErrors });
  await context.close();
}

async function newSupplier(browser, state, dir, bill, c) {
  const { context, page } = await openPage(browser, state, "pharmacist", { viewport: DESKTOP });
  const log = recorder(page, state);
  await openReview(page, bill);
  const head = T.header(page);
  const save = head.getByRole("button", { name: "Save as new supplier" });
  await save.waitFor({ timeout: 30000 }).catch(() => {}); // the offer needs the saved-supplier list, which loads after the table
  c.ok("[new supplier] an unsaved supplier with a valid GSTIN gets one unclicked save button in its cell", await save.isVisible());
  c.ok("[new supplier] Verify header stays blocked until the supplier is saved", await page.getByRole("button", { name: "Verify header" }).isDisabled());
  const before = sql(state, `SELECT count(*)::int AS n FROM suppliers WHERE "gstNumber" = '${bill.gstin}'`)[0].n;
  const writesBefore = log.writes.length;
  await save.click();
  await page.getByText(`Supplier ${bill.supplierName} saved. Stock has not changed.`).waitFor({ timeout: 60000 });
  const writes = log.writes.slice(writesBefore).filter((w) => !READ.test(w.path)).map((w) => `${w.method} ${w.path}`);
  c.ok("[new supplier] the click saved the supplier and nothing else", writes.length === 1 && /POST .*\/pharmacy\/purchase-invoices\/suppliers$/.test(writes[0]), writes);
  const [saved] = sql(state, `SELECT name, "gstNumber", "isActive" FROM suppliers WHERE "gstNumber" = '${bill.gstin}'`);
  c.ok("[new supplier] the database holds the new supplier once", before === 0 && saved?.name === bill.supplierName && saved.isActive, { before, saved });
  await head.getByText("✓ saved supplier").waitFor({ timeout: 30000 });
  c.ok("[new supplier] the header cell shows the supplier as saved and the button is gone", (await save.count()) === 0);
  await shot(page, dir, "5-new-supplier-saved");
  c.ok("[new supplier] no page or console errors", !log.pageErrors.length && !log.consoleErrors.length, { pageErrors: log.pageErrors, consoleErrors: log.consoleErrors });
  await context.close();
}

async function desktop(browser, state, dir, bill, c) {
  const { context, page } = await openPage(browser, state, "pharmacist", { viewport: DESKTOP });
  await page.addInitScript(countClicks);
  const log = recorder(page, state);
  await openReview(page, bill);
  const clicks = () => page.evaluate(() => Number(sessionStorage.getItem("__clicks") || 0));
  const id = (n, field) => `seed-${tag}-${n}-${field}`;
  const head = T.header(page);
  const line = (n) => T.line(page, n);
  const ids = ["distributor-name", "goods-date", "rounding", id(1, "product"), id(1, "batch"), id(2, "product"), id(2, "mrp"), id(3, "product"), id(4, "product")];
  const loaded = await values(page, ids);

  // 1. Every kind of fix is offered, in the cell it changes, and none is applied.
  const offered = {
    supplier: await fixButtons(head).filter({ hasText: "Sri Sai Pharma Distributors" }).count(),
    date: await head.getByRole("button", { name: /^→ Invoice date / }).count(),
    product1: await fixButtons(line(1)).filter({ hasText: "→ Dolo 650 Tablet" }).count(),
    batch: await line(1).getByRole("button", { name: `→ B1${tag}0` }).count(),
    product2: await fixButtons(line(2)).filter({ hasText: "→ Augmentin 625 Duo Tablet" }).count(),
    learned: await fixButtons(line(3)).filter({ hasText: "→ BRUFEN 400MG TAB" }).count(),
    product4: await fixButtons(line(4)).filter({ hasText: "→ Pan 40 Tablet" }).count(),
    rounding: await T.totals(page).getByRole("button", { name: "→ Rounding 0.40" }).count(),
  };
  c.ok("every kind of fix is offered in its own cell: supplier, date, product, second read, learned, rounding", Object.values(offered).every((n) => n >= 1), offered);
  await T.openDetail(line(2), "Line 2 details");
  c.ok("the second-read MRP is offered in the MRP cell of line 2's detail", (await line(2).getByRole("button", { name: "→ 160" }).count()) === 1);
  c.ok("learned product shows the read value struck through, a learned note and undo", (await line(3).locator("s").filter({ hasText: "BRUFEN 400MG TAB" }).count()) > 0 && (await line(3).getByText("learned", { exact: true }).count()) > 0 && (await line(3).getByRole("button", { name: "undo", exact: true }).count()) > 0);
  c.ok("no choice is picked on load: every field still holds the value the draft carried", loaded["distributor-name"] === "Sri Sai Pharma" && loaded[id(1, "batch")] === bill.batches[0] && T.amountOf(loaded[id(2, "mrp")]) === 150 && T.amountOf(loaded.rounding) === 0 && loaded[id(1, "product")] === "DOLO-650 TAB 15S" && loaded[id(4, "product")] === "PAN-40 TAB 15S", loaded);
  const redRows = await T.rows(page);
  c.ok("every row starts red", redRows.every((r) => r.status === "open"), redRows);
  const covered = await fixLayout(page, "covered");
  c.ok("every inline fix can be clicked where it is drawn: no other control covers it", covered.length === 0, covered);
  const onLoad = log.writes.filter((w) => !READ.test(w.path));
  c.ok("opening the review wrote nothing: no supplier, product, draft, review or commit call", onLoad.length === 0, onLoad.map((w) => `${w.method} ${w.path}`));
  await shot(page, dir, "1-fixes-offered");
  const opened = await clicks();

  // 2. One click per fix applies it in its cell. The server-backed ones (saved product, saved supplier) call the server once.
  const writesBefore = log.writes.length;
  const appliedAt = Date.now();
  // Click a fix at its left end: a long label can run under the next cell, and only its start is then the part a person can reach.
  const click = (locator, what) => locator.scrollIntoViewIfNeeded().then(() => locator.click({ timeout: 15000, position: { x: 8, y: 8 } })).catch((e) => { throw Error(`click ${what}: ${e.message.split("\n")[0]}`); });
  await click(fixButtons(head).filter({ hasText: "Sri Sai Pharma Distributors" }).first(), "the supplier fix");
  await click(head.getByRole("button", { name: /^→ Invoice date / }), "the goods received date fix");
  await click(T.totals(page).getByRole("button", { name: "→ Rounding 0.40" }), "the round-off fix");
  await click(line(1).getByRole("button", { name: `→ B1${tag}0` }), "the second-read batch");
  await T.openDetail(line(2), "Line 2 details");
  await click(line(2).getByRole("button", { name: "→ 160" }), "the second-read MRP");
  // The server confirms each saved product before the cell shows it, and the table redraws when it does: one at a time.
  for (const [n, name] of [[1, "Dolo 650 Tablet"], [2, "Augmentin 625 Duo Tablet"], [4, "Pan 40 Tablet"]]) {
    await click(fixButtons(line(n)).filter({ hasText: `→ ${name}` }).first(), `the saved product for line ${n}`);
    await page.waitForFunction(({ field, want }) => document.getElementById(field)?.value === want, { field: id(n, "product"), want: name }, { timeout: 60000 });
  }
  const noticeMs = Date.now() - appliedAt;
  const applied = log.writes.slice(writesBefore).filter((w) => !READ.test(w.path));
  c.ok("the fixes never saved, reviewed or posted the invoice", !applied.some((w) => POSTING.test(w.path)), applied.map((w) => `${w.method} ${w.path}`));
  c.ok("the three product fixes made one master-confirmations call each", applied.filter((w) => /master-confirmations$/.test(w.path)).length === 3, applied.map((w) => `${w.method} ${w.path}`));
  const now = await values(page, ids);
  c.ok("second-read batch is now in line 1", now[id(1, "batch")] === `B1${tag}0`, now[id(1, "batch")]);
  c.ok("second-read MRP is now in line 2", T.amountOf(now[id(2, "mrp")]) === 160, now[id(2, "mrp")]);
  c.ok("saved supplier spelling is in the Distributor cell", now["distributor-name"] === "Sri Sai Pharma Distributors", now["distributor-name"]);
  c.ok("round-off is in the Rounding cell", T.amountOf(now.rounding) === 0.4, now.rounding);
  c.ok("goods received date now equals the invoice date", now["goods-date"] === (await page.locator("#invoice-date").inputValue()));
  c.ok("matched products carry the saved names", now[id(1, "product")] === "Dolo 650 Tablet" && now[id(4, "product")] === "Pan 40 Tablet", { one: now[id(1, "product")], four: now[id(4, "product")] });
  const afterFixes = await T.rows(page);
  c.ok("applying fixes verified nothing: every row is still red", afterFixes.every((r) => r.status === "open"), afterFixes);
  c.ok("an edited cell shows the value the draft read struck through", (await head.locator("s").filter({ hasText: "Sri Sai Pharma" }).count()) > 0);
  await shot(page, dir, "2-fixes-applied");

  // 3. The reviewer verifies each row, then adds stock.
  await T.verifyRows(page, { wait: 45000 });
  const rowsAfter = await T.rows(page);
  c.ok("every row can be verified once its fixes are in", rowsAfter.every((r) => r.status === "verified"), rowsAfter);
  const add = page.getByRole("button", { name: T.FINAL });
  await add.waitFor({ timeout: 45000 }).catch(() => {});
  // The product check reruns after the fixes, and the button holds aria-disabled for 700 ms after it changes.
  await page.waitForFunction(() => { const b = document.querySelector('[data-purchase-next-step="final"]'); return b && !b.disabled && b.getAttribute("aria-disabled") !== "true"; }, null, { timeout: 45000 }).catch(() => {});
  const readyMs = Date.now() - appliedAt;
  if (!(await add.isEnabled().catch(() => false))) {
    await shot(page, dir, "blocked");
    c.ok("the bar offers the final action once every row is verified", false, await T.barState(page));
    await context.close();
    return { clicks: await clicks(), opened, blocked: await T.barState(page), writes: log.writes };
  }
  c.ok("the bar offers the final action once every row is verified", true, { noticeMs, readyMs });
  await add.scrollIntoViewIfNeeded();
  await shot(page, dir, "3-verified");
  const postingFrom = log.writes.length;
  await add.click();
  const status = page.locator('[aria-label="Stock status"]');
  await status.filter({ hasText: "Stock added" }).waitFor({ timeout: 60000 }).catch(() => {});
  c.ok('UI says "Stock added"', /Stock added/.test(await status.innerText().catch(() => "")), await status.innerText().catch(() => "no status"));
  await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
  await shot(page, dir, "4-stock-added");
  const total = await clicks();

  const posting = log.writes.slice(postingFrom).filter((w) => POSTING.test(w.path));
  const kinds = posting.map((w) => `${w.method} ${w.path.replace(/purchase-invoices\/(?!drafts)[^/]+/, "purchase-invoices/:id")}`);
  c.ok("exactly one save, one review, one commit", JSON.stringify(kinds) === JSON.stringify(["POST /api/pharmacy/purchase-invoices/drafts", "PATCH /api/pharmacy/purchase-invoices/:id/review", "POST /api/pharmacy/purchase-invoices/:id/commit-stock"]), kinds);
  const [invoice] = sql(state, `SELECT id, status, "distributorName", "netPayable"::float AS net, rounding::float AS rounding, "stockCommittedAt" IS NOT NULL AS committed, "invoiceDate"::date::text AS invoice_date, "goodsReceivedDate"::date::text AS received FROM pharmacy_purchase_invoices WHERE "invoiceNumber" = '${bill.invoiceNumber}'`);
  c.ok("DB invoice is STOCK_COMMITTED", invoice?.status === "STOCK_COMMITTED" && invoice.committed, invoice);
  c.ok("DB invoice carries the saved supplier name, the round-off and the corrected received date", invoice?.distributorName === "Sri Sai Pharma Distributors" && invoice.rounding === 0.4 && invoice.net === 4480.4 && invoice.received === invoice.invoice_date, invoice);
  const items = sql(state, `SELECT "batchNumber", mrp::float AS mrp, "productName" FROM pharmacy_purchase_invoice_items WHERE "purchaseInvoiceId" = '${invoice?.id}' ORDER BY "lineNumber"`);
  c.ok("DB items hold the second-read batch and MRP and the matched product names", items.length === 4 && items[0].batchNumber === `B1${tag}0` && items[1].mrp === 160 && items[2].productName === "Brufen 400 Tablet" && items[3].productName === "Pan 40 Tablet", items);
  const ledger = sql(state, `SELECT type, quantity::int AS quantity, "batchNumber" FROM stock_transactions WHERE reference LIKE 'PINV-${bill.invoiceNumber}-%' ORDER BY "batchNumber"`);
  c.ok("one PURCHASE ledger row of 10 per line, under the picked batch", ledger.length === 4 && ledger.every((row) => row.type === "PURCHASE" && row.quantity === 10) && ledger.some((row) => row.batchNumber === `B1${tag}0`), ledger);
  c.ok("no page or console errors", !log.pageErrors.length && !log.consoleErrors.length, { pageErrors: log.pageErrors, consoleErrors: log.consoleErrors });
  c.ok("no failed API calls", !log.failures.length, log.failures);
  await context.close();
  return { clicksFromReviewOpen: total, clicksBeforeFixes: opened, fixClicks: 8, applyToLastFixMs: noticeMs, firstFixToFinalReadyMs: readyMs, writes: log.writes, invoice, items, ledger };
}

(async () => {
  const state = loadState(arg("instance", "default"));
  const dir = evidenceDir("suggested-fixes");
  const c = checker();
  const browser = await chromium.launch();
  let result = {};
  try {
    await ensureDrugs(browser, state);
    const seeder = await openPage(browser, state, "pharmacist", { viewport: DESKTOP });
    await seeder.page.goto(`${state.base}/dashboard/inventory?area=purchases&view=intake`, { waitUntil: "domcontentloaded", timeout: 180000 });
    const review = await seedBill(seeder.page, state, tag);
    const wide = await seedBill(seeder.page, state, `${tag}W`, { combinedGst: true });
    const unsaved = await seedBill(seeder.page, state, tag, { newSupplier: true });
    await seeder.context.close();
    await phone(browser, state, dir, { review, wide }, c).catch((e) => c.ok("[phone] run completed", false, e.message.split("\n")[0]));
    await billWide(browser, state, dir, wide, c).catch((e) => c.ok("[bill-wide] run completed", false, e.message.split("\n")[0]));
    await newSupplier(browser, state, dir, unsaved, c).catch((e) => c.ok("[new supplier] run completed", false, e.message.split("\n")[0]));
    result = await desktop(browser, state, dir, review, c).catch(async (e) => (c.ok("desktop run completed", false, e.message.split("\n")[0]), { error: e.message }));
  } finally {
    await browser.close();
  }
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ instance: state.name, base: state.base, schema: state.schema, gitHead: state.gitHead, checks: c.checks, result }, null, 2));
  fs.writeFileSync(path.join(dir, "summary.md"), [
    `# Suggested fixes — ${c.failed.length ? `FAIL (${c.failed.length}/${c.checks.length})` : `PASS (${c.checks.length} checks)`}`,
    "", `Stack ${state.base} · schema ${state.schema} · git ${state.gitHead ?? "unknown"}`, "",
    `Clicks from review open to "Stock added": ${result.clicksFromReviewOpen ?? "n/a"} (${result.fixClicks ?? "?"} fix clicks, 1 detail toggle, 5 Verify, 1 final action)`,
    `First fix click to the last fix applied: ${result.applyToLastFixMs ?? "n/a"} ms · to the final action ready: ${result.firstFixToFinalReadyMs ?? "n/a"} ms`, "",
    ...c.checks.map((k) => `- ${k.ok ? "PASS" : "**FAIL**"} ${k.label}${k.ok ? "" : ` — \`${JSON.stringify(k.detail)}\``}`), "",
    "Screenshots: " + fs.readdirSync(dir).filter((f) => f.endsWith(".png")).join(", "),
  ].join("\n"));
  console.log(`${c.failed.length ? "FAIL" : "PASS"} ${c.checks.length - c.failed.length}/${c.checks.length} checks · clicks ${result.clicksFromReviewOpen ?? "n/a"} · evidence ${dir}`);
  process.exit(c.failed.length ? 1 : 0);
})();
