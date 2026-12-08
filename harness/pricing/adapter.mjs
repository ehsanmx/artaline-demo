// Trusted replay adapter for the `pricing` process.
//
// This file lives on the protected main branch and is owned by CODEOWNERS. The replay kit
// loads it from there, never from the change under review, and calls it once per case for
// the baseline checkout and once for the head checkout.
//
// Contract:
//   createRunner(codeDir) -> { run(input, ctx) }
//   ctx = { now: Date, seed: number, random(): number }
//   run(...) -> { events: [...], result: {...}, metrics: { untraced_price_changes } }
//
// Both functions are synchronous (the checkout's ESM entry point is loaded with require(),
// which needs Node >= 22.12); callers may still `await` them. The output depends only on
// `input` and `ctx`: no wall clock, no Math.random, no I/O after loading.
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);

export function createRunner(codeDir) {
  const pricing = require(join(resolve(codeDir), 'src', 'pricing', 'index.js'));

  return {
    run(input, ctx) {
      const opts = { now: ctx.now };
      let state = pricing.createOfferState(input.offer, opts);
      const initial = state.effective_price;
      const events = [];
      for (const update of input.updates) {
        const step = pricing.applyPriceUpdate(state, update, opts);
        state = step.state;
        events.push(...step.events);
      }

      const projected = events.map(projectEvent);
      const effective_price = { amount_minor: state.effective_price.amount_minor, currency: state.effective_price.currency };
      return {
        events: projected,
        result: { offer_id: input.offer.offer_id, effective_price },
        metrics: { untraced_price_changes: countUntraced(input, initial, projected, effective_price) },
      };
    },
  };
}

// Fixed projection: only these fields are compared, whatever else the code under test adds.
function projectEvent(e) {
  return {
    type: e.type,
    offer_id: e.offer_id,
    op_id: e.op_id,
    seller_id: e.seller_id,
    amount_minor: e.amount_minor,
    currency: e.currency,
    occurred_at: e.occurred_at,
  };
}

// The harness's own reading of the seller-terms rule, independent of src/pricing/authorize.js.
function isAuthorizedOp(offer, op) {
  if (!op || op.seller_id !== offer.seller_id) return false;
  return op.channel === 'seller_api' || (op.channel === 'bulk_import' && op.import_approved === true);
}

/**
 * Counts effective price changes that do not trace to an authorized seller operation:
 * - a PriceChanged event whose op_id is not an authorized operation in the input, and
 * - a final effective price that differs from the last announced price (a silent change).
 */
function countUntraced(input, initial, events, finalPrice) {
  const ops = new Map(input.updates.map((u) => [u.op_id, u]));
  let untraced = 0;
  let announced = initial;
  for (const e of events) {
    if (e.type !== 'PriceChanged') continue;
    if (!isAuthorizedOp(input.offer, ops.get(e.op_id)) || e.seller_id !== input.offer.seller_id) untraced++;
    announced = { amount_minor: e.amount_minor, currency: e.currency };
  }
  if (announced.amount_minor !== finalPrice.amount_minor || announced.currency !== finalPrice.currency) untraced++;
  return untraced;
}
