// Replay child process: loads the trusted adapter, builds a runner for one code directory and runs batches of
// cases sent by the parent over IPC. One child per side (baseline, head), so the two builds never share a heap.
//
// Plain JavaScript with Node built-ins only: it runs the same way from src/ (tests) and dist/ (published bin).
//
// Determinism per case: the clock is frozen at case.at (Date, Date.now, ctx.now), Math.random and ctx.random are
// seeded from case_id, and the parent starts this process with TZ=UTC and a fixed locale.
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const RealDate = globalThis.Date;
let frozenMs = 0;

class FrozenDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(frozenMs);
    else super(...args);
  }
  static now() {
    return frozenMs;
  }
}
globalThis.Date = FrozenDate;

/** mulberry32: small, fast, deterministic 32-bit generator returning numbers in [0, 1). */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seed derived from case_id: the first 32 bits of sha256(case_id). */
function seedFor(caseId) {
  return createHash('sha256').update(caseId, 'utf8').digest().readUInt32BE(0);
}

/** JSON with sorted object keys, used only to compare two outputs of the same build. */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : stableStringify(v))).join(',')}]`;
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined && typeof value[k] !== 'function')
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

const errorText = (e) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

let runner;
let repeats = 1;

async function runOnce(c, seed) {
  frozenMs = RealDate.parse(c.at);
  const random = mulberry32(seed);
  const globalRandom = mulberry32(seed ^ 0x9e3779b9);
  Math.random = globalRandom;
  const ctx = Object.freeze({ now: new FrozenDate(frozenMs), seed, random });
  const output = await runner.run(structuredClone(c.input), ctx);
  // Normalize to JSON: what the comparators see is exactly what survives serialization.
  const json = JSON.stringify(output === undefined ? null : output);
  return { json, stable: stableStringify(JSON.parse(json)) };
}

async function runCase(c) {
  const seed = seedFor(c.case_id);
  try {
    const first = await runOnce(c, seed);
    let stable = true;
    for (let i = 1; i < repeats; i++) {
      const again = await runOnce(c, seed);
      if (again.stable !== first.stable) stable = false;
    }
    return { ok: true, output: first.json, stable };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

// Messages are handled strictly one after another: the frozen clock and seeded Math.random are process-global.
let queue = Promise.resolve();
process.on('message', (msg) => {
  queue = queue.then(() => handle(msg));
});

async function handle(msg) {
  if (msg.type === 'init') {
    try {
      repeats = msg.repeats;
      const mod = await import(pathToFileURL(msg.adapterPath).href);
      const create = mod.createRunner ?? mod.default?.createRunner;
      if (typeof create !== 'function') throw new Error('the adapter does not export createRunner(codeDir)');
      runner = await create(msg.codeDir);
      if (!runner || typeof runner.run !== 'function') throw new Error('createRunner(codeDir) did not return { run }');
      process.send({ type: 'ready' });
    } catch (e) {
      process.send({ type: 'fatal', message: `adapter failed to load: ${errorText(e)}` });
    }
    return;
  }
  if (msg.type === 'batch') {
    const results = [];
    for (const c of msg.cases) results.push(await runCase(c));
    process.send({ type: 'result', id: msg.id, results });
  }
}

process.on('disconnect', () => process.exit(0));
