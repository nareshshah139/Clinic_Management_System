#!/usr/bin/env node
// Records one purchase-bill review run as video, for before/after comparisons. It saves four medicines through the
// "Add drug" dialog (not recorded), then records: import a 4-line CSV with OCR-style names, scroll the review screen,
// resolve the products the fastest way the screen offers, and add stock. A badge counts real clicks.
// Usage: node .claude/skills/verify-clinic/scripts/record-review-video.cjs --instance NAME --out DIR --label TEXT
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const L = require("./lib.cjs");

const state = L.loadState();
const out = L.arg("out");
const label = L.arg("label", "run");
const tag = Date.now().toString(36);
const today = new Date().toISOString().slice(0, 10);
const MEDS = [
  { name: "Dolo 650 Tablet", price: "30", manufacturerName: "Micro Labs", packSizeLabel: "strip of 15 tablets", composition1: "Paracetamol (650mg)", category: "Analgesics", dosageForm: "Tablet", strength: "650mg" },
  { name: "Augmentin 625 Duo Tablet", price: "200", manufacturerName: "GlaxoSmithKline", packSizeLabel: "strip of 10 tablets", composition1: "Amoxicillin (500mg) + Clavulanic Acid (125mg)", category: "Antibiotics", dosageForm: "Tablet", strength: "625mg" },
  { name: "Brufen 400 Tablet", price: "25", manufacturerName: "Abbott", packSizeLabel: "strip of 15 tablets", composition1: "Ibuprofen (400mg)", category: "Analgesics", dosageForm: "Tablet", strength: "400mg" },
  { name: "Pan 40 Tablet", price: "150", manufacturerName: "Alkem", packSizeLabel: "strip of 15 tablets", composition1: "Pantoprazole (40mg)", category: "Antacids", dosageForm: "Tablet", strength: "40mg" },
];
const BILL = ["DOLO-650 TAB 15S", "AUGMNTIN DUO 625MG TABS 10S", "BRUFEN 400MG TAB", "PAN-40 TAB 15S"];
const header = "distributorName,distributorGstin,distributorDlNo,invoiceNumber,invoiceDate,goodsReceivedDate,billType,dueDate,productName,manufacturer,packSize,packUnitType,hsnCode,batchNumber,expiryMonth,expiryYear,quantityPurchased,freeQuantity,mrp,purchaseRate,discountPercent,specialDiscountPercent,schemeAmount,taxableAmount,cgstPercent,sgstPercent,igstPercent,gstAmount,lineTotal,rounding,netPayable";
const csvRows = BILL.map((name, i) => ["Sri Sai Pharma", "36ABCDE1234F1Z5", "20B-TS/HYD/2023-1", `VID-${tag}`, today, today, "CASH", "", name, "", /10S/.test(name) ? "10" : "15", "Strip", "30049099",
  `B${i}${tag}`.toUpperCase(), "12", "2028", "10", "0", "150", "100", "0", "0", "0", "1000", "6", "6", "0", "120", "1120", "0", "4480"].join(","));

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
  const setup = await L.openPage(browser, state, "pharmacist", { viewport: { width: 1280, height: 800 } });
  await setup.page.goto(`${state.base}/dashboard/pharmacy/drugs`, { waitUntil: "domcontentloaded", timeout: 180000 });
  const saved = new Set(L.sql(state, "SELECT name FROM drugs").map((row) => row.name));
  for (const m of MEDS.filter((med) => !saved.has(med.name))) {
    // The first visit compiles the page and the dialog; wait for both instead of clicking again.
    await setup.page.waitForLoadState("networkidle", { timeout: 180000 }).catch(() => {});
    await setup.page.getByRole("button", { name: "Add drug" }).first().click({ timeout: 180000 });
    await setup.page.locator("#name").waitFor({ timeout: 180000 });
    for (const [id, v] of Object.entries(m)) await setup.page.locator(`#${id}`).fill(v);
    await Promise.all([setup.page.waitForResponse((r) => r.url().endsWith("/api/drugs") && r.request().method() === "POST"), setup.page.getByRole("button", { name: "Add Drug" }).click()]);
    await setup.page.getByRole("dialog").waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
  }
  await setup.context.close();

  const csv = path.join(out, "bill.csv");
  fs.writeFileSync(csv, [header, ...csvRows].join("\n") + "\n");
  const { context, page } = await L.openPage(browser, state, "pharmacist", { viewport: { width: 1280, height: 800 }, recordVideo: { dir: out, size: { width: 1280, height: 800 } } });
  await page.addInitScript(overlay);
  const log = L.recorder(page, state);
  const started = Date.now();
  const marks = [];
  const mark = (what) => marks.push({ at: (Date.now() - started) / 1000, what });
  await page.goto(`${state.base}/dashboard/inventory?area=purchases&view=intake&method=csv`);
  await caption(page, `${label}: import the scanned bill`);
  await page.getByLabel("Purchase invoice CSV").setInputFiles(csv);
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "Open review draft" }).click();
  await page.locator("#invoice-number").waitFor();
  await page.getByText(/Products need attention|Closest saved products/).first().waitFor();
  await page.waitForTimeout(1500);
  mark("review open");
  const words = await page.evaluate(() => (document.querySelector("main") || document.body).innerText.split(/\s+/).filter(Boolean).length);
  await caption(page, `${label}: review screen, ${words.toLocaleString("en-IN")} words`);
  const scroll = await scroller(page);
  await glide(page, scroll, "end", 9000);
  await page.waitForTimeout(800);
  await glide(page, scroll, 0, 2500);
  mark("scrolled");

  const bulk = page.getByRole("button", { name: /^Use (all )?\d+ suggested products?$/ });
  let outcome;
  if (await bulk.isVisible().catch(() => false)) {
    const panel = page.getByRole("region", { name: "Suggested products" });
    await panel.scrollIntoViewIfNeeded();
    await caption(page, `${label}: read each difference, tick the right products`);
    await page.waitForTimeout(2500);
    const boxes = panel.getByRole("checkbox");
    for (let i = 0; i < await boxes.count(); i++) {
      if (await boxes.nth(i).isChecked()) continue;
      await page.waitForTimeout(700);
      await boxes.nth(i).click();
    }
    await caption(page, `${label}: use the ticked products in one click`);
    await page.waitForTimeout(1500);
    await bulk.click();
    await page.getByText(/lines? uses? (its|their) suggested product/).waitFor();
    await page.waitForTimeout(2500);
    const add = page.getByRole("button", { name: "Confirm reviewed values & add stock" });
    await add.waitFor();
    for (let waited = 0; !(await add.isEnabled()); waited += 500) {
      if (waited > 30000) {
        await page.screenshot({ path: path.join(out, `${label.toLowerCase()}-blocked.png`), fullPage: false });
        const why = await page.locator("#purchase-posting-guidance").innerText().catch(() => "");
        throw new Error(`Add stock stayed disabled after matching: ${why}`);
      }
      await page.waitForTimeout(500);
    }
    await caption(page, `${label}: add stock`);
    await page.waitForTimeout(1200);
    await add.click();
    await page.getByText(/^Stock added$/).first().waitFor({ timeout: 60000 });
    outcome = "Stock added";
  } else {
    await caption(page, `${label}: search for the bill's product name`);
    const search = page.getByLabel(/Search saved products/).first();
    await search.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1000);
    await search.click();
    await search.pressSequentially(BILL[0].toLowerCase(), { delay: 90 });
    await page.waitForTimeout(3000);
    const found = await page.getByRole("button", { name: /Match Dolo 650 Tablet/i }).isVisible().catch(() => false);
    outcome = found ? "search found Dolo 650 Tablet" : "search found nothing";
    await caption(page, `${label}: ${outcome}; each line needs its own fix`);
  }
  mark(outcome);
  await page.waitForTimeout(3000);
  const clicks = await page.evaluate(() => Number(sessionStorage.getItem("__clicks") || 0));
  const video = page.video();
  await context.close();
  const file = path.join(out, `${label.replace(/\W+/g, "-").toLowerCase()}.webm`);
  await video.saveAs(file);
  await video.delete();
  const db = L.sql(state, `SELECT status FROM pharmacy_purchase_invoices WHERE "invoiceNumber" = 'VID-${tag}'`);
  const result = { label, file, words, clicks, outcome, marks, invoice: db, failures: log.failures, consoleErrors: log.consoleErrors, pageErrors: log.pageErrors };
  fs.writeFileSync(path.join(out, `${path.basename(file, ".webm")}.json`), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
  await browser.close();
})().catch(async (error) => { console.error(error.message); process.exit(1); });
