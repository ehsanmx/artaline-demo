# Pricing replay harness

`adapter.mjs` is the trusted adapter the Artaline replay kit (`arta-replay`) uses for the
`pricing` process. It loads `src/pricing/index.js` from a given checkout directory, feeds it
one dataset case (an offer plus a sequence of seller price updates) and returns:

```json
{
  "events": [{ "type": "PriceChanged", "offer_id": "off-000123", "op_id": "...", "seller_id": "...", "amount_minor": 1999, "currency": "PLN", "occurred_at": "..." }],
  "result": { "offer_id": "off-000123", "effective_price": { "amount_minor": 1999, "currency": "PLN" } },
  "metrics": { "untraced_price_changes": 0 }
}
```

The evaluations in `arta/evaluations/` pin this directory by commit (`harness.ref`). Changes
here go through CODEOWNERS review and must not be part of an agent's change.
