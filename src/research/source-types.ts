import type {
  ResearchConnector,
  ResearchSourceType,
  SourceTypeDefinition
} from "./contracts.js";
import { sourceTypeDefinitionSchema } from "./contracts.js";

export const defaultSourceTypeDefinitions = [
  {
    sourceType: "sec-edgar",
    label: "SEC EDGAR",
    authorityTier: "tier-1-authoritative",
    defaultSourceClass: "regulatory-filing",
    supportsStructuredData: true,
    supportsDocuments: true,
    description:
      "SEC filing metadata, inline XBRL, company facts, and immutable filing documents."
  },
  {
    sourceType: "clinical-trials",
    label: "ClinicalTrials.gov",
    authorityTier: "tier-1-authoritative",
    defaultSourceClass: "government",
    supportsStructuredData: true,
    supportsDocuments: true,
    description:
      "Structured study registrations, status history, outcomes, sponsors, and attached study documents."
  },
  {
    sourceType: "fda",
    label: "FDA and openFDA",
    authorityTier: "tier-1-authoritative",
    defaultSourceClass: "government",
    supportsStructuredData: true,
    supportsDocuments: true,
    description:
      "FDA approvals, labels, reviews, product data, recalls, and regulatory databases."
  },
  {
    sourceType: "company-registry",
    label: "Company registry",
    authorityTier: "tier-1-authoritative",
    defaultSourceClass: "legal-record",
    supportsStructuredData: true,
    supportsDocuments: true,
    description:
      "Official company identity, ownership, filing history, and statutory account records."
  },
  {
    sourceType: "patent",
    label: "Patent registry",
    authorityTier: "tier-1-authoritative",
    defaultSourceClass: "government",
    supportsStructuredData: true,
    supportsDocuments: true,
    description:
      "Official patent applications, grants, assignments, classifications, citations, and prosecution records."
  },
  {
    sourceType: "scholarly",
    label: "Scholarly literature",
    authorityTier: "tier-2-primary",
    defaultSourceClass: "other",
    supportsStructuredData: true,
    supportsDocuments: true,
    description:
      "Bibliographic metadata and license-permitted scholarly abstracts or full text."
  },
  {
    sourceType: "web",
    label: "Web source",
    authorityTier: "tier-3-secondary",
    defaultSourceClass: "other",
    supportsStructuredData: false,
    supportsDocuments: true,
    description:
      "Public web pages whose authority and originating source must be assessed per document."
  },
  {
    sourceType: "document",
    label: "Provided document",
    authorityTier: "tier-3-secondary",
    defaultSourceClass: "other",
    supportsStructuredData: false,
    supportsDocuments: true,
    description:
      "Directly acquired HTTPS HTML, JSON, plain-text, or PDF documents."
  }
] as const satisfies readonly SourceTypeDefinition[];

export class SourceTypeRegistry {
  readonly #definitions = new Map<ResearchSourceType, SourceTypeDefinition>();

  public constructor(
    definitions: readonly SourceTypeDefinition[] = defaultSourceTypeDefinitions
  ) {
    for (const rawDefinition of definitions) {
      const definition = sourceTypeDefinitionSchema.parse(rawDefinition);

      if (this.#definitions.has(definition.sourceType)) {
        throw new Error(`Duplicate research source type: ${definition.sourceType}`);
      }

      this.#definitions.set(definition.sourceType, definition);
    }
  }

  public get(sourceType: ResearchSourceType): SourceTypeDefinition {
    const definition = this.#definitions.get(sourceType);

    if (definition === undefined) {
      throw new Error(`Unregistered research source type: ${sourceType}`);
    }

    return definition;
  }

  public has(sourceType: ResearchSourceType): boolean {
    return this.#definitions.has(sourceType);
  }

  public list(): readonly SourceTypeDefinition[] {
    return [...this.#definitions.values()].sort((left, right) =>
      left.sourceType.localeCompare(right.sourceType)
    );
  }
}

export class ResearchConnectorRegistry {
  readonly #connectors = new Map<string, ResearchConnector>();

  public constructor(
    connectors: readonly ResearchConnector[],
    sourceTypes: SourceTypeRegistry = new SourceTypeRegistry()
  ) {
    for (const connector of connectors) {
      if (!sourceTypes.has(connector.sourceType)) {
        throw new Error(
          `Connector ${connector.id} uses unregistered source type ${connector.sourceType}`
        );
      }

      if (this.#connectors.has(connector.id)) {
        throw new Error(`Duplicate research connector id: ${connector.id}`);
      }

      this.#connectors.set(connector.id, connector);
    }
  }

  public asMap(): ReadonlyMap<string, ResearchConnector> {
    return this.#connectors;
  }

  public get(connectorId: string): ResearchConnector {
    const connector = this.#connectors.get(connectorId);

    if (connector === undefined) {
      throw new Error(`Unregistered research connector: ${connectorId}`);
    }

    return connector;
  }

  public list(): readonly ResearchConnector[] {
    return [...this.#connectors.values()].sort((left, right) =>
      left.id.localeCompare(right.id)
    );
  }
}
