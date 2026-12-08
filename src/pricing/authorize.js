// Seller authorization: only the offer's own seller may change its price, through the
// seller API or an approved bulk import. Everything else is rejected.

export function authorize(offer, update) {
  if (update.seller_id !== offer.seller_id) return { ok: false, reason: 'seller_mismatch' };
  if (update.channel === 'seller_api') return { ok: true };
  if (update.channel === 'bulk_import') {
    return update.import_approved === true ? { ok: true } : { ok: false, reason: 'bulk_import_not_approved' };
  }
  return { ok: false, reason: 'channel_not_authorized' };
}
