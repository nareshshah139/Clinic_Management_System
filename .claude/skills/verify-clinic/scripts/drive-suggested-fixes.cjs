#!/usr/bin/env node
// Proves the review table ("Check before adding stock") on the purchase-bill review: one row of every kind, a click on each
// row that is not suggested, "Accept N suggested", then Confirm. The bill is a saved intake draft (see review-bill.cjs), so no
// OCR runs. Usage: node drive-suggested-fixes.cjs [--instance NAME]
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { arg, loadState, evidenceDir, sql, openPage, recorder, checker } = require("./lib.cjs");
const { ensureDrugs, seedBill } = require("./review-bill.cjs");

const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };
const tag = Date.now().toString(36).toUpperCase();
const countClicks = () => document.addEventListener("click", (e) => { if (e.isTrusted) sessionStorage.setItem("__clicks", String(Number(sessionStorage.getItem("__clicks") || 0) + 1)); }, true);

async function shot(page, dir, name) {
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
  return `${name}.png`;
}

// The table is taller than the desktop viewport and the review's sticky bars would cover part of it, so it is photographed in a tall window.
async function panelShot(page, panel, dir, name, size = DESKTOP, tall = 1800) {
  await page.setViewportSize({ width: size.width, height: tall });
  await panel.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await panel.screenshot({ path: path.join(dir, `${name}.png`) });
  await page.setViewportSize(size);
  await page.waitForTimeout(300);
}

async function openReview(page, bill) {
  await page.goto(bill.url, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.locator("#invoice-number").waitFor({ timeout: 180000 });
  const panel = page.getByRole("region", { name: "Check before adding stock" });
  await panel.getByText("Line 4 · Product").waitFor({ timeout: 90000 });
  return panel;
}

async function phone(browser, state, dir, bill, c) {
  const { context, page } = await openPage(browser, state, "pharmacist", { viewport: PHONE, isMobile: true, hasTouch: true });
  const panel = await openReview(page, bill);
  await panel.scrollIntoViewIfNeeded();
  const fit = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth }));
  c.ok("[phone] no horizontal page scroll at 390px", fit.scrollWidth <= fit.innerWidth, fit);
  const box = await panel.boundingBox();
  c.ok("[phone] the table fits inside the 390px screen", box && box.x >= 0 && box.x + box.width <= PHONE.width, box);
  const accept = panel.getByRole("button", { name: /^Accept \d+ suggested$/ });
  await accept.scrollIntoViewIfNeeded();
  const acceptBox = await accept.boundingBox();
  c.ok("[phone] Accept N suggested is fully on screen and tall enough to tap", acceptBox && acceptBox.x >= 0 && acceptBox.x + acceptBox.width <= PHONE.width && acceptBox.height >= 36, acceptBox);
  const small = await panel.locator("li[data-row-key] button").evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().height < 40).map((el) => el.textContent.trim()));
  c.ok("[phone] every row button is at least 40px tall", small.length === 0, small);
  await panelShot(page, panel, dir, "phone-review-table", PHONE, 2600);
  await context.close();
}

async function newSupplier(browser, state, dir, bill, c) {
  const { context, page } = await openPage(browser, state, "pharmacist", { viewport: DESKTOP });
  const log = recorder(page, state);
  await page.goto(bill.url, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.locator("#invoice-number").waitFor({ timeout: 180000 });
  const panel = page.getByRole("region", { name: "Check before adding stock" });
  const row = panel.locator('[data-row-key="header:new-supplier"]');
  await row.getByText("Bill · Supplier").waitFor({ timeout: 90000 });
  const text = `Save Fresh Pharma ${tag} · ${bill.gstin} as a new supplier`;
  c.ok("[new supplier] an unsaved supplier with a valid GSTIN gets one row with one Save supplier action", (await row.getByText(text).isVisible()) && (await row.getByRole("button", { name: /^Save supplier/ }).isEnabled()));
  c.ok("[new supplier] the row does not count as left to fix", await panel.getByText(/^0 left to fix$/).waitFor({ timeout: 30000 }).then(() => true, () => false), (await panel.innerText()).slice(0, 160));
  const before = sql(state, `SELECT count(*)::int AS n FROM suppliers WHERE "gstNumber" = '${bill.gstin}'`)[0].n;
  const writesBefore = log.writes.length;
  await row.getByRole("button", { name: /^Save supplier/ }).click();
  await panel.locator('[data-row-key="header:new-supplier"]').waitFor({ state: "detached", timeout: 60000 });
  const writes = log.writes.slice(writesBefore).filter((w) => !/\/pharmacy\/(trade-terms\/lookup|purchase-invoices\/master-matches)$/.test(w.path)).map((w) => `${w.method} ${w.path}`);
  c.ok("[new supplier] Save supplier saved the supplier and nothing else", writes.length === 1 && /POST .*\/pharmacy\/purchase-invoices\/suppliers$/.test(writes[0]), writes);
  const [saved] = sql(state, `SELECT name, "gstNumber", "isActive" FROM suppliers WHERE "gstNumber" = '${bill.gstin}'`);
  c.ok("[new supplier] the database holds the new supplier once", before === 0 && saved?.name === `Fresh Pharma ${tag}` && saved.isActive, { before, saved });
  await page.getByText("Matching saved supplier found").first().waitFor({ timeout: 30000 });
  c.ok("[new supplier] the review shows the supplier as saved and its row is gone", (await panel.locator('[data-row-key="header:new-supplier"]').count()) === 0);
  await shot(page, dir, "5-new-supplier-saved");
  c.ok("[new supplier] no page or console errors", !log.pageErrors.length && !log.consoleErrors.length, { pageErrors: log.pageErrors, consoleErrors: log.consoleErrors });
  await context.close();
}

async function desktop(browser, state, dir, bill, c) {
  const { context, page } = await openPage(browser, state, "pharmacist", { viewport: DESKTOP });
  await page.addInitScript(countClicks);
  const log = recorder(page, state);
  const panel = await openReview(page, bill);
  const row = (key) => panel.locator(`[data-row-key="${key}"]`);
  const clicks = () => page.evaluate(() => Number(sessionStorage.getItem("__clicks") || 0));
  const keys = await panel.locator("li[data-row-key]").evaluateAll((els) => els.map((el) => el.getAttribute("data-row-key")));
  const titles = await panel.locator("li[data-row-key] > div:first-child").allInnerTexts();
  const expected = ["Bill · Supplier", "Bill · Rounding", "Bill · Goods received date", "Line 1 · Product", "Line 1 · Batch", "Line 2 · Product", "Line 2 · MRP", "Line 3 · Product", "Line 4 · Product"];
  c.ok("the table shows a row of every kind: supplier, rounding, date, product, second read, learned", expected.every((text) => titles.some((title) => title.includes(text))), titles);
  c.ok("every row appears once", new Set(keys).size === keys.length, keys);
  c.ok("the header counts what is left to fix and offers Accept 6 suggested", /left to fix/.test(await panel.innerText()) && (await panel.getByRole("button", { name: "Accept 6 suggested" }).isVisible()));
  const suggested = (locator) => locator.getAttribute("data-suggested");
  c.ok("learned product starts suggested", (await suggested(row(`seed-${tag}-3:productName:learned`).getByRole("button", { name: "Learned: Brufen 400 Tablet" }))) === "true");
  const supplierChip = row("header:supplier").getByRole("button", { name: /^Use saved supplier/ });
  c.ok("saved supplier with the same GSTIN is offered as Sri Sai Pharma Distributors", (await row("header:supplier").innerText()).includes("Sri Sai Pharma Distributors") && (await supplierChip.isVisible()));
  c.ok("round-off row offers Rounding 0.40", (await row("header:rounding").innerText()).includes("Rounding 0.40"));
  c.ok("three spelling-only product rows offer the saved product", (await panel.getByRole("button", { name: /^Use saved product/ }).count()) === 3);
  const batch = row(`seed-${tag}-1:batchNumber`).getByRole("button", { name: new RegExp(`^Read again as B1${tag}0$`) });
  const mrp = row(`seed-${tag}-2:mrp`).getByRole("button", { name: "Read again as 160" });
  const date = row("header:goodsReceivedDate").getByRole("button", { name: /^Accept/ });
  c.ok("second reads and the date are offered but not suggested", !(await suggested(batch)) && !(await suggested(mrp)) && !(await suggested(date)));
  await panelShot(page, panel, dir, "1-review-table-before");
  const opened = await clicks();

  const writesBefore = log.writes.length;
  const clickedAt = Date.now();
  await batch.click();
  await mrp.click();
  await date.click();
  c.ok("the three clicks leave six rows for Accept 6 suggested", await panel.getByRole("button", { name: "Accept 6 suggested" }).waitFor({ timeout: 15000 }).then(() => true, () => false));
  await panelShot(page, panel, dir, "2-review-table-after-three-clicks");

  await panel.getByRole("button", { name: "Accept 6 suggested" }).click();
  await panel.getByText("Done (9)").waitFor({ timeout: 60000 });
  const noticeMs = Date.now() - clickedAt;
  const applied = log.writes.slice(writesBefore);
  c.ok("Choosing and accepting never saved, reviewed or posted the invoice", !applied.some((w) => /purchase-invoices\/(drafts|[^/]+\/review|[^/]+\/commit-stock)$/.test(w.path)), applied.map((w) => `${w.method} ${w.path}`));
  c.ok("Accept confirmed the three products with the server, one call each", applied.filter((w) => /master-confirmations$/.test(w.path)).length === 3, applied.map((w) => `${w.method} ${w.path}`));
  const field = (id) => page.locator(`#${id}`).inputValue();
  c.ok("second-read batch is now in line 1", (await field(`seed-${tag}-1-batch`)) === `B1${tag}0`);
  c.ok("second-read MRP is now in line 2", Number(await field(`seed-${tag}-2-mrp`)) === 160);
  c.ok("saved supplier spelling is in the Distributor field", (await field("distributor-name")) === "Sri Sai Pharma Distributors");
  c.ok("round-off is in the Rounding field", Number(await field("rounding")) === 0.4);
  c.ok("goods received date now equals the invoice date", (await field("goods-date")) === (await field("invoice-date")));
  c.ok("matched products carry the saved names", (await field(`seed-${tag}-1-product`)) === "Dolo 650 Tablet" && (await field(`seed-${tag}-4-product`)) === "Pan 40 Tablet");
  await shot(page, dir, "3a-just-accepted");

  const add = page.getByRole("button", { name: "Confirm reviewed values & add stock" });
  await add.scrollIntoViewIfNeeded();
  for (let waited = 0; !(await add.isEnabled()); waited += 250) {
    if (waited > 45000) {
      await shot(page, dir, "blocked");
      const why = await page.locator("#purchase-posting-guidance").innerText().catch(() => "");
      c.ok("Confirm is enabled after Accept", false, why);
      await context.close();
      return { clicks: await clicks(), opened, blocked: why, writes: log.writes };
    }
    await page.waitForTimeout(250);
  }
  const readyMs = Date.now() - clickedAt;
  c.ok("Confirm is enabled after Accept", true, { noticeMs, readyMs });
  await shot(page, dir, "3-after-accept");
  const postingFrom = log.writes.length;
  await add.click();
  const status = page.locator('[aria-label="Stock status"]');
  await status.filter({ hasText: "Stock added" }).waitFor({ timeout: 60000 }).catch(() => {});
  c.ok('UI says "Stock added"', /Stock added/.test(await status.innerText().catch(() => "")), await status.innerText().catch(() => "no status"));
  await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
  await shot(page, dir, "4-stock-added");
  const total = await clicks();

  const posting = log.writes.slice(postingFrom).filter((w) => /purchase-invoices\/(drafts|[^/]+\/review|[^/]+\/commit-stock)$/.test(w.path));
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
  return { clicksFromReviewOpen: total, clicksBeforePicking: opened, picks: 3, clickToDoneMs: noticeMs, clickToConfirmEnabledMs: readyMs, writes: log.writes, invoice, items, ledger };
}

(async () => {
  const state = loadState(arg("instance", "default"));
  const dir = evidenceDir("review-table");
  const c = checker();
  const browser = await chromium.launch();
  let result = {};
  try {
    await ensureDrugs(browser, state);
    const seeder = await openPage(browser, state, "pharmacist", { viewport: DESKTOP });
    await seeder.page.goto(`${state.base}/dashboard/inventory?area=purchases&view=intake`, { waitUntil: "domcontentloaded", timeout: 180000 });
    const bill = await seedBill(seeder.page, state, tag);
    const unsavedBill = await seedBill(seeder.page, state, tag, { newSupplier: true });
    await seeder.context.close();
    await phone(browser, state, dir, bill, c).catch((e) => c.ok("[phone] run completed", false, e.message.split("\n")[0]));
    await newSupplier(browser, state, dir, unsavedBill, c).catch((e) => c.ok("[new supplier] run completed", false, e.message.split("\n")[0]));
    result = await desktop(browser, state, dir, bill, c).catch(async (e) => (c.ok("desktop run completed", false, e.message.split("\n")[0]), { error: e.message }));
  } finally {
    await browser.close();
  }
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ instance: state.name, base: state.base, schema: state.schema, gitHead: state.gitHead, checks: c.checks, result }, null, 2));
  fs.writeFileSync(path.join(dir, "summary.md"), [
    `# Review table — ${c.failed.length ? `FAIL (${c.failed.length}/${c.checks.length})` : `PASS (${c.checks.length} checks)`}`,
    "", `Stack ${state.base} · schema ${state.schema} · git ${state.gitHead ?? "unknown"}`, "",
    `Clicks from review open to "Stock added": ${result.clicksFromReviewOpen ?? "n/a"} (${result.picks ?? "?"} row clicks, 1 Accept N suggested, 1 Confirm)`,
    `First row click to "Done (9)": ${result.clickToDoneMs ?? "n/a"} ms · first row click to Confirm enabled: ${result.clickToConfirmEnabledMs ?? "n/a"} ms`, "",
    ...c.checks.map((k) => `- ${k.ok ? "PASS" : "**FAIL**"} ${k.label}${k.ok ? "" : ` — \`${JSON.stringify(k.detail)}\``}`), "",
    "Screenshots: " + fs.readdirSync(dir).filter((f) => f.endsWith(".png")).join(", "),
  ].join("\n"));
  console.log(`${c.failed.length ? "FAIL" : "PASS"} ${c.checks.length - c.failed.length}/${c.checks.length} checks · clicks ${result.clicksFromReviewOpen ?? "n/a"} · evidence ${dir}`);
  process.exit(c.failed.length ? 1 : 0);
})();
