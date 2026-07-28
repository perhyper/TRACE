import { isIP } from "node:net";

import { z } from "zod";

export const braveWebSearchEndpoint =
  "https://api.search.brave.com/res/v1/web/search";

export type BraveSafeSearch = "strict" | "moderate";

export interface BraveWebSearchOptions {
  /**
   * Supplied explicitly by the caller. An application may resolve an
   * environment variable before calling this provider, but the provider never
   * reads process.env itself.
   */
  readonly apiKey: string;
  readonly query: string;
  readonly count?: number;
  readonly safesearch?: BraveSafeSearch;
  readonly searchLanguage?: string;
  readonly fetchImplementation?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly signal?: AbortSignal;
  readonly now?: () => Date;
}

/**
 * Search-result text is discovery metadata only. It must not be copied into an
 * evidence ledger; the URL must first be reacquired by TRACE's pinned document
 * provider and independently extracted with cutoff provenance.
 */
export interface BraveWebDiscoveryItem {
  readonly rank: number;
  readonly title: string;
  readonly url: string;
  readonly discoverySnippet: string;
}

export interface BraveWebSearchResponse {
  readonly provider: "brave-web-search";
  readonly kind: "discovery-metadata";
  readonly endpoint: typeof braveWebSearchEndpoint;
  readonly query: string;
  readonly safesearch: BraveSafeSearch;
  readonly searchLanguage?: string;
  readonly requestedCount: number;
  readonly retrievedAt: string;
  readonly retrievalPolicy: "revalidate-with-pinned-document-provider";
  readonly results: readonly BraveWebDiscoveryItem[];
}

export type BraveSearchProviderErrorCode =
  | "invalid-api-key"
  | "invalid-query"
  | "invalid-count"
  | "invalid-safesearch"
  | "invalid-search-language"
  | "invalid-timeout"
  | "invalid-size-limit"
  | "request-aborted"
  | "request-timeout"
  | "network-error"
  | "http-status"
  | "unexpected-content-type"
  | "response-too-large"
  | "response-read-error"
  | "invalid-json"
  | "unexpected-response-schema";

export class BraveSearchProviderError extends Error {
  public readonly code: BraveSearchProviderErrorCode;
  public readonly status: number | undefined;
  public readonly retryable: boolean;

  public constructor(
    code: BraveSearchProviderErrorCode,
    message: string,
    options: {
      readonly status?: number;
      readonly retryable?: boolean;
      readonly cause?: unknown;
    } = {}
  ) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause }
    );
    this.name = "BraveSearchProviderError";
    this.code = code;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
  }
}

const braveWebResultSchema = z
  .object({
    title: z.string().trim().min(1).max(2_000),
    url: z.url().trim().min(1).max(8_192),
    description: z.string().max(20_000).optional().default("")
  })
  .loose();

const braveWebResponseSchema = z
  .object({
    web: z
      .object({
        results: z.array(braveWebResultSchema).max(100).default([])
      })
      .loose()
      .nullable()
      .optional()
  })
  .loose();

const defaultCount = 10;
const defaultTimeoutMs = 10_000;
const defaultMaxResponseBytes = 2 * 1024 * 1024;
const maximumTimeoutMs = 120_000;
const maximumResponseBytes = 20 * 1024 * 1024;
const maximumQueryCharacters = 400;
const maximumQueryWords = 50;
const blockedHostnameSuffixes = [
  ".home.arpa",
  ".internal",
  ".invalid",
  ".local",
  ".localhost",
  ".onion",
  ".test"
] as const;

class ResponseTooLargeError extends Error {
  public constructor() {
    super("Brave Search response exceeded the configured byte limit.");
    this.name = "ResponseTooLargeError";
  }
}

export async function searchBraveWeb(
  options: BraveWebSearchOptions
): Promise<BraveWebSearchResponse> {
  const apiKey = validateApiKey(options.apiKey);
  const query = validateQuery(options.query);
  const count = validateCount(options.count ?? defaultCount);
  const safesearch = validateSafeSearch(options.safesearch ?? "strict");
  const searchLanguage = validateSearchLanguage(options.searchLanguage);
  const timeoutMs = validatePositiveInteger(
    options.timeoutMs ?? defaultTimeoutMs,
    maximumTimeoutMs,
    "invalid-timeout",
    "Brave Search timeout"
  );
  const maxResponseBytes = validatePositiveInteger(
    options.maxResponseBytes ?? defaultMaxResponseBytes,
    maximumResponseBytes,
    "invalid-size-limit",
    "Brave Search response-size limit"
  );

  if (isAborted(options.signal)) {
    throw new BraveSearchProviderError(
      "request-aborted",
      "Brave Search was cancelled before the request began."
    );
  }

  const requestUrl = new URL(braveWebSearchEndpoint);
  requestUrl.searchParams.set("q", query);
  requestUrl.searchParams.set("count", String(count));
  requestUrl.searchParams.set("safesearch", safesearch);
  requestUrl.searchParams.set("result_filter", "web");
  requestUrl.searchParams.set("text_decorations", "false");

  if (searchLanguage !== undefined) {
    requestUrl.searchParams.set("search_lang", searchLanguage);
  }

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal =
    options.signal === undefined
      ? timeoutSignal
      : AbortSignal.any([options.signal, timeoutSignal]);
  const fetchImplementation = options.fetchImplementation ?? fetch;
  let response: Response;

  try {
    response = await fetchImplementation(requestUrl, {
      method: "GET",
      redirect: "error",
      signal,
      headers: {
        accept: "application/json",
        "X-Subscription-Token": apiKey
      }
    });
  } catch {
    if (isAborted(options.signal)) {
      throw new BraveSearchProviderError(
        "request-aborted",
        "Brave Search was cancelled."
      );
    }

    if (timeoutSignal.aborted) {
      throw new BraveSearchProviderError(
        "request-timeout",
        `Brave Search exceeded the ${String(timeoutMs)} ms timeout.`,
        {
          retryable: true
        }
      );
    }

    throw new BraveSearchProviderError(
      "network-error",
      "Brave Search request failed.",
      {
        retryable: true
      }
    );
  }

  if (!response.ok) {
    await cancelResponseBody(response);
    throw new BraveSearchProviderError(
      "http-status",
      `Brave Search returned HTTP ${String(response.status)}.`,
      {
        status: response.status,
        retryable:
          response.status === 408 ||
          response.status === 425 ||
          response.status === 429 ||
          response.status >= 500
      }
    );
  }

  const mediaType = normalizedMediaType(
    response.headers.get("content-type")
  );

  if (
    mediaType !== "application/json" &&
    !mediaType.endsWith("+json")
  ) {
    await cancelResponseBody(response);
    throw new BraveSearchProviderError(
      "unexpected-content-type",
      "Brave Search did not return a JSON response."
    );
  }

  const declaredBytes = parseContentLength(
    response.headers.get("content-length")
  );

  if (
    declaredBytes !== undefined &&
    declaredBytes > maxResponseBytes
  ) {
    await cancelResponseBody(response);
    throw new BraveSearchProviderError(
      "response-too-large",
      `Brave Search response exceeded the ${String(maxResponseBytes)} byte limit.`
    );
  }

  let body: Uint8Array;

  try {
    body = await readBoundedBody(response, maxResponseBytes);
  } catch (error) {
    if (error instanceof ResponseTooLargeError) {
      throw new BraveSearchProviderError(
        "response-too-large",
        `Brave Search response exceeded the ${String(maxResponseBytes)} byte limit.`,
        { cause: error }
      );
    }

    if (isAborted(options.signal)) {
      throw new BraveSearchProviderError(
        "request-aborted",
        "Brave Search was cancelled while reading the response.",
        { cause: error }
      );
    }

    if (timeoutSignal.aborted) {
      throw new BraveSearchProviderError(
        "request-timeout",
        `Brave Search exceeded the ${String(timeoutMs)} ms timeout.`,
        {
          retryable: true,
          cause: error
        }
      );
    }

    throw new BraveSearchProviderError(
      "response-read-error",
      "Brave Search response could not be read.",
      {
        retryable: true,
        cause: error
      }
    );
  }

  let decoded: unknown;

  try {
    const jsonText = new TextDecoder("utf-8", { fatal: true }).decode(body);
    decoded = JSON.parse(jsonText);
  } catch (error) {
    throw new BraveSearchProviderError(
      "invalid-json",
      "Brave Search returned invalid UTF-8 JSON.",
      { cause: error }
    );
  }

  const parsedResponse = braveWebResponseSchema.safeParse(decoded);

  if (!parsedResponse.success) {
    throw new BraveSearchProviderError(
      "unexpected-response-schema",
      "Brave Search response did not match the expected web-results schema.",
      { cause: parsedResponse.error }
    );
  }

  const results = deduplicateDiscoveryResults(
    parsedResponse.data.web?.results ?? [],
    count
  );
  const retrievedAt = options.now?.() ?? new Date();

  if (!Number.isFinite(retrievedAt.getTime())) {
    throw new BraveSearchProviderError(
      "unexpected-response-schema",
      "Brave Search retrieval clock returned an invalid date."
    );
  }

  return {
    provider: "brave-web-search",
    kind: "discovery-metadata",
    endpoint: braveWebSearchEndpoint,
    query,
    safesearch,
    ...(searchLanguage === undefined ? {} : { searchLanguage }),
    requestedCount: count,
    retrievedAt: retrievedAt.toISOString(),
    retrievalPolicy: "revalidate-with-pinned-document-provider",
    results
  };
}

function validateApiKey(value: string): string {
  const apiKey = value.trim();

  if (
    apiKey !== value ||
    apiKey.length === 0 ||
    apiKey.length > 4_096 ||
    Array.from(apiKey).some((character) => {
      const codePoint = character.codePointAt(0);

      return (
        /\s/u.test(character) ||
        codePoint === undefined ||
        codePoint <= 0x1f ||
        codePoint === 0x7f
      );
    })
  ) {
    throw new BraveSearchProviderError(
      "invalid-api-key",
      "A non-empty Brave Search API key must be supplied by the caller."
    );
  }

  return apiKey;
}

function validateQuery(value: string): string {
  const query = value.trim();
  const characterCount = Array.from(query).length;
  const wordCount =
    query.length === 0 ? 0 : query.split(/\s+/u).length;

  if (
    characterCount === 0 ||
    characterCount > maximumQueryCharacters ||
    wordCount > maximumQueryWords
  ) {
    throw new BraveSearchProviderError(
      "invalid-query",
      `Brave Search query must contain at most ${String(maximumQueryCharacters)} characters and ${String(maximumQueryWords)} whitespace-delimited words.`
    );
  }

  return query;
}

function validateCount(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 20) {
    throw new BraveSearchProviderError(
      "invalid-count",
      "Brave Search count must be an integer between 1 and 20."
    );
  }

  return value;
}

function validateSafeSearch(value: string): BraveSafeSearch {
  if (value !== "strict" && value !== "moderate") {
    throw new BraveSearchProviderError(
      "invalid-safesearch",
      "Brave Search safesearch must be strict or moderate."
    );
  }

  return value;
}

function validateSearchLanguage(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  const searchLanguage = value.trim();

  if (!/^[a-z]{2,8}(?:-[a-z]{2,8})?$/u.test(searchLanguage)) {
    throw new BraveSearchProviderError(
      "invalid-search-language",
      "Brave Search language must be a lowercase language code such as en, ko, pt-br, or zh-hans."
    );
  }

  return searchLanguage;
}

function validatePositiveInteger(
  value: number,
  maximum: number,
  code: "invalid-timeout" | "invalid-size-limit",
  label: string
): number {
  if (
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > maximum
  ) {
    throw new BraveSearchProviderError(
      code,
      `${label} must be a positive integer no greater than ${String(maximum)}.`
    );
  }

  return value;
}

function normalizedMediaType(value: string | null): string {
  return value?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function parseContentLength(value: string | null): number | undefined {
  if (value === null || !/^\d+$/u.test(value.trim())) {
    return undefined;
  }

  const parsed = Number(value);

  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Preserve the provider failure rather than a cancellation failure.
  }
}

async function readBoundedBody(
  response: Response,
  maximumBytes: number
): Promise<Uint8Array> {
  if (response.body === null) {
    return new Uint8Array();
  }

  const reader: ReadableStreamDefaultReader<Uint8Array> =
    response.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;

  try {
    for (;;) {
      const chunk = await reader.read();

      if (chunk.done) {
        break;
      }

      byteLength += chunk.value.byteLength;

      if (byteLength > maximumBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ResponseTooLargeError();
      }

      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(byteLength);
  let offset = 0;

  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return body;
}

function deduplicateDiscoveryResults(
  results: readonly z.infer<typeof braveWebResultSchema>[],
  requestedCount: number
): BraveWebDiscoveryItem[] {
  const seenUrls = new Set<string>();
  const discoveryResults: BraveWebDiscoveryItem[] = [];

  for (const [index, result] of results.entries()) {
    if (discoveryResults.length >= requestedCount) {
      break;
    }

    const url = canonicalPublicHttpsUrl(result.url);

    if (url === undefined || seenUrls.has(url)) {
      continue;
    }

    seenUrls.add(url);
    discoveryResults.push({
      rank: index + 1,
      title: normalizeDiscoveryText(result.title, 2_000),
      url,
      discoverySnippet: normalizeDiscoveryText(
        result.description,
        10_000
      )
    });
  }

  return discoveryResults;
}

function canonicalPublicHttpsUrl(value: string): string | undefined {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return undefined;
  }

  if (
    url.protocol !== "https:" ||
    url.username.length > 0 ||
    url.password.length > 0
  ) {
    return undefined;
  }

  const hostname = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/gu, "")
    .replace(/\.+$/u, "");

  if (
    hostname.length === 0 ||
    hostname.length > 253 ||
    isIP(hostname) !== 0 ||
    !hostname.includes(".") ||
    hostname === "localhost" ||
    blockedHostnameSuffixes.some(
      (suffix) =>
        hostname === suffix.slice(1) || hostname.endsWith(suffix)
    )
  ) {
    return undefined;
  }

  const labels = hostname.split(".");

  if (
    labels.some(
      (label) =>
        label.length === 0 ||
        label.length > 63 ||
        !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(label)
    )
  ) {
    return undefined;
  }

  url.hostname = hostname;
  url.hash = "";

  if (url.port === "443") {
    url.port = "";
  }

  const parameters = [...url.searchParams.entries()].sort(
    ([leftKey, leftValue], [rightKey, rightValue]) =>
      compareStrings(
        `${leftKey}\u0000${leftValue}`,
        `${rightKey}\u0000${rightValue}`
      )
  );
  url.search = "";

  for (const [key, parameterValue] of parameters) {
    url.searchParams.append(key, parameterValue);
  }

  return url.toString();
}

function normalizeDiscoveryText(
  value: string,
  maximumLength: number
): string {
  const normalized = value
    .replaceAll(
      /./gsu,
      (character) =>
        isUnsafeDiscoveryControl(character) ? " " : character
    )
    .replace(/\s+/gu, " ")
    .trim();

  return normalized.length <= maximumLength
    ? normalized
    : `${normalized.slice(0, Math.max(0, maximumLength - 1))}…`;
}

function isUnsafeDiscoveryControl(character: string): boolean {
  const codePoint = character.codePointAt(0);

  return (
    codePoint !== undefined &&
    ((codePoint >= 0x00 && codePoint <= 0x08) ||
      codePoint === 0x0b ||
      codePoint === 0x0c ||
      (codePoint >= 0x0e && codePoint <= 0x1f) ||
      codePoint === 0x7f)
  );
}

function compareStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }

  if (left > right) {
    return 1;
  }

  return 0;
}
