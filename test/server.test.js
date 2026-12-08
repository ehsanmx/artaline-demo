import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../src/server.js';

test('HTTP: create an offer, change its price, read it back', async () => {
  const published = [];
  const server = createApp({ publish: (e) => published.push(e), clock: () => new Date('2026-10-14T09:00:00Z') });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body) => fetch(base + path, { method: 'POST', body: JSON.stringify(body) });
  try {
    assert.equal((await post('/offers', { offer_id: 'off-1', seller_id: 'sel-1', price: { amount_minor: 1999, currency: 'EUR' } })).status, 201);
    const res = await post('/offers/off-1/price-updates', { op_id: 'op-1', seller_id: 'sel-1', channel: 'seller_api', price: { amount_minor: 8599, currency: 'PLN' } });
    assert.equal(res.status, 200);
    assert.equal(published.length, 1);
    const denied = await post('/offers/off-1/price-updates', { op_id: 'op-2', seller_id: 'sel-9', channel: 'seller_api', price: { amount_minor: 1, currency: 'PLN' } });
    assert.equal(denied.status, 403);
    const offer = await (await fetch(`${base}/offers/off-1`)).json();
    assert.deepEqual(offer.effective_price, { amount_minor: 8599, currency: 'PLN' });
  } finally {
    server.close();
  }
});
