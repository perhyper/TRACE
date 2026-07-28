import type { RouteValuationPlugin } from "./contracts.js";
import { valueFromRecentSecondaryTransaction } from "../valuation.js";

export const recentTransactionPlugin: RouteValuationPlugin = {
  route: "recent-transaction",
  requiredFacts: [
    {
      key: "recent-secondary-transaction",
      description:
        "Measurement-date-eligible transaction date, type, currency, and disclosed headline value.",
      requiredFor: ["headline-valuation"]
    },
    {
      key: "security-rights-and-cap-table",
      description:
        "Share rights, preferences, dilution, and cap-table facts for security-level value.",
      requiredFor: ["security-level-fair-value"]
    }
  ],
  alternativeMetrics: [
    "A primary or mixed transaction may be retained as context but is not silently treated as a secondary calibration.",
    "Sector-specific valuation plugins may use a transaction only as a calibration overlay."
  ],
  value: (ledger) => valueFromRecentSecondaryTransaction(ledger, "recent-transaction")
};
