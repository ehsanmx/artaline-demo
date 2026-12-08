// Effective price = the price a buyer pays for an offer.
//
// In production this is the expensive part of the pipeline: it loads the offer's active
// promotion and marketplace rules before resolving the price. Here the promotion is carried
// on the offer so the logic stays pure and replayable.

export function computeEffectivePrice(sellerPrice, offer) {
  const pct = offer.promotion_pct ?? 0;
  // Integer arithmetic, rounded half up to the nearest minor unit.
  const amount = Math.floor((sellerPrice.amount_minor * (100 - pct) + 50) / 100);
  return { amount_minor: Math.max(amount, 1), currency: sellerPrice.currency };
}
