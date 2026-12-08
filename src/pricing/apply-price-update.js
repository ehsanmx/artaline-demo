import { authorize } from './authorize.js';
import { computeEffectivePrice } from './effective-price.js';
import { isValidPrice, samePrice } from './price.js';

/**
 * Creates the pricing state for a new offer.
 * offer: { offer_id, seller_id, promotion_pct?, price: { amount_minor, currency } }
 */
export function createOfferState(offer, { now }) {
  if (!isValidPrice(offer.price)) throw new Error(`invalid initial price for ${offer.offer_id}`);
  return {
    offer: { offer_id: offer.offer_id, seller_id: offer.seller_id, promotion_pct: offer.promotion_pct ?? 0 },
    seller_price: { ...offer.price },
    effective_price: computeEffectivePrice(offer.price, offer),
    applied_op_ids: [],
    updated_at: now.toISOString(),
  };
}

/**
 * Applies one seller price update to an offer. Pure: the caller passes the clock.
 * update: { op_id, at, seller_id, channel, import_approved?, price: { amount_minor, currency } }
 * Returns { state, events, outcome } where outcome is applied | unchanged | duplicate | rejected | invalid.
 */
export function applyPriceUpdate(state, update, { now }) {
  // Retries carry the same op_id; an operation is applied at most once.
  if (state.applied_op_ids.includes(update.op_id)) return { state, events: [], outcome: 'duplicate' };

  const auth = authorize(state.offer, update);
  if (!auth.ok) return { state, events: [], outcome: 'rejected', reason: auth.reason };
  if (!isValidPrice(update.price)) return { state, events: [], outcome: 'invalid' };

  const applied_op_ids = [...state.applied_op_ids, update.op_id];

  // WI-128: most seller updates repeat the current price. Skip the expensive recompute
  // (and the republish) when the price did not change. Amount AND currency must match:
  // 1999 EUR -> 1999 PLN is a price change.
  if (samePrice(update.price, state.seller_price)) {
    return { state: { ...state, applied_op_ids, updated_at: now.toISOString() }, events: [], outcome: 'unchanged' };
  }

  // Recompute the effective price for every changed update.
  const effective_price = computeEffectivePrice(update.price, state.offer);
  const next = {
    ...state,
    seller_price: { ...update.price },
    effective_price,
    applied_op_ids,
    updated_at: now.toISOString(),
  };

  // PriceChanged is emitted only when the effective price (amount and currency) changes.
  const events = samePrice(effective_price, state.effective_price) ? [] : [priceChanged(state.offer, update, effective_price)];
  return { state: next, events, outcome: 'applied' };
}

function priceChanged(offer, update, price) {
  return {
    type: 'PriceChanged',
    offer_id: offer.offer_id,
    op_id: update.op_id,
    seller_id: update.seller_id,
    amount_minor: price.amount_minor,
    currency: price.currency,
    occurred_at: update.at,
  };
}
