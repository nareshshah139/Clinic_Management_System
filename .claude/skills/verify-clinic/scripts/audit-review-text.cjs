#!/usr/bin/env node
// Measures how much a person must read on the purchase-bill review screen: visible words, buttons, repeated button
// labels, repeated lines and long sentences, for one imported 4-line bill whose products are not saved yet. The review is
// the verification table, so the audit also counts its rows and how many start red.
// Usage: node .claude/skills/verify-clinic/scripts/audit-review-text.cjs [--instance NAME] [--label before|after]
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const L = require("./lib.cjs");
const T = require("./review-table.cjs");

const label = process.argv.includes("--label") ? process.argv[process.argv.indexOf("--label") + 1] : "run";
const state = L.loadState();
const tag = Date.now().toString(36);
const header = "distributorName,distributorGstin,distributorDlNo,invoiceNumber,invoiceDate,goodsReceivedDate,billType,dueDate,productName,manufacturer,packSize,packUnitType,hsnCode,batchNumber,expiryMonth,expiryYear,quantityPurchased,freeQuantity,mrp,purchaseRate,discountPercent,specialDiscountPercent,schemeAmount,taxableAmount,cgstPercent,sgstPercent,igstPercent,gstAmount,lineTotal,rounding,netPayable";
const names = ["DOLO-650 TAB 15S", "CETAPHIL GNTL SKN CLNSR 125ML", "AUGMNTIN DUO 625MG TABS 10S", "BRUFEN 400MG TAB"];
const today = new Date().toISOString().slice(0, 10);
const rows = names.map((name, i) => [`Audit Pharma ${tag}`, "36ABCDE1234F1Z1", "20B-TS/HYD/2023-1", `AUD-${tag}`, today, today, "CASH", "",
  `${name} ${tag}`, "Audit Labs", "10", "Strip", "30049099", `B${i}${tag}`, "12", "2028", "10", "0", "150", "100", "0", "0", "0", "1000", "6", "6", "0", "120", "1120", "0", "4480"].join(","));

(async () => {
  const dir = L.evidenceDir(`review-text-${label}`);
  const csv = path.join(dir, "bill.csv");
  fs.writeFileSync(csv, [header, ...rows].join("\n") + "\n");
  const browser = await chromium.launch();
  const { page } = await L.openPage(browser, state, "pharmacist", { viewport: { width: 1280, height: 900 } });
  const log = L.recorder(page, state);
  await page.goto(`${state.base}/dashboard/inventory?area=purchases&view=intake&method=csv`);
  await page.getByLabel("Purchase invoice CSV").setInputFiles(csv);
  await page.getByRole("button", { name: "Open review draft" }).click();
  await T.header(page).waitFor();
  await page.waitForFunction(() => !document.body.innerText.includes("Checking inventory…"), null, { timeout: 90000 });
  await page.waitForTimeout(1500);
  const tableRows = await T.rows(page);
  const audit = await page.evaluate(() => {
    const root = document.querySelector("main") || document.body;
    const text = root.innerText;
    const lines = text.split("\n").map((s) => s.trim()).filter(Boolean);
    const counts = new Map();
    for (const line of lines) counts.set(line, (counts.get(line) || 0) + 1);
    const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) && getComputedStyle(el).visibility !== "hidden";
    const buttons = [...root.querySelectorAll("button, a[role=button], [role=link], a[href]")].filter(visible)
      .map((b) => (b.getAttribute("aria-label") || b.innerText || "").trim()).filter(Boolean);
    const buttonCounts = new Map();
    for (const b of buttons) buttonCounts.set(b, (buttonCounts.get(b) || 0) + 1);
    const words = (s) => s.split(/\s+/).filter(Boolean).length;
    return {
      words: words(text),
      lines: lines.length,
      buttons: buttons.length,
      fields: [...root.querySelectorAll("input, select, textarea")].filter(visible).length,
      pageHeight: document.documentElement.scrollHeight,
      repeatedButtons: [...buttonCounts].filter(([, n]) => n > 1).map(([b, n]) => `${n}× ${b}`),
      repeatedLines: [...counts].filter(([l, n]) => n > 1 && words(l) >= 3).map(([l, n]) => `${n}× ${l}`),
      longSentences: lines.filter((l) => words(l) >= 12),
      text,
    };
  });
  await page.screenshot({ path: path.join(dir, "review-full.png"), fullPage: true });
  fs.writeFileSync(path.join(dir, "review-text.txt"), audit.text);
  const { text, ...summary } = audit;
  summary.longSentenceCount = summary.longSentences.length;
  summary.rows = tableRows.length;
  summary.rowsRedOnLoad = tableRows.filter((r) => r.status === "open").length;
  summary.bar = await T.barState(page);
  summary.consoleErrors = log.consoleErrors;
  summary.failures = log.failures;
  fs.writeFileSync(path.join(dir, "audit.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ label, dir, words: summary.words, lines: summary.lines, buttons: summary.buttons, fields: summary.fields,
    pageHeight: summary.pageHeight, rows: summary.rows, rowsRedOnLoad: summary.rowsRedOnLoad, bar: summary.bar.label, repeatedButtons: summary.repeatedButtons.length, repeatedLines: summary.repeatedLines.length,
    longSentences: summary.longSentenceCount }, null, 2));
  await browser.close();
})().catch((error) => { console.error(error); process.exit(1); });
