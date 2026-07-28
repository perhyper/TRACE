import type {
  AnalysisRoute,
  ValuationOutput
} from "../../domain/schemas.js";
import type { EvidenceLedger } from "../../providers/evidence-bundle.js";
import { assetBasedPlugin } from "./asset-based.js";
import { biotechRnpvPlugin } from "./biotech-rnpv.js";
import type { RouteValuationPlugin } from "./contracts.js";
import { financialServicesPlugin } from "./financial-services.js";
import { generalPrivateCompanyPlugin } from "./general-private-company.js";
import { insufficientEvidencePlugin } from "./insufficient-evidence.js";
import { marketplacePlugin } from "./marketplace.js";
import { recentTransactionPlugin } from "./recent-transaction.js";
import { softwareSaasPlugin } from "./software-saas.js";

const routePlugins = {
  "financial-services": financialServicesPlugin,
  "software-saas": softwareSaasPlugin,
  marketplace: marketplacePlugin,
  "biotech-rnpv": biotechRnpvPlugin,
  "asset-based": assetBasedPlugin,
  "recent-transaction": recentTransactionPlugin,
  "general-private-company": generalPrivateCompanyPlugin,
  "insufficient-evidence": insufficientEvidencePlugin
} satisfies Record<AnalysisRoute, RouteValuationPlugin>;

export function routeValuationPlugin(
  route: AnalysisRoute
): RouteValuationPlugin {
  return routePlugins[route];
}

export function valueWithRoutePlugin(
  ledger: EvidenceLedger,
  route: AnalysisRoute
): ValuationOutput {
  return routeValuationPlugin(route).value(ledger);
}

export function registeredRoutePlugins(): readonly RouteValuationPlugin[] {
  return Object.values(routePlugins);
}
