#!/usr/bin/env node
// Records one purchase-bill review run as video, for before/after comparisons. It saves four medicines through the
// "Add drug" dialog and one bill that raises every kind of suggested fix (see review-bill.cjs; neither is recorded), then
// records: open the review, scroll it, resolve the mismatches the fastest way the screen offers, and add stock. A badge
// counts real clicks.
// Usage: node .claude/skills/verify-clinic/scripts/record-review-video.cjs --instance NAME --out DIR --label TEXT
const path = require("node:path");
const fs = require("node:fs");
const { chromium } = require("playwright");
const L = require("./lib.cjs");
const { ensureDrugs, seedBill } = require("./review-bill.cjs");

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
  await page.locator("#invoice-number").waitFor();
  await page.getByRole("region", { name: "Check before adding stock" }).waitFor();
  await page.waitForTimeout(1500);
  mark("review open");
  const words = await page.evaluate(() => (document.querySelector("main") || document.body).innerText.split(/\s+/).filter(Boolean).length);
  await caption(page, `${label}: review screen, ${words.toLocaleString("en-IN")} words`);
  const scroll = await scroller(page);
  await glide(page, scroll, "end", 9000);
  await page.waitForTimeout(800);
  await glide(page, scroll, 0, 2500);
  mark("scrolled");

  const table = page.getByRole("region", { name: "Check before adding stock" });
  const panel = page.getByRole("region", { name: "Suggested fixes" });
  let outcome;
  if (await table.locator("li[data-row-key]").first().isVisible().catch(() => false)) {
    await table.scrollIntoViewIfNeeded();
    await caption(page, `${label}: one row for every check, the safe ones already suggested`);
    await page.waitForTimeout(3000);
    const row = (key) => table.locator(`[data-row-key="${key}"]`);
    const picks = [
      [row(`seed-${tag}-1:batchNumber`).getByRole("button", { name: /^Read again as B1/ }), "the second read of the batch is right"],
      [row(`seed-${tag}-2:mrp`).getByRole("button", { name: "Read again as 160" }), "the second read of the MRP is right"],
      [row("header:goodsReceivedDate").getByRole("button", { name: /^Accept/ }), "the goods arrived on the invoice date"],
    ];
    for (const [choice, why] of picks) {
      await caption(page, `${label}: ${why}`);
      await page.waitForTimeout(1000);
      await choice.click();
    }
    await caption(page, `${label}: accept every suggested change in one click`);
    await page.waitForTimeout(1500);
    await table.getByRole("button", { name: /^Accept \d+ suggested$/ }).click();
    await table.getByText(/^Done \(\d+\)$/).waitFor();
    await page.waitForTimeout(2500);
    const add = page.getByRole("button", { name: "Confirm reviewed values & add stock" });
    await add.waitFor();
    for (let waited = 0; !(await add.isEnabled()); waited += 500) {
      if (waited > 30000) {
        await page.screenshot({ path: path.join(out, `${label.toLowerCase()}-blocked.png`), fullPage: false });
        const why = await page.locator("#purchase-posting-guidance").innerText().catch(() => "");
        throw new Error(`Confirm stayed disabled after accepting the suggestions: ${why}`);
      }
      await page.waitForTimeout(500);
    }
    await caption(page, `${label}: add stock`);
    await page.waitForTimeout(1200);
    await add.click();
    await page.getByText(/^Stock added$/).first().waitFor({ timeout: 60000 });
    outcome = "Stock added";
  } else if (await panel.isVisible().catch(() => false)) {
    await panel.scrollIntoViewIfNeeded();
    await caption(page, `${label}: one row for every mismatch, the safe ones already picked`);
    await page.waitForTimeout(3000);
    const picks = [
      [panel.getByRole("radio", { name: /^Second read: B1/ }), "the second read of the batch is right"],
      [panel.getByRole("radio", { name: "Second read: 160" }), "the second read of the MRP is right"],
      [panel.getByRole("checkbox", { name: /^Invoice date / }), "the goods arrived on the invoice date"],
    ];
    for (const [choice, why] of picks) {
      await caption(page, `${label}: ${why}`);
      await page.waitForTimeout(1000);
      await choice.click();
    }
    await caption(page, `${label}: apply every picked fix in one click`);
    await page.waitForTimeout(1500);
    await panel.getByRole("button", { name: /^Apply \d+ fixes?$/ }).click();
    await page.getByText(/\d+ fixes? applied/).waitFor();
    await page.waitForTimeout(2500);
    const add = page.getByRole("button", { name: "Confirm reviewed values & add stock" });
    await add.waitFor();
    for (let waited = 0; !(await add.isEnabled()); waited += 500) {
      if (waited > 30000) {
        await page.screenshot({ path: path.join(out, `${label.toLowerCase()}-blocked.png`), fullPage: false });
        const why = await page.locator("#purchase-posting-guidance").innerText().catch(() => "");
        throw new Error(`Add stock stayed disabled after applying the fixes: ${why}`);
      }
      await page.waitForTimeout(500);
    }
    await caption(page, `${label}: add stock`);
    await page.waitForTimeout(1200);
    await add.click();
    await page.getByText(/^Stock added$/).first().waitFor({ timeout: 60000 });
    outcome = "Stock added";
  } else if (await page.getByRole("region", { name: "Suggested products" }).isVisible().catch(() => false)) {
    const products = page.getByRole("region", { name: "Suggested products" });
    await products.scrollIntoViewIfNeeded();
    await caption(page, `${label}: products have a panel; tick each one`);
    await page.waitForTimeout(2000);
    const boxes = products.getByRole("checkbox");
    for (let i = 0; i < await boxes.count(); i++) if (!(await boxes.nth(i).isChecked())) { await page.waitForTimeout(600); await boxes.nth(i).click(); }
    await products.getByRole("button", { name: /^Use (all )?\d+ suggested products?$/ }).click();
    await page.getByText(/lines? uses? (its|their) suggested product/).waitFor();
    let typed = 0;
    const type = async (locator, value, why) => {
      await caption(page, `${label}: ${why}`);
      if (!(await locator.isVisible())) await locator.locator("xpath=ancestor::details[1]/summary").click();
      await locator.scrollIntoViewIfNeeded();
      await page.waitForTimeout(800);
      await locator.click();
      await locator.fill(value);
      typed += 1;
    };
    await type(page.locator(`[id="${bill.lines[0].localId}-batch"]`), `${bill.lines[0].batchNumber}0`, "type the batch from the bill");
    await type(page.locator(`[id="${bill.lines[1].localId}-mrp"]`), "160", "type the MRP from the bill");
    await type(page.locator("#goods-date"), bill.header.invoiceDate, "type the received date");
    await type(page.locator("#rounding"), "0.4", "work out and type the round-off");
    await caption(page, `${label}: pick the saved supplier`);
    const supplier = page.getByLabel("Saved supplier");
    await supplier.scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);
    await supplier.click();
    const option = await supplier.evaluate((el) => [...el.options].find((o) => /Sri Sai Pharma Distributors/.test(o.text))?.value);
    await supplier.selectOption(option);
    const add = page.getByRole("button", { name: "Confirm reviewed values & add stock" });
    for (let waited = 0; !(await add.isEnabled()); waited += 500) {
      if (waited > 30000) {
        await page.screenshot({ path: path.join(out, `${label.toLowerCase()}-blocked.png`) });
        throw new Error(`Add stock stayed disabled after the manual fixes: ${await page.locator("#purchase-posting-guidance").innerText().catch(() => "")}`);
      }
      await page.waitForTimeout(500);
    }
    await caption(page, `${label}: add stock`);
    await page.waitForTimeout(1200);
    await add.click();
    await page.getByText(/^Stock added$/).first().waitFor({ timeout: 60000 });
    outcome = `Stock added after typing ${typed} fields`;
  } else {
    let typed = 0;
    const type = async (locator, value, why) => {
      await caption(page, `${label}: ${why}`);
      if (!(await locator.isVisible())) await locator.locator("xpath=ancestor::details[1]/summary").click();
      await locator.scrollIntoViewIfNeeded();
      await page.waitForTimeout(800);
      await locator.click();
      if (await locator.getAttribute("type") === "date") await locator.fill(value);
      else { await locator.fill(""); await locator.pressSequentially(value, { delay: 60 }); }
      typed += 1;
    };
    const names = [[0, "Dolo 650 Tablet"], [1, "Augmentin 625 Duo Tablet"], [3, "Pan 40 Tablet"]];
    for (const [index, name] of names)
      await type(page.locator(`[id="${bill.lines[index].localId}-product"]`), name, `no match for line ${index + 1}; retype the saved product name`);
    await page.waitForTimeout(3000);
    await caption(page, `${label}: confirm the learned match for line 3`);
    const confirm = page.getByRole("button", { name: "Confirm Match" }).first();
    if (await confirm.isVisible().catch(() => false)) { await confirm.scrollIntoViewIfNeeded(); await page.waitForTimeout(800); await confirm.click(); await page.waitForTimeout(1500); }
    await type(page.locator(`[id="${bill.lines[0].localId}-batch"]`), `${bill.lines[0].batchNumber}0`, "type the batch from the bill");
    await type(page.locator(`[id="${bill.lines[1].localId}-mrp"]`), "160", "type the MRP from the bill");
    await type(page.locator("#goods-date"), bill.header.invoiceDate, "type the received date");
    await type(page.locator("#rounding"), "0.4", "work out and type the round-off");
    await caption(page, `${label}: pick the saved supplier`);
    const supplier = page.getByLabel("Saved supplier");
    await supplier.scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);
    await supplier.click();
    await supplier.selectOption(await supplier.evaluate((el) => [...el.options].find((o) => /Sri Sai Pharma Distributors/.test(o.text))?.value));
    const add = page.getByRole("button", { name: "Confirm reviewed values & add stock" });
    for (let waited = 0; !(await add.isEnabled()); waited += 500) {
      if (waited > 30000) {
        await page.screenshot({ path: path.join(out, `${label.toLowerCase()}-blocked.png`), fullPage: true });
        const checks = await page.getByRole("region", { name: "Invoice product checks" }).innerText().catch(() => "");
        throw new Error(`Add stock stayed disabled after the manual fixes: ${await page.locator("#purchase-posting-guidance").innerText().catch(() => "")} | ${checks}`);
      }
      await page.waitForTimeout(500);
    }
    await caption(page, `${label}: add stock`);
    await add.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1200);
    await add.click();
    await page.getByText(/^Stock added$/).first().waitFor({ timeout: 60000 });
    outcome = `Stock added after typing ${typed} fields`;
  }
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
