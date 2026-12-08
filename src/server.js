// Tiny HTTP wrapper around the pricing logic, with an in-memory store.
//
//   POST /offers                    {offer_id, seller_id, promotion_pct?, price}
//   POST /offers/:id/price-updates  {op_id, seller_id, channel, import_approved?, price}
//   GET  /offers/:id
//
// PriceChanged events are written to stdout as JSON lines (stand-in for the event bus).
import { createServer } from 'node:http';
import { applyPriceUpdate, createOfferState } from './pricing/index.js';

export function createApp({ publish = (e) => console.log(JSON.stringify(e)), clock = () => new Date() } = {}) {
  const offers = new Map();

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean);

    if (req.method === 'POST' && parts.length === 1 && parts[0] === 'offers') {
      const offer = await readJson(req);
      if (offers.has(offer.offer_id)) return send(res, 409, { error: 'offer exists' });
      offers.set(offer.offer_id, createOfferState(offer, { now: clock() }));
      return send(res, 201, view(offers.get(offer.offer_id)));
    }

    const state = parts[0] === 'offers' && parts[1] ? offers.get(parts[1]) : undefined;
    if (!state) return send(res, 404, { error: 'not found' });

    if (req.method === 'GET' && parts.length === 2) return send(res, 200, view(state));

    if (req.method === 'POST' && parts.length === 3 && parts[2] === 'price-updates') {
      const now = clock();
      const update = { ...(await readJson(req)), at: now.toISOString() };
      const { state: next, events, outcome, reason } = applyPriceUpdate(state, update, { now });
      offers.set(parts[1], next);
      events.forEach(publish);
      const status = outcome === 'rejected' ? 403 : outcome === 'invalid' ? 422 : 200;
      return send(res, status, { outcome, reason, offer: view(next) });
    }

    return send(res, 405, { error: 'method not allowed' });
  }

  return createServer((req, res) => {
    handle(req, res).catch((err) => send(res, 400, { error: err.message }));
  });
}

function view(state) {
  return { offer_id: state.offer.offer_id, seller_price: state.seller_price, effective_price: state.effective_price, updated_at: state.updated_at };
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return JSON.parse(body || '{}');
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT ?? 3000);
  createApp().listen(port, () => console.error(`pricing service listening on :${port}`));
}
