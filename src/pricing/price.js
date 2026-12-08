// A price is an integer amount in minor units plus an ISO 4217 currency code.
// Floats are never used for money.

const CURRENCY = /^[A-Z]{3}$/;

export function isValidPrice(price) {
  return (
    price !== null &&
    typeof price === 'object' &&
    Number.isSafeInteger(price.amount_minor) &&
    price.amount_minor > 0 &&
    typeof price.currency === 'string' &&
    CURRENCY.test(price.currency)
  );
}

export function samePrice(a, b) {
  return a.amount_minor === b.amount_minor && a.currency === b.currency;
}
