/**
 * Counts what scanned purchase lines are offered, in this checkout and at a base ref, on synthetic names only.
 * Run from backend/: npx ts-node --transpile-only scripts/measure-purchase-match.ts [--base origin/main]
 * No database: the saved products of each case stand in for the retrieved candidates.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import fixture from '../src/modules/pharmacy/tests/purchase-name-veto.fixture.json';

const backend = path.resolve(__dirname, '..');
const baseAt = process.argv.indexOf('--base');
const baseRef = baseAt < 0 ? 'origin/main' : process.argv[baseAt + 1];

type Offer = (bill: string, saved: string[], pack?: string, maker?: string, details?: Record<string, unknown>) => string[];
function offerFrom(src: string): Offer {
  const { PharmacyPurchaseInvoiceService } = require(path.join(src, 'modules/pharmacy/pharmacy-purchase-invoice.service'));
  const service: any = new PharmacyPurchaseInvoiceService({} as any);
  return (bill, saved, pack = '', maker = '', details = {}) => service.rankMasterMatchCandidates(
    { productName: bill, manufacturer: maker, packSize: pack, packUnitType: '' },
    saved.map((name, i) => ({ id: `d${i}`, name, price: 100, manufacturerName: '', type: 'allopathy', packSizeLabel: '', composition1: '', composition2: '',
      category: '', dosageForm: null, strength: null, aliases: [], ...details })),
  ).map((candidate: any) => candidate.drug.name);
}

type Case = { bill: string; saved: string[]; target?: string };
const brands = Object.entries(fixture.catalogue as Record<string, string[]>);
const catalogue = (brand: string, names: string[]) => names.map(name => `${brand} ${name}`);
const oneWord = ['NEW', 'COMBO', 'IMPORTED', 'OFFER', 'SPECIAL', 'ORIGINAL'];
const twoWords = ['SPECIAL OFFER', 'NEW LAUNCH', 'FOR DRY SKIN'];

let seed = 20261226;
const random = (below: number) => { seed = (seed * 48271) % 2147483647; return seed % below; };
const letterAt = (word: string) => 1 + random(word.length - 2);
const garbles: ((words: string[], i: number) => string[])[] = [
  (w, i) => w.map((x, k) => (k === i ? x.replace(/(?<=.)[AEIOU]/, '') : x)),
  (w, i) => w.map((x, k) => { const at = letterAt(x); return k === i ? x.slice(0, at) + 'X' + x.slice(at + 1) : x; }),
  (w, i) => w.map((x, k) => { const at = letterAt(x); return k === i ? x.slice(0, at) + x[at + 1] + x[at] + x.slice(at + 2) : x; }),
  (w, i) => w.map((x, k) => (k === i ? x[0] + x.slice(1).replace(/[AEIOU]/g, '') : x)),
  (w, i) => (i + 1 < w.length ? [...w.slice(0, i), w[i] + w[i + 1], ...w.slice(i + 2)] : w),
  (w, i) => w.flatMap((x, k) => (k === i ? [x.slice(0, 3), x.slice(3)] : [x])),
];

const right: Record<string, Case[]> = {}, wrong: Record<string, Case[]> = {};
const add = (set: Record<string, Case[]>, name: string, c: Case) => (set[name] ||= []).push(c);

for (const [brand, names] of brands) {
  const all = catalogue(brand, names);
  for (const name of names) {
    const target = `${brand} ${name}`, others = all.filter(saved => saved !== target);
    for (const extra of oneWord) {
      add(right, 'brand left off + 1 extra word', { bill: `${name} ${extra}`, saved: all, target });
      add(right, 'brand printed + 1 extra word', { bill: `${target} ${extra}`, saved: all, target });
      add(wrong, 'not saved: brand left off + 1 extra word', { bill: `${name} ${extra}`, saved: others });
    }
    for (const extra of twoWords) add(right, 'brand left off + 2 or more extra words', { bill: `${name} ${extra}`, saved: all, target });
    add(wrong, 'not saved: brand left off', { bill: name, saved: others });
    add(wrong, 'not saved: brand printed', { bill: target, saved: others });
    const words = name.split(' ');
    words.forEach((word, i) => {
      if (word.length < 5) return;
      for (const garble of garbles) {
        const garbled = garble(words, i).join(' ');
        if (garbled === name) continue;
        add(right, 'garbled, brand printed', { bill: `${brand} ${garbled}`, saved: all, target });
        add(right, 'garbled, brand left off', { bill: garbled, saved: all, target });
        add(right, 'garbled, brand left off + 1 extra word', { bill: `${garbled} ${oneWord[random(oneWord.length)]}`, saved: all, target });
      }
    });
    // A name cut to its first one or two words stands for a range, not for this product.
    for (const short of [name.split(' ').slice(0, 1), name.split(' ').slice(0, 2)].map(words => words.join(' ')).filter(short => short !== name)) {
      add(wrong, 'pair: saved name stops short of the line, brand left off', { bill: name, saved: [`${brand} ${short}`] });
      add(wrong, 'pair: saved name stops short of the line, brand printed', { bill: `${brand} ${name}`, saved: [`${brand} ${short}`] });
    }
    for (const other of names.filter(n => n !== name)) {
      const saved = [`${brand} ${other}`];
      add(wrong, 'pair: brand left off', { bill: name, saved });
      add(wrong, 'pair: brand printed', { bill: target, saved });
      add(wrong, 'pair: brand left off + 1 extra word', { bill: `${name} NEW`, saved });
      add(wrong, 'saved names without brand: sibling + 1 extra word', { bill: `${name} NEW`, saved: [other] });
      add(wrong, 'saved names without brand: whole list, product not saved', { bill: `${name} NEW`, saved: names.filter(n => n !== name) });
    }
    for (const [otherBrand, otherNames] of brands) {
      if (otherBrand === brand || !otherNames.includes(name)) continue;
      add(wrong, 'another saved brand printed after the name', { bill: `${name} ${brand}`, saved: [`${otherBrand} ${name}`, ...others] });
    }
  }
}

function main() {
  const base = mkdtempSync(path.join(backend, '.measure-base-'));
  try {
    execFileSync('sh', ['-c', 'git archive "$1" backend/src | tar -x -C "$2"', 'sh', baseRef, base], { cwd: path.dirname(backend), stdio: 'inherit' });
    const offers = [offerFrom(path.join(base, 'backend/src')), offerFrom(path.join(backend, 'src'))];
    const row = (label: string, n: number, counts: number[]) => console.log(`| ${label} | ${n} | ${counts[0]} | ${counts[1]} |`);
    const table = (title: string, sets: Record<string, Case[]>, hit: (offered: string[], c: Case) => boolean) => {
      console.log(`\n### ${title}\n\n| set | lines | ${baseRef} | this checkout |\n|---|---|---|---|`);
      for (const [label, cases] of Object.entries(sets)) row(label, cases.length, offers.map(offer => cases.filter(c => hit(offer(c.bill, c.saved), c)).length));
    };
    table('Right product offered (higher is better)', right, (offered, c) => offered.includes(c.target!));
    table('Wrong product offered (lower is better)', wrong, offered => offered.length > 0);

    console.log(`\n### Labelled pairs of purchase-name-veto.fixture.json: offered\n\n| label | pairs | ${baseRef} | this checkout |\n|---|---|---|---|`);
    for (const label of Object.keys(fixture.labels).filter(l => l.startsWith('MUST') || l === 'MAIN_PARITY')) {
      const pairs = (fixture.pairs as any[]).filter(p => p.label === label);
      row(label, pairs.length, offers.map(offer => pairs.filter(({ bill, pack, maker, saved }) => offer(bill, [saved.name], pack, maker,
        { manufacturerName: saved.maker || '', type: saved.type || 'allopathy', packSizeLabel: saved.pack || '', dosageForm: saved.form ?? null, strength: saved.strength ?? null, aliases: saved.aliases || [] }).includes(saved.name)).length));
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

main();
