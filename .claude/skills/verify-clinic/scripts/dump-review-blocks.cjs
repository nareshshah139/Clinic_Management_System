#!/usr/bin/env node
// Lists every visible text block on the purchase-bill review by where it sits: above the verification table, in the header
// row, in each line row, in the totals row, and below the table, with block and word counts for each part. It seeds the
// review-bill.cjs bill (see there), opens it at 1280px and writes the list and a screenshot of the whole page. The review
// scrolls inside the page, so the window is grown to its height first.
// Run it before and after a change that adds or removes text in or around the table.
// Usage: node .claude/skills/verify-clinic/scripts/dump-review-blocks.cjs [--instance NAME] --out FILE.txt
const fs = require("node:fs");
const { chromium } = require("playwright");
const L = require("./lib.cjs");
const { ensureDrugs, seedBill } = require("./review-bill.cjs");
const T = require("./review-table.cjs");

const out = L.arg("out");
if (!out) throw Error("Pass --out FILE.txt (the screenshot is written beside it as FILE.png).");

(async () => {
  const state = L.loadState();
  const browser = await chromium.launch();
  await ensureDrugs(browser, state);
  const { page } = await L.openPage(browser, state, "pharmacist", { viewport: { width: 1280, height: 900 } });
  await page.goto(`${state.base}/dashboard/inventory?area=purchases&view=intake`, { waitUntil: "domcontentloaded", timeout: 180000 });
  const bill = await seedBill(page, state, Date.now().toString(36).toUpperCase());
  await page.goto(bill.url);
  await T.header(page).waitFor({ timeout: 120000 });
  await page.waitForFunction(() => !document.body.innerText.includes("Checking inventory…"), null, { timeout: 90000 });
  await page.waitForTimeout(2500);
  const blocks = await page.evaluate(() => {
    const main = document.querySelector("main") || document.body;
    const table = document.querySelector("#purchase-line-items [data-review-row]").parentElement;
    const found = [];
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_ELEMENT);
    for (let el = walker.nextNode(); el; el = walker.nextNode()) {
      if (!/^(H\d|P|LABEL|BUTTON|SUMMARY|LEGEND|LI|A|SPAN|DT|DD)$/.test(el.tagName)) continue;
      if (el.closest("details:not([open]) > :not(summary)")) continue;
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const own = [...el.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent.trim()).join(" ").trim();
      if (!own) continue;
      const row = el.closest("[data-review-row]");
      const side = row ? row.getAttribute("aria-label").replace(/ · .*/, "") : table.contains(el) ? "table" : table.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING ? "below the table" : "above the table";
      found.push({ side, tag: el.tagName, text: own.slice(0, 140) });
    }
    return found;
  });
  const words = (list) => list.reduce((sum, block) => sum + block.text.split(/\s+/).filter(Boolean).length, 0);
  const stat = (side) => { const list = blocks.filter((block) => block.side === side); return `${side}: ${list.length} blocks, ${words(list)} words`; };
  const sides = [...new Set(blocks.map((block) => block.side))];
  const summary = [...sides.map(stat), `all: ${blocks.length} blocks, ${words(blocks)} words`].join("\n");
  fs.writeFileSync(out, `${summary}\n\n${blocks.map((block) => `${block.side}\t${block.tag}\t${block.text}`).join("\n")}\n`);
  const tall = await page.evaluate(() => {
    let height = document.documentElement.scrollHeight;
    for (let el = document.querySelector("main"); el; el = el.parentElement) if (el.scrollHeight > el.clientHeight) height = Math.max(height, el.scrollHeight);
    return height;
  });
  await page.setViewportSize({ width: 1280, height: Math.min(tall + 120, 12000) });
  await page.waitForTimeout(600);
  await page.screenshot({ path: out.replace(/\.txt$/, "") + ".png", fullPage: true });
  console.log(summary);
  await browser.close();
})().catch((error) => { console.error(error); process.exit(1); });
