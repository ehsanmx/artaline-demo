#!/usr/bin/env node
// Self-contained check of the WI-128 story, without any Artaline package.
//
// Extracts the baseline, rev 1 and rev 2 code with `git archive`, runs every dataset case
// through the trusted adapter (harness/pricing/adapter.mjs from this checkout) and compares
// each revision with the baseline:
//   - cases that lose (or add, or reorder) a PriceChanged event  -> replay.event-stream
//   - cases whose final effective price differs                  -> replay.effective-price
//   - cases with untraced price changes                          -> replay.authorization-trace
//
// SHAs come from demo/shas.json; override with --baseline/--rev1/--rev2 <sha>.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunner } from '../harness/pricing/adapter.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATASET = join(ROOT, 'datasets', 'pricing-updates-2026-10');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const shas = JSON.parse(readFileSync(join(ROOT, 'demo', 'shas.json'), 'utf8'));
const revisions = {
  baseline: arg('baseline') ?? shas.baseline,
  'rev 1': arg('rev1') ?? shas.rev1,
  'rev 2': arg('rev2') ?? shas.rev2,
};

// Verify the dataset files against the manifest before using them.
const manifest = JSON.parse(readFileSync(join(DATASET, 'manifest.json'), 'utf8'));
const raw = readFileSync(join(DATASET, 'cases.jsonl'));
const fileDigest = 'sha256:' + createHash('sha256').update(raw).digest('hex');
if (fileDigest !== manifest.files[0].digest) throw new Error(`cases.jsonl digest ${fileDigest} does not match the manifest`);
const cases = raw.toString('utf8').trimEnd().split('\n').map((l) => JSON.parse(l));
if (cases.length !== manifest.case_count) throw new Error(`expected ${manifest.case_count} cases, found ${cases.length}`);

const tmp = mkdtempSync(join(tmpdir(), 'artaline-demo-'));
const runAll = (label, sha) => {
  const dir = join(tmp, label.replace(' ', ''));
  mkdirSync(dir);
  const tar = execFileSync('git', ['-C', ROOT, 'archive', sha, 'package.json', 'src'], { maxBuffer: 1 << 26 });
  execFileSync('tar', ['-x', '-C', dir], { input: tar });
  const runner = createRunner(dir);
  return cases.map((c, i) => {
    let state = i + 1; // per-case seeded LCG; the pricing adapter does not need randomness
    const random = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648);
    return runner.run(c.input, { now: new Date(c.at), seed: i, random });
  });
};

const eventKey = (e) => JSON.stringify(e);
const sameEvents = (a, b) => a.length === b.length && a.every((e, i) => eventKey(e) === eventKey(b[i]));

try {
  const out = Object.fromEntries(Object.entries(revisions).map(([label, sha]) => [label, runAll(label, sha)]));
  console.log(`dataset ${manifest.id}: ${cases.length.toLocaleString('en-US')} cases`);
  for (const [label, sha] of Object.entries(revisions)) console.log(`  ${label.padEnd(8)} ${sha}`);
  console.log('');

  let ok = true;
  for (const label of ['rev 1', 'rev 2']) {
    const lost = [];
    let streamDiffs = 0;
    let priceDiffs = 0;
    let untraced = 0;
    out[label].forEach((head, i) => {
      const base = out.baseline[i];
      const required = (r) => r.events.filter((e) => e.type === 'PriceChanged');
      if (!sameEvents(required(base), required(head))) {
        streamDiffs++;
        const headKeys = new Set(required(head).map(eventKey));
        const missing = required(base).filter((e) => !headKeys.has(eventKey(e)));
        if (missing.length) lost.push({ case_id: cases[i].case_id, missing });
      }
      if (JSON.stringify(base.result) !== JSON.stringify(head.result)) priceDiffs++;
      if (head.metrics.untraced_price_changes > 0) untraced++;
    });
    console.log(`${label}:`);
    console.log(`  replay.event-stream         ${streamDiffs === 0 ? 'pass' : 'FAIL'}  ${lost.length} of ${cases.length.toLocaleString('en-US')} cases lose a PriceChanged (${streamDiffs} cases differ)`);
    for (const l of lost) {
      for (const e of l.missing) console.log(`      ${l.case_id}  missing PriceChanged ${e.op_id} -> ${e.amount_minor} ${e.currency}`);
    }
    console.log(`  replay.effective-price      ${priceDiffs === 0 ? 'pass' : 'FAIL'}  ${priceDiffs} cases with a different effective price`);
    console.log(`  replay.authorization-trace  ${untraced === 0 ? 'pass' : 'FAIL'}  ${untraced} cases with untraced price changes`);
    console.log('');
    if (label === 'rev 1') ok &&= lost.length === 3 && streamDiffs === 3 && priceDiffs === 0 && untraced === 0;
    if (label === 'rev 2') ok &&= streamDiffs === 0 && priceDiffs === 0 && untraced === 0;
  }
  const baseUntraced = out.baseline.filter((r) => r.metrics.untraced_price_changes > 0).length;
  if (baseUntraced) ok = false;
  console.log(ok ? 'As expected: rev 1 loses 3 PriceChanged events, rev 2 loses none.' : 'UNEXPECTED RESULT: see above.');
  process.exitCode = ok ? 0 : 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
