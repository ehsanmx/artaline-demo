#!/usr/bin/env node
// Seeded, deterministic generator for datasets/pricing-updates-2026-10.
//
//   node scripts/generate-dataset.mjs           write manifest.json and cases.jsonl
//   node scripts/generate-dataset.mjs --check   regenerate in memory and compare with the committed files
//
// All data is synthetic (fictional Acme Marketplace offers and sellers). Each case is one
// offer plus a sequence of seller price updates. The mix:
//   normal        price changes, some with a currency switch (amount changes too)
//   unchanged     repeats of the current price between changes
//   retry         an earlier operation resent with the same op_id
//   unauthorized  attempts from another seller, an internal job or an unapproved bulk import
//   currency_only exactly 3 cases with an authorized change of currency only (same amount)
//
// The generator checks its own output with a small reference model (independent of src/):
// exactly 3 cases contain an authorized currency-only change, and in each of them a later
// authorized update changes the amount, so an amount-only "unchanged" check loses one
// PriceChanged event but still ends at the same effective price.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'datasets', 'pricing-updates-2026-10');
const SEED = 20261031;
const CASE_COUNT = 12000;
const CURRENCY_ONLY_CASES = 3;
const MONTH_START = Date.parse('2026-10-01T00:00:00Z');
const MONTH_SECONDS = 31 * 24 * 3600;

// Approximate cross rates used only to make currency switches look plausible.
const RATE_TO_EUR = { EUR: 1, PLN: 0.233, CZK: 0.0398, CHF: 1.06 };
const CURRENCIES = Object.keys(RATE_TO_EUR);

// mulberry32: tiny seeded PRNG.
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = prng(SEED);
const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const chance = (p) => rand() < p;
const pad = (n, w) => String(n).padStart(w, '0');

function charmPrice(amount) {
  // Round to a "...99" price, at least 99 minor units.
  return Math.max(99, Math.round(amount / 100) * 100 - 1);
}

function changedAmount(amount) {
  const factor = 1 + (chance(0.5) ? 1 : -1) * int(2, 30) / 100;
  let next = charmPrice(amount * factor);
  if (next === amount) next = amount + 100;
  return next;
}

function convert(price, currency) {
  let amount = charmPrice((price.amount_minor * RATE_TO_EUR[price.currency]) / RATE_TO_EUR[currency]);
  if (amount === price.amount_minor) amount += 100; // a currency switch in normal cases always changes the amount
  return { amount_minor: amount, currency };
}

function makeCase(index, kind) {
  const n = index + 1;
  const offer_id = `off-${pad(n, 6)}`;
  const seller_id = `sel-${pad(int(1, 2400), 4)}`;
  const currency = pick(CURRENCIES);
  const offer = {
    offer_id,
    seller_id,
    promotion_pct: chance(0.25) ? pick([5, 10, 15, 20, 25, 30]) : 0,
    price: { amount_minor: charmPrice(int(500, 250000)), currency },
  };

  let t = MONTH_START + int(0, MONTH_SECONDS - 7 * 24 * 3600) * 1000;
  let seq = 0;
  let current = { ...offer.price };
  const updates = [];
  const nextAt = () => {
    t += int(5, 6 * 3600) * 1000;
    return new Date(t).toISOString().replace('.000Z', 'Z');
  };
  const authorized = (price) => {
    const channel = chance(0.85) ? 'seller_api' : 'bulk_import';
    const u = { op_id: `op-${pad(n, 6)}-${++seq}`, at: nextAt(), seller_id, channel, price };
    if (channel === 'bulk_import') u.import_approved = true;
    updates.push(u);
    current = { ...price };
    return u;
  };
  const change = () => {
    if (chance(0.12)) return authorized(convert(current, pick(CURRENCIES.filter((c) => c !== current.currency))));
    return authorized({ amount_minor: changedAmount(current.amount_minor), currency: current.currency });
  };
  const repeat = () => authorized({ ...current });
  const retry = () => {
    const earlier = pick(updates);
    updates.push({ ...earlier, price: { ...earlier.price }, at: nextAt() });
  };
  const unauthorized = () => {
    const kindOf = pick(['other_seller', 'internal_job', 'unapproved_import']);
    const u = {
      op_id: `op-${pad(n, 6)}-${++seq}`,
      at: nextAt(),
      seller_id: kindOf === 'other_seller' ? `sel-${pad(int(2401, 2600), 4)}` : seller_id,
      channel: kindOf === 'internal_job' ? 'internal_job' : kindOf === 'unapproved_import' ? 'bulk_import' : 'seller_api',
      // Includes some same-amount, other-currency attempts: they must be rejected, not skipped.
      price: chance(0.2)
        ? { amount_minor: current.amount_minor, currency: pick(CURRENCIES.filter((c) => c !== current.currency)) }
        : { amount_minor: changedAmount(current.amount_minor), currency: current.currency },
    };
    if (kindOf === 'unapproved_import') u.import_approved = false;
    updates.push(u);
  };

  switch (kind) {
    case 'normal':
      for (let i = int(1, 4); i > 0; i--) change();
      break;
    case 'unchanged':
      change();
      for (let i = int(1, 3); i > 0; i--) repeat();
      if (chance(0.6)) change();
      if (chance(0.5)) repeat();
      break;
    case 'retry':
      change();
      if (chance(0.5)) retry();
      change();
      retry();
      if (chance(0.3)) change();
      break;
    case 'unauthorized':
      if (chance(0.5)) change();
      unauthorized();
      if (chance(0.4)) unauthorized();
      if (chance(0.5)) change();
      break;
    case 'currency_only': {
      // The WI-128 edge case: e.g. 1999 EUR -> 1999 PLN, a duplicate of it, then a real change.
      offer.price.amount_minor = 1999;
      current = { ...offer.price };
      const other = pick(CURRENCIES.filter((c) => c !== current.currency));
      authorized({ amount_minor: current.amount_minor, currency: other });
      repeat();
      authorized({ amount_minor: changedAmount(current.amount_minor), currency: other });
      break;
    }
    default:
      throw new Error(`unknown kind ${kind}`);
  }

  return { case_id: `pu-${pad(n, 6)}`, at: nextAt(), input: { offer, updates } };
}

// Case kinds: 3 currency-only cases at fixed, spread-out positions; the rest drawn by weight.
const CURRENCY_ONLY_AT = new Set([1287, 5419, 10342]);
function kindFor(index) {
  if (CURRENCY_ONLY_AT.has(index)) return 'currency_only';
  const r = rand();
  return r < 0.5 ? 'normal' : r < 0.75 ? 'unchanged' : r < 0.875 ? 'retry' : 'unauthorized';
}

// Reference model used only to check the generated data (not the code under test).
function referenceRun(input, compareCurrency) {
  const { offer } = input;
  const ok = (u) => u.seller_id === offer.seller_id && (u.channel === 'seller_api' || (u.channel === 'bulk_import' && u.import_approved === true));
  const eff = (p) => ({ amount_minor: Math.max(Math.floor((p.amount_minor * (100 - offer.promotion_pct) + 50) / 100), 1), currency: p.currency });
  const same = (a, b) => a.amount_minor === b.amount_minor && a.currency === b.currency;
  let seller = offer.price;
  let effective = eff(seller);
  const applied = new Set();
  const events = [];
  let currencyOnly = 0;
  for (const u of input.updates) {
    if (applied.has(u.op_id) || !ok(u)) continue;
    applied.add(u.op_id);
    if (u.price.amount_minor === seller.amount_minor && u.price.currency !== seller.currency) currencyOnly++;
    const unchanged = compareCurrency ? same(u.price, seller) : u.price.amount_minor === seller.amount_minor;
    if (unchanged) continue;
    seller = u.price;
    const next = eff(seller);
    if (!same(next, effective)) events.push(`${u.op_id}:${next.amount_minor}${next.currency}`);
    effective = next;
  }
  return { events, effective, currencyOnly };
}

function generate() {
  const lines = [];
  const kinds = {};
  const lossy = [];
  for (let i = 0; i < CASE_COUNT; i++) {
    const kind = kindFor(i);
    kinds[kind] = (kinds[kind] ?? 0) + 1;
    const c = makeCase(i, kind);
    const exact = referenceRun(c.input, true);
    const amountOnly = referenceRun(c.input, false);
    if (exact.currencyOnly > 0) lossy.push({ case_id: c.case_id, kind, count: exact.currencyOnly });
    if (exact.events.length !== amountOnly.events.length) {
      if (kind !== 'currency_only' || amountOnly.events.length !== exact.events.length - 1) throw new Error(`${c.case_id}: unexpected event loss`);
    }
    if (exact.effective.amount_minor !== amountOnly.effective.amount_minor || exact.effective.currency !== amountOnly.effective.currency) {
      throw new Error(`${c.case_id}: an amount-only check would change the final effective price`);
    }
    lines.push(JSON.stringify(c));
  }
  if (lossy.length !== CURRENCY_ONLY_CASES || lossy.some((l) => l.kind !== 'currency_only' || l.count !== 1)) {
    throw new Error(`expected exactly ${CURRENCY_ONLY_CASES} currency-only cases, got ${JSON.stringify(lossy)}`);
  }
  const cases = lines.join('\n') + '\n';
  const manifest = {
    schema: 'arta.dataset/v1',
    id: 'pricing-updates-2026-10',
    classification: 'synthetic',
    description: `${CASE_COUNT.toLocaleString('en-US')} synthetic offer price-update sequences (Acme Marketplace, October 2026) incl. unchanged repeats, retries, unauthorized attempts and ${CURRENCY_ONLY_CASES} currency-only changes. Generated by scripts/generate-dataset.mjs with seed ${SEED}.`,
    case_count: CASE_COUNT,
    files: [{ path: 'cases.jsonl', digest: 'sha256:' + createHash('sha256').update(cases).digest('hex') }],
  };
  return { cases, manifest, kinds, lossy };
}

// RFC 8785 canonical JSON for strings, integers, arrays and objects.
function canonicalize(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalize).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalize(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
const datasetDigest = (manifest) => 'sha256:' + createHash('sha256').update(canonicalize(manifest)).digest('hex');

const { cases, manifest, kinds, lossy } = generate();
const manifestText = JSON.stringify(manifest, null, 2) + '\n';

if (process.argv.includes('--check')) {
  const same = readFileSync(join(OUT, 'cases.jsonl'), 'utf8') === cases && readFileSync(join(OUT, 'manifest.json'), 'utf8') === manifestText;
  console.log(same ? 'dataset is up to date' : 'dataset differs from generator output');
  process.exit(same ? 0 : 1);
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'cases.jsonl'), cases);
writeFileSync(join(OUT, 'manifest.json'), manifestText);
console.log(`wrote ${CASE_COUNT} cases to ${OUT}`);
console.log(`kinds: ${JSON.stringify(kinds)}`);
console.log(`currency-only cases: ${lossy.map((l) => l.case_id).join(', ')}`);
console.log(`cases.jsonl ${manifest.files[0].digest}`);
console.log(`dataset digest ${datasetDigest(manifest)}`);
