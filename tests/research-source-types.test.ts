import { describe, expect, it } from "vitest";

import type { ResearchConnector } from "../src/research/contracts.js";
import {
  defaultSourceTypeDefinitions,
  ResearchConnectorRegistry,
  SourceTypeRegistry
} from "../src/research/source-types.js";

describe("research source-type registries", () => {
  it("registers the authoritative and document source families needed by route research", () => {
    const registry = new SourceTypeRegistry();

    expect(registry.list().map((definition) => definition.sourceType)).toEqual([
      "clinical-trials",
      "company-registry",
      "document",
      "fda",
      "patent",
      "scholarly",
      "sec-edgar",
      "web"
    ]);
    expect(registry.get("sec-edgar")).toEqual(
      expect.objectContaining({
        authorityTier: "tier-1-authoritative",
        supportsStructuredData: true,
        supportsDocuments: true
      })
    );
    expect(registry.get("web").authorityTier).toBe("tier-3-secondary");
  });

  it("rejects duplicate source types", () => {
    expect(
      () =>
        new SourceTypeRegistry([
          defaultSourceTypeDefinitions[0],
          defaultSourceTypeDefinitions[0]
        ])
    ).toThrow("Duplicate research source type");
  });

  it("checks connector source types and ids at registration time", () => {
    const connector = {
      id: "mock-sec",
      sourceType: "sec-edgar",
      execute: () => Promise.reject(new Error("not executed"))
    } satisfies ResearchConnector;
    const registry = new ResearchConnectorRegistry([connector]);

    expect(registry.get("mock-sec")).toBe(connector);
    expect(() => new ResearchConnectorRegistry([connector, connector])).toThrow(
      "Duplicate research connector id"
    );
  });
});
