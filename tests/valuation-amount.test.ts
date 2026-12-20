import { describe, expect, it } from "vitest";
import { exactValuationAmount } from "../src/domain/valuation-amount.js";


describe("valuation amount binding", () => {
  it.each([
    ["Raised $45M at a $300M valuation", 300, "USD", "millions"],
    ["At a $2.25B post-money valuation the company sold $100M of stock", 2.25, "USD", "billions"],
    ["Valuation rose from £1.2bn to £2.3bn", 2.3, "GBP", "billions"],
    ["A valuation of EUR 1,250 million followed the round", 1250, "EUR", "millions"],
    ["The issuer was valued at 15 million USD", 15, "USD", "millions"],
    ["Raised USD 25 million at a USD 75 million pre-money valuation", 75, "USD", "millions"]
  ] as const)("matches the designated amount in %s", (text, amount, currency, scale) => {
    expect(exactValuationAmount(text)).toEqual({ amount, currency, scale });
  });

  it.each([
    "Valuation doubled after raising $10M", "Raised $40M at an undisclosed valuation",
    "$500M-plus valuation", "A valuation of $2B+", "Valued at over $3 billion",
    "A valuation of $2B to $3B", "A $2B–$3B valuation", "An approximately $40M valuation",
    "A $35M valuation cap", "The valuation was $9.50 per share", "A CAD$350M valuation",
    "$15M pre-money valuation and $18M post-money valuation", "Valuation was not disclosed after a $50M round"
  ])("withholds exact valuation for %s", (text) => {
    expect(exactValuationAmount(text)).toBeUndefined();
  });
});
