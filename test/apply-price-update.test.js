import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyPriceUpdate, computeEffectivePrice, createOfferState } from '../src/pricing/index.js';

const now = new Date('2026-10-14T09:00:00Z');
const offer = { offer_id: 'off-1', seller_id: 'sel-1', price: { amount_minor: 1999, currency: 'EUR' } };
const update = (op_id, amount_minor, currency, extra = {}) => ({
  op_id,
  at: '2026-10-14T09:00:00Z',
  seller_id: 'sel-1',
  channel: 'seller_api',
  price: { amount_minor, currency },
  ...extra,
});

test('a price change emits one PriceChanged with the new effective price', () => {
  const { state, events, outcome } = applyPriceUpdate(createOfferState(offer, { now }), update('op-1', 2499, 'EUR'), { now });
  assert.equal(outcome, 'applied');
  assert.deepEqual(state.effective_price, { amount_minor: 2499, currency: 'EUR' });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'PriceChanged');
  assert.equal(events[0].op_id, 'op-1');
});

test('an unchanged price emits no event', () => {
  const { state, events } = applyPriceUpdate(createOfferState(offer, { now }), update('op-1', 1999, 'EUR'), { now });
  assert.deepEqual(state.effective_price, { amount_minor: 1999, currency: 'EUR' });
  assert.deepEqual(events, []);
});

test('a currency switch is a price change', () => {
  const { state, events } = applyPriceUpdate(createOfferState(offer, { now }), update('op-1', 8599, 'PLN'), { now });
  assert.deepEqual(state.effective_price, { amount_minor: 8599, currency: 'PLN' });
  assert.equal(events.length, 1);
  assert.equal(events[0].currency, 'PLN');
});

test('a retried operation is applied once', () => {
  let s = createOfferState(offer, { now });
  s = applyPriceUpdate(s, update('op-1', 2499, 'EUR'), { now }).state;
  s = applyPriceUpdate(s, update('op-2', 2999, 'EUR'), { now }).state;
  const retry = applyPriceUpdate(s, update('op-1', 2499, 'EUR'), { now });
  assert.equal(retry.outcome, 'duplicate');
  assert.deepEqual(retry.events, []);
  assert.deepEqual(retry.state.effective_price, { amount_minor: 2999, currency: 'EUR' });
});

test('updates from another seller or an unapproved channel are rejected', () => {
  const s = createOfferState(offer, { now });
  for (const u of [
    update('op-1', 999, 'EUR', { seller_id: 'sel-2' }),
    update('op-2', 999, 'EUR', { channel: 'internal_job' }),
    update('op-3', 999, 'EUR', { channel: 'bulk_import' }),
  ]) {
    const r = applyPriceUpdate(s, u, { now });
    assert.equal(r.outcome, 'rejected');
    assert.deepEqual(r.events, []);
    assert.equal(r.state, s);
  }
  assert.equal(applyPriceUpdate(s, update('op-4', 999, 'EUR', { channel: 'bulk_import', import_approved: true }), { now }).outcome, 'applied');
});

test('invalid prices are rejected', () => {
  const s = createOfferState(offer, { now });
  assert.equal(applyPriceUpdate(s, update('op-1', 19.99, 'EUR'), { now }).outcome, 'invalid');
  assert.equal(applyPriceUpdate(s, update('op-2', 1999, 'eur'), { now }).outcome, 'invalid');
});

test('promotions round half up in integer minor units', () => {
  assert.deepEqual(computeEffectivePrice({ amount_minor: 1999, currency: 'EUR' }, { promotion_pct: 15 }), { amount_minor: 1699, currency: 'EUR' });
  assert.deepEqual(computeEffectivePrice({ amount_minor: 1001, currency: 'EUR' }, { promotion_pct: 50 }), { amount_minor: 501, currency: 'EUR' });
});

test('WI-128: an unchanged price skips the recompute but records the operation', () => {
  const s = createOfferState(offer, { now });
  const r = applyPriceUpdate(s, update('op-1', 1999, 'EUR'), { now });
  assert.equal(r.outcome, 'unchanged');
  assert.deepEqual(r.events, []);
  assert.deepEqual(r.state.effective_price, s.effective_price);
  assert.equal(applyPriceUpdate(r.state, update('op-1', 1999, 'EUR'), { now }).outcome, 'duplicate');
});

test('WI-128: a currency-only change is not skipped and emits PriceChanged', () => {
  const r = applyPriceUpdate(createOfferState(offer, { now }), update('op-1', 1999, 'PLN'), { now });
  assert.equal(r.outcome, 'applied');
  assert.deepEqual(r.state.effective_price, { amount_minor: 1999, currency: 'PLN' });
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].currency, 'PLN');
});
