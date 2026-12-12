#!/usr/bin/env node
// Records one purchase-bill review run as video, for before/after comparisons. It saves four medicines through the
// "Add drug" dialog and one bill that raises every kind of suggested fix (see review-bill.cjs; neither is recorded), then
// records: open the bill in the verification table, scroll it, apply each "→ value" fix in its cell, press Verify on every
// row, and add stock. A badge counts real clicks.
// Usage: node .claude/skills/verify-clinic/scripts/record-review-video.cjs --instance NAME --out DIR --label TEXT
const path = require("node:path");
const fs = require("node:fs");
const { chromium } = require("playwright");
const L = require("./lib.cjs");
const { ensureDrugs, seedBill } = require("./review-bill.cjs");
const T = require("./review-table.cjs");

const state = L.loadState();
const out = L.arg("out");
const label = L.arg("label", "run");
const tag = Date.now().toString(36).toUpperCase();

const overlay = () => {
  const draw = () => {
    if (!document.body) return;
    let el = document.getElementById("__video_badge");
    if (!el) {
      el = document.createElement("div");
      el.id = "__video_badge";
      el.style.cssText = "position:fixed;top:12px;right:12px;z-index:2147483647;pointer-events:none;font:600 18px system-ui;background:#111;color:#fff;padding:8px 14px;border-radius:10px;box-shadow:0 4px 12px #0004;max-width:560px";
      document.body.appendChild(el);
    }
    el.textContent = `Clicks: ${sessionStorage.getItem("__clicks") || 0}${window.__caption ? `  ·  ${window.__caption}` : ""}`;
  };
  document.addEventListener("click", (e) => { if (e.isTrusted) { sessionStorage.setItem("__clicks", String(Number(sessionStorage.getItem("__clicks") || 0) + 1)); draw(); } }, true);
  window.__drawBadge = draw;
  setInterval(draw, 300);
};

async function caption(page, text) { await page.evaluate((t) => { window.__caption = t; window.__drawBadge?.(); }, text); }
async function scroller(page) {
  return page.evaluateHandle(() => {
    let el = document.querySelector("#invoice-number");
    while (el && el !== document.body) { const s = getComputedStyle(el); if (/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight) return el; el = el.parentElement; }
    return document.scrollingElement;
  });
}
async function glide(page, handle, to, ms) {
  await page.evaluate(async ({ el, to, ms }) => {
    const from = el.scrollTop, target = to === "end" ? el.scrollHeight - el.clientHeight : to, steps = Math.max(1, Math.round(ms / 40));
    for (let i = 1; i <= steps; i++) { el.scrollTop = from + (target - from) * (i / steps); await new Promise((r) => setTimeout(r, 40)); }
  }, { el: handle, to, ms });
}

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  await ensureDrugs(browser, state);
  const seeder = await L.openPage(browser, state, "pharmacist", { viewport: { width: 1280, height: 800 } });
  await seeder.page.goto(`${state.base}/dashboard/inventory?area=purchases&view=intake`, { waitUntil: "domcontentloaded", timeout: 180000 });
  const bill = await seedBill(seeder.page, state, tag);
  await seeder.context.close();

  const { context, page } = await L.openPage(browser, state, "pharmacist", { viewport: { width: 1280, height: 800 }, recordVideo: { dir: out, size: { width: 1280, height: 800 } } });
  await page.addInitScript(overlay);
  const log = L.recorder(page, state);
  const started = Date.now();
  const marks = [];
  const mark = (what) => marks.push({ at: (Date.now() - started) / 1000, what });
  await page.goto(bill.url);
  await caption(page, `${label}: open the scanned bill`);
  await T.header(page).waitFor({ timeout: 120000 });
  await page.waitForFunction(() => !document.body.innerText.includes("Checking inventory…"), null, { timeout: 90000 });
  await page.waitForTimeout(1500);
  mark("review open");
  const words = await page.evaluate(() => (document.querySelector("#purchase-line-items") || document.body).innerText.split(/\s+/).filter(Boolean).length);
  await caption(page, `${label}: the table, ${words.toLocaleString("en-IN")} words; every row starts red`);
  const scroll = await scroller(page);
  await glide(page, scroll, "end", 9000);
  await page.waitForTimeout(800);
  await glide(page, scroll, 0, 2500);
  mark("scrolled");

  // Each fix is a button inside the cell it changes. Click it at its left end: a long label can run under the next cell.
  const fix = async (locator, why) => {
    await caption(page, `${label}: ${why}`);
    await locator.scrollIntoViewIfNeeded();
    await page.waitForTimeout(900);
    await locator.click({ position: { x: 8, y: 8 } });
    await page.waitForTimeout(700);
  };
  const buttons = (row) => row.getByRole("button", { name: /^→ / });
  await fix(buttons(T.header(page)).filter({ hasText: "Sri Sai Pharma Distributors" }).first(), "the saved supplier's spelling is right");
  await fix(T.header(page).getByRole("button", { name: /^→ Invoice date / }), "the goods arrived on the invoice date");
  await fix(T.totals(page).getByRole("button", { name: "→ Rounding 0.40" }), "the bill rounds off by 0.40");
  await fix(T.line(page, 1).getByRole("button", { name: /^→ B1/ }), "the second read of the batch is right");
  await T.openDetail(T.line(page, 2), "Line 2 details");
  await fix(T.line(page, 2).getByRole("button", { name: "→ 160" }), "the second read of the MRP is right");
  for (const [n, name] of [[1, "Dolo 650 Tablet"], [2, "Augmentin 625 Duo Tablet"], [4, "Pan 40 Tablet"]]) {
    await fix(buttons(T.line(page, n)).filter({ hasText: `→ ${name}` }).first(), `line ${n} is the saved product ${name}`);
    await page.waitForFunction(({ id, want }) => document.getElementById(id)?.value === want, { id: `${bill.lines[n - 1].localId}-product`, want: name }, { timeout: 60000 });
  }
  mark("fixes applied");
  await caption(page, `${label}: each row matches the bill, so verify it`);
  await T.verifyRows(page, { wait: 45000 });
  const add = page.getByRole("button", { name: T.FINAL });
  await add.waitFor({ timeout: 30000 });
  for (let waited = 0; !(await add.isEnabled()) || (await add.getAttribute("aria-disabled")) === "true"; waited += 500) {
    if (waited > 30000) {
      await page.screenshot({ path: path.join(out, `${label.toLowerCase()}-blocked.png`), fullPage: false });
      throw new Error(`Add stock stayed disabled after every row was verified: ${await page.locator("#purchase-posting-guidance").innerText().catch(() => "")}`);
    }
    await page.waitForTimeout(500);
  }
  await caption(page, `${label}: add stock`);
  await add.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200);
  await add.click();
  await page.getByText(/^Stock added$/).first().waitFor({ timeout: 60000 });
  const outcome = "Stock added";
  mark(outcome);
  await page.waitForTimeout(3000);
  const clicks = await page.evaluate(() => Number(sessionStorage.getItem("__clicks") || 0));
  const video = page.video();
  await context.close();
  const file = path.join(out, `${label.replace(/\W+/g, "-").toLowerCase()}.webm`);
  await video.saveAs(file);
  await video.delete();
  const db = L.sql(state, `SELECT status FROM pharmacy_purchase_invoices WHERE "invoiceNumber" = '${bill.invoiceNumber}'`);
  const result = { label, file, words, clicks, outcome, marks, invoice: db, failures: log.failures, consoleErrors: log.consoleErrors, pageErrors: log.pageErrors };
  fs.writeFileSync(path.join(out, `${path.basename(file, ".webm")}.json`), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
  await browser.close();
})().catch(async (error) => { console.error(error.message); process.exit(1); });
