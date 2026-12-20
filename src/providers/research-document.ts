import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";

import { PDFParse } from "pdf-parse";
import {
  Agent,
  fetch as undiciFetch
} from "undici";

export type ResearchDocumentKind = "html" | "json" | "text" | "pdf";

export type ResearchFetch = (
  input: string | URL,
  init?: RequestInit
) => Promise<Response>;

export type HostnameResolver = (hostname: string) => Promise<readonly string[]>;

export interface PdfTextResult {
  readonly text: string;
  readonly total: number;
  readonly pages?: readonly {
    readonly num: number;
    readonly text: string;
  }[];
}

export interface PdfTextParser {
  getText(): Promise<PdfTextResult>;
  destroy(): Promise<void>;
}

export type PdfParserFactory = (data: Uint8Array) => PdfTextParser;

export interface ResearchDocumentMetadataCandidate {
  readonly value: string;
  readonly source: string;
}

export interface ResearchDocumentResult {
  readonly sourceUrl: string;
  readonly finalUrl: string;
  readonly retrievedAt: string;
  readonly kind: ResearchDocumentKind;
  readonly contentType: string;
  readonly documentHash: {
    readonly algorithm: "sha256";
    readonly value: string;
    readonly contentType: string;
    readonly byteLength: number;
  };
  readonly titleCandidates: readonly ResearchDocumentMetadataCandidate[];
  readonly publishedDateCandidates: readonly ResearchDocumentMetadataCandidate[];
  readonly normalizedText: string;
  readonly pageCount: number;
  readonly tableTextCandidates: readonly string[];
}

export interface FetchResearchDocumentOptions {
  readonly fetch?: ResearchFetch;
  readonly resolveHostname?: HostnameResolver;
  readonly pdfParserFactory?: PdfParserFactory;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly maxRedirects?: number;
  readonly maxTextChars?: number;
  readonly now?: () => Date;
  readonly signal?: AbortSignal;
}

export interface ExtractResearchDocumentBytesOptions {
  readonly sourceUrl: string | URL;
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly retrievedAt: string;
  readonly pdfParserFactory?: PdfParserFactory;
  readonly maxTextChars?: number;
}

export type ResearchDocumentProviderErrorCode =
  | "invalid-url"
  | "https-required"
  | "blocked-address"
  | "dns-resolution-failed"
  | "timeout"
  | "network-error"
  | "too-many-redirects"
  | "invalid-redirect"
  | "unexpected-redirect"
  | "http-status"
  | "content-too-large"
  | "unsupported-content-type"
  | "invalid-content"
  | "empty-extraction"
  | "pdf-parse-failed";

export class ResearchDocumentProviderError extends Error {
  public readonly code: ResearchDocumentProviderErrorCode;
  public readonly url: string;
  public readonly status: number | undefined;
  public readonly contentType: string | undefined;

  public constructor(
    code: ResearchDocumentProviderErrorCode,
    message: string,
    details: {
      readonly url: string;
      readonly status?: number;
      readonly contentType?: string;
      readonly cause?: unknown;
    }
  ) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = "ResearchDocumentProviderError";
    this.code = code;
    this.url = details.url;
    this.status = details.status;
    this.contentType = details.contentType;
  }
}

interface ProviderLimits {
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly maxRedirects: number;
  readonly maxTextChars: number;
}

interface FetchedDocument {
  readonly sourceUrl: URL;
  readonly finalUrl: URL;
  readonly response: Response;
  readonly bytes: Uint8Array;
}

interface ExtractedDocument {
  readonly normalizedText: string;
  readonly pageCount: number;
  readonly tableTextCandidates: readonly string[];
  readonly titleCandidates: readonly ResearchDocumentMetadataCandidate[];
  readonly publishedDateCandidates: readonly ResearchDocumentMetadataCandidate[];
}

type JsonScalar = null | boolean | number | string;
type JsonValue = JsonScalar | JsonValue[] | { readonly [key: string]: JsonValue };

const defaultTimeoutMs = 20_000;
const defaultMaxBytes = 12 * 1024 * 1024;
const defaultMaxRedirects = 3;
const defaultMaxTextChars = 2_000_000;
const maximumJsonDepth = 32;
const maximumJsonNodes = 20_000;
const maximumJsonCollectionEntries = 1_000;
const maximumJsonStringChars = 20_000;
const maximumMetadataCandidateChars = 1_000;
const maximumTableCandidates = 32;
const maximumTableCandidateChars = 20_000;
const truncationMarker = "\n[TRACE extraction truncated]";

const redirectStatuses = new Set([301, 302, 303, 307, 308]);

const htmlMediaTypes = new Set(["text/html", "application/xhtml+xml"]);
const plainTextMediaTypes = new Set(["text/plain"]);

const htmlEntityMap: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  hellip: "…",
  laquo: "«",
  ldquo: "“",
  lsquo: "‘",
  lt: "<",
  mdash: "—",
  middot: "·",
  nbsp: " ",
  ndash: "–",
  quot: '"',
  raquo: "»",
  rdquo: "”",
  reg: "®",
  rsquo: "’",
  trade: "™"
};

/**
 * Fetch and normalize one public research document without allowing redirects
 * or DNS resolution to cross into local/private network space.
 */
export async function fetchResearchDocument(
  inputUrl: string | URL,
  options: FetchResearchDocumentOptions = {}
): Promise<ResearchDocumentResult> {
  const sourceUrl = parseInputUrl(inputUrl);
  const limits = parseLimits(options);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const pinResolvedAddress = options.fetch === undefined;
  const resolveHostname = options.resolveHostname ?? defaultResolveHostname;
  const pdfParserFactory = options.pdfParserFactory ?? defaultPdfParserFactory;
  const fetched = await fetchBoundedDocument(
    sourceUrl,
    fetchImpl,
    resolveHostname,
    limits,
    pinResolvedAddress,
    options.signal
  );
  const rawContentType =
    fetched.response.headers.get("content-type") ?? "";
  const contentType = normalizedMediaType(
    rawContentType,
    fetched.finalUrl
  );
  const kind = kindForContentType(contentType, fetched.finalUrl);
  const documentByteLength = fetched.bytes.byteLength;
  const documentHash = createHash("sha256")
    .update(fetched.bytes)
    .digest("hex");
  const extracted = await extractDocument(
    kind,
    rawContentType,
    fetched.bytes,
    fetched.response.headers,
    fetched.finalUrl,
    limits.maxTextChars,
    pdfParserFactory
  );
  const normalizedText = truncateText(
    normalizeExtractedText(extracted.normalizedText),
    limits.maxTextChars
  );

  if (normalizedText.length === 0) {
    throw providerError(
      "empty-extraction",
      "The fetched document did not contain extractable text.",
      fetched.finalUrl
    );
  }

  const headerTitles = titleCandidatesFromHeaders(
    fetched.response.headers,
    fetched.finalUrl
  );
  const headerDates = publishedDateCandidatesFromHeaders(
    fetched.response.headers
  );

  return {
    sourceUrl: fetched.sourceUrl.toString(),
    finalUrl: fetched.finalUrl.toString(),
    retrievedAt: (options.now?.() ?? new Date()).toISOString(),
    kind,
    contentType,
    documentHash: {
      algorithm: "sha256",
      value: documentHash,
      contentType,
      byteLength: documentByteLength
    },
    titleCandidates: deduplicateCandidates([
      ...extracted.titleCandidates,
      ...headerTitles
    ]),
    publishedDateCandidates: deduplicateCandidates([
      ...extracted.publishedDateCandidates,
      ...headerDates
    ]),
    normalizedText,
    pageCount: extracted.pageCount,
    tableTextCandidates: deduplicateTableCandidates(
      extracted.tableTextCandidates
    )
  };
}

export const acquireResearchDocument = fetchResearchDocument;

/**
 * Deterministically normalize an already-captured document. This uses the
 * same bounded extractors as the network provider without treating local
 * artifacts, screenshots, or agent-authored snippets as evidence by
 * themselves.
 */
export async function extractResearchDocumentBytes(
  options: ExtractResearchDocumentBytesOptions
): Promise<ResearchDocumentResult> {
  const sourceUrl = parseInputUrl(options.sourceUrl);
  const contentType = normalizedMediaType(options.contentType, sourceUrl);
  const kind = kindForContentType(contentType, sourceUrl);
  const maxTextChars = positiveIntegerOption(
    options.maxTextChars,
    defaultMaxTextChars,
    "maxTextChars"
  );
  const pdfParserFactory =
    options.pdfParserFactory ?? defaultPdfParserFactory;
  const headers = new Headers({
    "content-type": options.contentType
  });
  const extracted = await extractDocument(
    kind,
    options.contentType,
    options.bytes,
    headers,
    sourceUrl,
    maxTextChars,
    pdfParserFactory
  );
  const normalizedText = truncateText(
    normalizeExtractedText(extracted.normalizedText),
    maxTextChars
  );

  if (normalizedText.length === 0) {
    throw providerError(
      "empty-extraction",
      "The captured document did not contain extractable text.",
      sourceUrl
    );
  }

  return {
    sourceUrl: sourceUrl.toString(),
    finalUrl: sourceUrl.toString(),
    retrievedAt: options.retrievedAt,
    kind,
    contentType,
    documentHash: {
      algorithm: "sha256",
      value: createHash("sha256").update(options.bytes).digest("hex"),
      contentType,
      byteLength: options.bytes.byteLength
    },
    titleCandidates: deduplicateCandidates([
      ...extracted.titleCandidates,
      ...titleCandidatesFromHeaders(headers, sourceUrl)
    ]),
    publishedDateCandidates: deduplicateCandidates(
      extracted.publishedDateCandidates
    ),
    normalizedText,
    pageCount: extracted.pageCount,
    tableTextCandidates: deduplicateTableCandidates(
      extracted.tableTextCandidates
    )
  };
}

function parseInputUrl(inputUrl: string | URL): URL {
  let parsed: URL;

  try {
    parsed = new URL(inputUrl);
  } catch (error) {
    throw new ResearchDocumentProviderError(
      "invalid-url",
      "Research document URL is invalid.",
      {
        url: String(inputUrl),
        cause: error
      }
    );
  }

  return parsed;
}

function parseLimits(options: FetchResearchDocumentOptions): ProviderLimits {
  return {
    timeoutMs: positiveIntegerOption(
      options.timeoutMs,
      defaultTimeoutMs,
      "timeoutMs"
    ),
    maxBytes: positiveIntegerOption(
      options.maxBytes,
      defaultMaxBytes,
      "maxBytes"
    ),
    maxRedirects: nonNegativeIntegerOption(
      options.maxRedirects,
      defaultMaxRedirects,
      "maxRedirects"
    ),
    maxTextChars: positiveIntegerOption(
      options.maxTextChars,
      defaultMaxTextChars,
      "maxTextChars"
    )
  };
}

function positiveIntegerOption(
  value: number | undefined,
  fallback: number,
  name: string
): number {
  const selected = value ?? fallback;

  if (!Number.isSafeInteger(selected) || selected <= 0) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }

  return selected;
}

function nonNegativeIntegerOption(
  value: number | undefined,
  fallback: number,
  name: string
): number {
  const selected = value ?? fallback;

  if (!Number.isSafeInteger(selected) || selected < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }

  return selected;
}

async function fetchBoundedDocument(
  sourceUrl: URL,
  fetchImpl: ResearchFetch,
  resolveHostname: HostnameResolver,
  limits: ProviderLimits,
  pinResolvedAddress: boolean,
  externalSignal: AbortSignal | undefined
): Promise<FetchedDocument> {
  const abortController = new AbortController();
  const requestSignal =
    externalSignal === undefined
      ? abortController.signal
      : AbortSignal.any([abortController.signal, externalSignal]);
  const timer = setTimeout(() => {
    abortController.abort();
  }, limits.timeoutMs);

  let currentUrl = sourceUrl;

  try {
    for (
      let redirectCount = 0;
      redirectCount <= limits.maxRedirects;
      redirectCount += 1
    ) {
      const publicAddresses = await resolveSafePublicAddresses(
        currentUrl,
        resolveHostname
      );

      if (requestSignal.aborted) {
        throw providerError(
          "timeout",
          `Research document fetch exceeded ${String(limits.timeoutMs)} ms.`,
          currentUrl
        );
      }

      let response: Response;
      const dispatcher = pinResolvedAddress
        ? createPinnedDispatcher(currentUrl, publicAddresses, limits)
        : undefined;

      try {
        try {
          response =
            dispatcher === undefined
              ? await fetchImpl(currentUrl, {
                  method: "GET",
                  redirect: "manual",
                  signal: requestSignal,
                  headers: requestHeaders()
                })
              : await undiciFetch(currentUrl, {
                  method: "GET",
                  redirect: "manual",
                  signal: requestSignal,
                  headers: requestHeaders(),
                  dispatcher
                });
        } catch (error) {
          if (hasAborted(requestSignal)) {
            throw providerError(
              "timeout",
              `Research document fetch exceeded ${String(limits.timeoutMs)} ms.`,
              currentUrl,
              { cause: error }
            );
          }

          throw providerError(
            "network-error",
            "Research document request failed.",
            currentUrl,
            { cause: error }
          );
        }

        rejectUnexpectedAutomaticRedirect(response, currentUrl);

        if (redirectStatuses.has(response.status)) {
          if (redirectCount === limits.maxRedirects) {
            await cancelResponseBody(response);
            throw providerError(
              "too-many-redirects",
              `Research document exceeded ${String(limits.maxRedirects)} redirects.`,
              currentUrl,
              { status: response.status }
            );
          }

          const location = response.headers.get("location");
          await cancelResponseBody(response);

          if (location === null || location.trim().length === 0) {
            throw providerError(
              "invalid-redirect",
              "Redirect response did not include a Location header.",
              currentUrl,
              { status: response.status }
            );
          }

          try {
            currentUrl = new URL(location, currentUrl);
          } catch (error) {
            throw providerError(
              "invalid-redirect",
              "Redirect Location is not a valid URL.",
              currentUrl,
              {
                status: response.status,
                cause: error
              }
            );
          }

          continue;
        }

        if (!response.ok) {
          await cancelResponseBody(response);
          throw providerError(
            "http-status",
            `Research document returned HTTP ${String(response.status)}.`,
            currentUrl,
            { status: response.status }
          );
        }

        try {
          const responseContentType = normalizedMediaType(
            response.headers.get("content-type"),
            currentUrl
          );
          kindForContentType(responseContentType, currentUrl);
        } catch (error) {
          await cancelResponseBody(response);
          throw error;
        }

        const bytes = await readBoundedBody(
          response,
          currentUrl,
          limits.maxBytes,
          requestSignal
        );

        return {
          sourceUrl,
          finalUrl: currentUrl,
          response,
          bytes
        };
      } catch (error) {
        if (dispatcher !== undefined) {
          await dispatcher.destroy();
        }

        throw error;
      } finally {
        if (dispatcher !== undefined && !dispatcher.destroyed) {
          await dispatcher.close();
        }
      }
    }
  } finally {
    clearTimeout(timer);
  }

  throw providerError(
    "too-many-redirects",
    "Research document redirect limit was exceeded.",
    currentUrl
  );
}

function rejectUnexpectedAutomaticRedirect(response: Response, requestedUrl: URL): void {
  if (!response.redirected || response.url.length === 0) {
    return;
  }

  let responseUrl: URL;

  try {
    responseUrl = new URL(response.url);
  } catch (error) {
    throw providerError(
      "unexpected-redirect",
      "Fetch implementation returned an invalid automatic-redirect URL.",
      requestedUrl,
      { cause: error }
    );
  }

  if (responseUrl.toString() !== requestedUrl.toString()) {
    throw providerError(
      "unexpected-redirect",
      "Fetch implementation followed a redirect despite redirect=manual.",
      requestedUrl
    );
  }
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The response is being rejected, so cancellation errors are non-material.
  }
}

async function readBoundedBody(
  response: Response,
  url: URL,
  maxBytes: number,
  signal: AbortSignal
): Promise<Uint8Array> {
  const contentLength = response.headers.get("content-length");

  if (contentLength !== null && /^[0-9]+$/u.test(contentLength.trim())) {
    const declaredBytes = Number(contentLength);

    if (Number.isSafeInteger(declaredBytes) && declaredBytes > maxBytes) {
      await cancelResponseBody(response);
      throw providerError(
        "content-too-large",
        `Research document declares ${String(declaredBytes)} bytes, exceeding the ${String(maxBytes)} byte limit.`,
        url
      );
    }
  }

  if (response.body === null) {
    return new Uint8Array();
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    for (;;) {
      let done = false;
      let chunk: Uint8Array | undefined;

      try {
        const rawReadResult: unknown = await reader.read();
        const readResult = parseBodyReadResult(rawReadResult, url);
        done = readResult.done;
        chunk = readResult.value;
      } catch (error) {
        if (signal.aborted) {
          throw providerError(
            "timeout",
            "Research document response body timed out.",
            url,
            { cause: error }
          );
        }

        throw providerError(
          "network-error",
          "Research document response body could not be read.",
          url,
          { cause: error }
        );
      }

      if (done) {
        break;
      }

      if (chunk === undefined) {
        throw providerError(
          "network-error",
          "Research document response returned an empty stream chunk.",
          url
        );
      }

      totalBytes += chunk.byteLength;

      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Preserve the size-limit failure rather than a cancellation failure.
        }

        throw providerError(
          "content-too-large",
          `Research document exceeded the ${String(maxBytes)} byte limit while streaming.`,
          url
        );
      }

      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

function parseBodyReadResult(
  value: unknown,
  url: URL
): {
  readonly done: boolean;
  readonly value: Uint8Array | undefined;
} {
  if (value === null || typeof value !== "object") {
    throw providerError(
      "network-error",
      "Research document response returned an invalid stream result.",
      url
    );
  }

  const record = value as Readonly<Record<string, unknown>>;
  const done = record["done"];
  const chunk = record["value"];

  if (typeof done !== "boolean") {
    throw providerError(
      "network-error",
      "Research document response stream omitted its completion state.",
      url
    );
  }

  if (chunk !== undefined && !(chunk instanceof Uint8Array)) {
    throw providerError(
      "network-error",
      "Research document response stream returned a non-byte chunk.",
      url
    );
  }

  return {
    done,
    value: chunk
  };
}

function hasAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function requestHeaders(): Record<string, string> {
  return {
    accept:
      "application/pdf, application/json, text/html, application/xhtml+xml, text/plain;q=0.9"
  };
}

function createPinnedDispatcher(
  url: URL,
  addresses: readonly string[],
  limits: ProviderLimits
): Agent {
  return new Agent({
    connectTimeout: limits.timeoutMs,
    headersTimeout: limits.timeoutMs,
    bodyTimeout: limits.timeoutMs,
    connect: {
      servername: url.hostname,
      lookup: createPinnedLookup(addresses)
    }
  });
}

function createPinnedLookup(addresses: readonly string[]): LookupFunction {
  const records = addresses.map((address) => ({
    address,
    family: isIP(address)
  }));

  return (_hostname, options, callback): void => {
    const eligible =
      options.family === 4 || options.family === 6
        ? records.filter((record) => record.family === options.family)
        : records;
    const selected = eligible[0];

    if (selected === undefined) {
      const error = new Error(
        `No validated public address matches requested family ${String(options.family)}`
      ) as NodeJS.ErrnoException;
      error.code = "ENOTFOUND";
      callback(error, []);
      return;
    }

    if (options.all === true) {
      callback(null, eligible);
      return;
    }

    callback(null, selected.address, selected.family);
  };
}

async function resolveSafePublicAddresses(
  url: URL,
  resolveHostname: HostnameResolver
): Promise<readonly string[]> {
  if (url.protocol !== "https:") {
    throw providerError(
      "https-required",
      "Research documents must use HTTPS.",
      url
    );
  }

  if (url.username.length > 0 || url.password.length > 0) {
    throw providerError(
      "blocked-address",
      "Research document URLs may not include credentials.",
      url
    );
  }

  const hostname = normalizeHostname(url.hostname);

  if (
    hostname.length === 0 ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost")
  ) {
    throw providerError(
      "blocked-address",
      "Localhost research document targets are blocked.",
      url
    );
  }

  let addresses: readonly string[];

  if (isIP(hostname) !== 0) {
    addresses = [hostname];
  } else {
    try {
      addresses = await resolveHostname(hostname);
    } catch (error) {
      throw providerError(
        "dns-resolution-failed",
        "Research document hostname could not be resolved.",
        url,
        { cause: error }
      );
    }
  }

  if (addresses.length === 0) {
    throw providerError(
      "dns-resolution-failed",
      "Research document hostname resolved to no addresses.",
      url
    );
  }

  for (const address of addresses) {
    const normalizedAddress = normalizeHostname(address);

    if (isIP(normalizedAddress) === 0) {
      throw providerError(
        "dns-resolution-failed",
        "Hostname resolver returned a non-IP address.",
        url
      );
    }

    if (!isPublicIpAddress(normalizedAddress)) {
      throw providerError(
        "blocked-address",
        `Research document hostname resolves to blocked address ${normalizedAddress}.`,
        url
      );
    }
  }

  return addresses.map(normalizeHostname);
}

async function defaultResolveHostname(hostname: string): Promise<readonly string[]> {
  const records = await lookup(hostname, {
    all: true,
    verbatim: true
  });

  return records.map((record) => record.address);
}

function normalizeHostname(value: string): string {
  const lower = value.trim().toLowerCase();
  const withoutBrackets =
    lower.startsWith("[") && lower.endsWith("]")
      ? lower.slice(1, -1)
      : lower;

  return withoutBrackets.replace(/\.+$/u, "");
}

function isPublicIpAddress(address: string): boolean {
  const version = isIP(address);

  if (version === 4) {
    return isPublicIpv4(address);
  }

  if (version === 6) {
    return isPublicIpv6(address);
  }

  return false;
}

function isPublicIpv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  const first = octets[0];
  const second = octets[1];
  const third = octets[2];

  if (
    octets.length !== 4 ||
    first === undefined ||
    second === undefined ||
    third === undefined ||
    octets.some(
      (octet) =>
        !Number.isInteger(octet) ||
        octet < 0 ||
        octet > 255
    )
  ) {
    return false;
  }

  return !(
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 0 && third === 0) ||
    (first === 192 && second === 0 && third === 2) ||
    (first === 192 && second === 168) ||
    (first === 198 && (second === 18 || second === 19)) ||
    (first === 198 && second === 51 && third === 100) ||
    (first === 203 && second === 0 && third === 113) ||
    first >= 224
  );
}

function isPublicIpv6(address: string): boolean {
  const lower = address.toLowerCase();

  return !(
    lower === "::" ||
    lower === "::1" ||
    lower.startsWith("::") ||
    lower.startsWith("fc") ||
    lower.startsWith("fd") ||
    /^fe[89ab]/u.test(lower) ||
    lower.startsWith("ff") ||
    lower.startsWith("2001:db8:") ||
    lower === "2001:db8" ||
    lower.startsWith("2001:") && lower.split(":")[1] === "0" ||
    lower.startsWith("2002:")
  );
}

function normalizedMediaType(rawContentType: string | null, url: URL): string {
  if (rawContentType === null) {
    throw providerError(
      "unsupported-content-type",
      "Research document response is missing Content-Type.",
      url
    );
  }

  const mediaType = rawContentType
    .split(";", 1)[0]
    ?.trim()
    .toLowerCase();

  if (mediaType === undefined || mediaType.length === 0) {
    throw providerError(
      "unsupported-content-type",
      "Research document response has an empty Content-Type.",
      url
    );
  }

  return mediaType;
}

function kindForContentType(
  contentType: string,
  url: URL
): ResearchDocumentKind {
  if (htmlMediaTypes.has(contentType)) {
    return "html";
  }

  if (
    contentType === "application/json" ||
    contentType.endsWith("+json")
  ) {
    return "json";
  }

  if (plainTextMediaTypes.has(contentType)) {
    return "text";
  }

  if (contentType === "application/pdf") {
    return "pdf";
  }

  throw providerError(
    "unsupported-content-type",
    `Unsupported research document Content-Type: ${contentType}.`,
    url,
    { contentType }
  );
}

async function extractDocument(
  kind: ResearchDocumentKind,
  contentType: string,
  bytes: Uint8Array,
  headers: Headers,
  url: URL,
  maxTextChars: number,
  pdfParserFactory: PdfParserFactory
): Promise<ExtractedDocument> {
  switch (kind) {
    case "html":
      return extractHtmlDocument(
        decodeText(bytes, contentType, url),
        maxTextChars
      );
    case "json":
      return extractJsonDocument(
        decodeText(bytes, contentType, url),
        maxTextChars,
        url
      );
    case "text":
      return extractPlainTextDocument(
        decodeText(bytes, contentType, url),
        maxTextChars
      );
    case "pdf":
      return extractPdfDocument(
        bytes,
        headers,
        url,
        maxTextChars,
        pdfParserFactory
      );
  }
}

function decodeText(
  bytes: Uint8Array,
  contentType: string,
  url: URL
): string {
  const charsetMatch = /(?:^|;)\s*charset\s*=\s*["']?([^;"'\s]+)/iu.exec(
    contentType
  );
  const charset = charsetMatch?.[1] ?? "utf-8";

  try {
    return new TextDecoder(charset).decode(bytes);
  } catch (error) {
    throw providerError(
      "invalid-content",
      `Research document uses unsupported text charset ${charset}.`,
      url,
      {
        contentType,
        cause: error
      }
    );
  }
}

function extractHtmlDocument(
  html: string,
  maxTextChars: number
): ExtractedDocument {
  const titleCandidates = extractHtmlTitleCandidates(html);
  const publishedDateCandidates = extractHtmlPublishedDateCandidates(html);
  const tableTextCandidates = extractHtmlTableCandidates(html);
  const normalizedText = truncateText(htmlToPlainText(html), maxTextChars);

  return {
    normalizedText,
    pageCount: 1,
    tableTextCandidates,
    titleCandidates,
    publishedDateCandidates
  };
}

function extractJsonDocument(
  text: string,
  maxTextChars: number,
  url: URL
): ExtractedDocument {
  let parsed: unknown;

  try {
    parsed = JSON.parse(stripByteOrderMark(text));
  } catch (error) {
    throw providerError(
      "invalid-content",
      "Research document contains invalid JSON.",
      url,
      {
        contentType: "application/json",
        cause: error
      }
    );
  }

  if (!isJsonValue(parsed)) {
    throw providerError(
      "invalid-content",
      "Research document JSON contains an unsupported value.",
      url,
      { contentType: "application/json" }
    );
  }

  const bounded = boundedJsonValue(parsed);
  const stableText = truncateText(
    JSON.stringify(bounded, null, 2),
    maxTextChars
  );

  return {
    normalizedText: stableText,
    pageCount: 1,
    tableTextCandidates: extractJsonTableCandidates(parsed),
    titleCandidates: extractJsonMetadataCandidates(
      parsed,
      new Set(["headline", "name", "title"]),
      "json"
    ),
    publishedDateCandidates: filterDateCandidates(
      extractJsonMetadataCandidates(
        parsed,
        new Set([
          "date",
          "datepublished",
          "publicationdate",
          "published",
          "publishedat",
          "publisheddate"
        ]),
        "json"
      )
    )
  };
}

function extractPlainTextDocument(
  text: string,
  maxTextChars: number
): ExtractedDocument {
  const normalizedText = truncateText(
    normalizeExtractedText(stripByteOrderMark(text)),
    maxTextChars
  );

  return {
    normalizedText,
    pageCount: 1,
    tableTextCandidates: extractDelimitedTableCandidates(text),
    titleCandidates: [],
    publishedDateCandidates: extractPlainTextDateCandidates(text)
  };
}

async function extractPdfDocument(
  bytes: Uint8Array,
  _headers: Headers,
  url: URL,
  maxTextChars: number,
  pdfParserFactory: PdfParserFactory
): Promise<ExtractedDocument> {
  if (!hasPdfMagic(bytes)) {
    throw providerError(
      "invalid-content",
      "PDF response does not begin with a PDF file signature.",
      url,
      { contentType: "application/pdf" }
    );
  }

  let parser: PdfTextParser;

  try {
    parser = pdfParserFactory(bytes);
  } catch (error) {
    throw providerError(
      "pdf-parse-failed",
      "PDF parser could not be initialized.",
      url,
      {
        contentType: "application/pdf",
        cause: error
      }
    );
  }

  let result: PdfTextResult | undefined;
  let parseFailure: unknown;

  try {
    result = await parser.getText();
  } catch (error) {
    parseFailure = error;
  }

  try {
    await parser.destroy();
  } catch (error) {
    if (parseFailure === undefined) {
      parseFailure = error;
    }
  }

  if (parseFailure !== undefined || result === undefined) {
    throw providerError(
      "pdf-parse-failed",
      "PDF text extraction failed.",
      url,
      {
        contentType: "application/pdf",
        cause: parseFailure
      }
    );
  }

  const normalizedText = truncateText(
    normalizeExtractedText(result.text),
    maxTextChars
  );
  const pages = result.pages ?? [];
  const pageCount =
    Number.isSafeInteger(result.total) && result.total > 0
      ? result.total
      : Math.max(1, pages.length);
  const tableTextCandidates = deduplicateTableCandidates([
    ...pages.flatMap((page) =>
      extractDelimitedTableCandidates(page.text)
    ),
    ...extractDelimitedTableCandidates(result.text)
  ]);

  return {
    normalizedText,
    pageCount,
    tableTextCandidates,
    titleCandidates: [],
    publishedDateCandidates: []
  };
}

function defaultPdfParserFactory(data: Uint8Array): PdfTextParser {
  return new PDFParse({ data });
}

function hasPdfMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

function extractHtmlTitleCandidates(
  html: string
): ResearchDocumentMetadataCandidate[] {
  const candidates: ResearchDocumentMetadataCandidate[] = [];
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/iu.exec(html);

  if (titleMatch?.[1] !== undefined) {
    addCandidate(
      candidates,
      cleanHtmlFragment(titleMatch[1]),
      "html:title"
    );
  }

  for (const tag of html.match(/<meta\b[^>]*>/giu) ?? []) {
    const attributes = parseHtmlAttributes(tag);
    const key = (
      attributes.get("property") ??
      attributes.get("name") ??
      attributes.get("itemprop") ??
      ""
    ).toLowerCase();
    const content = attributes.get("content");

    if (
      content !== undefined &&
      ["og:title", "twitter:title", "headline", "title"].includes(key)
    ) {
      addCandidate(candidates, content, `html:meta:${key}`);
    }
  }

  for (const script of extractJsonLdScripts(html)) {
    try {
      const parsed: unknown = JSON.parse(script);

      if (isJsonValue(parsed)) {
        candidates.push(
          ...extractJsonMetadataCandidates(
            parsed,
            new Set(["headline", "name", "title"]),
            "html:json-ld"
          )
        );
      }
    } catch {
      // Invalid JSON-LD does not invalidate otherwise extractable HTML.
    }
  }

  return deduplicateCandidates(candidates);
}

function extractHtmlPublishedDateCandidates(
  html: string
): ResearchDocumentMetadataCandidate[] {
  const candidates: ResearchDocumentMetadataCandidate[] = [];

  for (const tag of html.match(/<meta\b[^>]*>/giu) ?? []) {
    const attributes = parseHtmlAttributes(tag);
    const key = (
      attributes.get("property") ??
      attributes.get("name") ??
      attributes.get("itemprop") ??
      ""
    ).toLowerCase();
    const content = attributes.get("content");

    if (
      content !== undefined &&
      [
        "article:published_time",
        "date",
        "datepublished",
        "dc.date",
        "publication_date",
        "pubdate",
        "published"
      ].includes(key)
    ) {
      addCandidate(candidates, content, `html:meta:${key}`);
    }
  }

  for (const tag of html.match(/<time\b[^>]*>/giu) ?? []) {
    const attributes = parseHtmlAttributes(tag);
    const dateTime = attributes.get("datetime");

    if (dateTime !== undefined) {
      addCandidate(candidates, dateTime, "html:time:datetime");
    }
  }

  for (const script of extractJsonLdScripts(html)) {
    try {
      const parsed: unknown = JSON.parse(script);

      if (isJsonValue(parsed)) {
        candidates.push(
          ...extractJsonMetadataCandidates(
            parsed,
            new Set([
              "datepublished",
              "publicationdate",
              "published",
              "publishedat",
              "publisheddate"
            ]),
            "html:json-ld"
          )
        );
      }
    } catch {
      // Invalid JSON-LD does not invalidate otherwise extractable HTML.
    }
  }

  return filterDateCandidates(deduplicateCandidates(candidates));
}

function extractJsonLdScripts(html: string): string[] {
  const scripts: string[] = [];
  const pattern =
    /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/giu;

  for (const match of html.matchAll(pattern)) {
    const attributesText = match[1];
    const body = match[2];

    if (attributesText === undefined || body === undefined) {
      continue;
    }

    const attributes = parseHtmlAttributes(`<script ${attributesText}>`);

    if (
      attributes.get("type")?.toLowerCase() === "application/ld+json"
    ) {
      scripts.push(body);
    }
  }

  return scripts;
}

function extractHtmlTableCandidates(html: string): string[] {
  const candidates: string[] = [];
  const tablePattern = /<table\b[^>]*>([\s\S]*?)<\/table\s*>/giu;

  for (const tableMatch of html.matchAll(tablePattern)) {
    const tableBody = tableMatch[1];

    if (tableBody === undefined) {
      continue;
    }

    const rows: string[] = [];
    const rowMatches = Array.from(
      tableBody.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/giu)
    );
    const rowBodies =
      rowMatches.length > 0
        ? rowMatches
            .map((match) => match[1])
            .filter((row): row is string => row !== undefined)
        : [tableBody];

    for (const rowBody of rowBodies) {
      const cells = Array.from(
        rowBody.matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)\s*>/giu)
      )
        .map((match) =>
          match[1] === undefined ? "" : cleanHtmlFragment(match[1])
        )
        .filter((cell) => cell.length > 0);

      if (cells.length >= 2) {
        rows.push(cells.join(" | "));
      }
    }

    if (rows.length > 0) {
      candidates.push(rows.join("\n"));
    }

    if (candidates.length >= maximumTableCandidates) {
      break;
    }
  }

  return deduplicateTableCandidates(candidates);
}

function htmlToPlainText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<!--[\s\S]*?-->/gu, " ")
      .replace(
        /<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)\s*>/giu,
        " "
      )
      .replace(/<(?:script|style)\b[^>]*\/\s*>/giu, " ")
      .replace(
        /<\/?(?:address|article|aside|blockquote|br|dd|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul)\b[^>]*>/giu,
        "\n"
      )
      .replace(/<[^>]+>/gu, " ")
  );
}

function cleanHtmlFragment(fragment: string): string {
  return normalizeInlineText(
    decodeHtmlEntities(
      fragment
        .replace(
          /<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)\s*>/giu,
          " "
        )
        .replace(/<br\b[^>]*>/giu, " ")
        .replace(/<[^>]+>/gu, " ")
    )
  );
}

function parseHtmlAttributes(tag: string): ReadonlyMap<string, string> {
  const attributes = new Map<string, string>();
  const pattern =
    /([^\s"'=<>`/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu;

  for (const match of tag.matchAll(pattern)) {
    const name = match[1]?.toLowerCase();

    if (
      name === undefined ||
      name.startsWith("<") ||
      name === "meta" ||
      name === "script"
    ) {
      continue;
    }

    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attributes.set(name, decodeHtmlEntities(value));
  }

  return attributes;
}

function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]+);/giu,
    (entity, token: string) => {
      const lower = token.toLowerCase();

      if (lower.startsWith("#x")) {
        return safeCodePoint(Number.parseInt(lower.slice(2), 16), entity);
      }

      if (lower.startsWith("#")) {
        return safeCodePoint(Number.parseInt(lower.slice(1), 10), entity);
      }

      return htmlEntityMap[lower] ?? entity;
    }
  );
}

function safeCodePoint(value: number, fallback: string): string {
  if (
    !Number.isInteger(value) ||
    value < 0 ||
    value > 0x10ffff ||
    (value >= 0xd800 && value <= 0xdfff)
  ) {
    return fallback;
  }

  return String.fromCodePoint(value);
}

function isJsonValue(value: unknown): value is JsonValue {
  const pending: unknown[] = [value];

  for (let index = 0; index < pending.length; index += 1) {
    const current = pending[index];

    if (
      current === null ||
      typeof current === "boolean" ||
      typeof current === "string"
    ) {
      continue;
    }

    if (typeof current === "number") {
      if (!Number.isFinite(current)) {
        return false;
      }
      continue;
    }

    if (Array.isArray(current)) {
      const entries = current as readonly unknown[];
      pending.push(...entries);
      continue;
    }

    if (typeof current === "object") {
      const entries = Object.values(
        current as Readonly<Record<string, unknown>>
      );
      pending.push(...entries);
      continue;
    }

    return false;
  }

  return true;
}

function boundedJsonValue(value: JsonValue): JsonValue {
  const state = { nodes: 0 };

  return boundJsonNode(value, 0, state);
}

function boundJsonNode(
  value: JsonValue,
  depth: number,
  state: { nodes: number }
): JsonValue {
  state.nodes += 1;

  if (state.nodes > maximumJsonNodes) {
    return "[TRACE JSON node limit reached]";
  }

  if (typeof value === "string") {
    return value.length <= maximumJsonStringChars
      ? value
      : `${value.slice(0, maximumJsonStringChars)}[truncated]`;
  }

  if (value === null || typeof value !== "object") {
    return value;
  }

  if (depth >= maximumJsonDepth) {
    return "[TRACE JSON depth limit reached]";
  }

  if (Array.isArray(value)) {
    const entries = value
      .slice(0, maximumJsonCollectionEntries)
      .map((entry) => boundJsonNode(entry, depth + 1, state));

    if (value.length > maximumJsonCollectionEntries) {
      entries.push("[TRACE JSON entries truncated]");
    }

    return entries;
  }

  const bounded: Record<string, JsonValue> = {};
  const keys = Object.keys(value).sort(compareStrings);

  for (const key of keys.slice(0, maximumJsonCollectionEntries)) {
    const child = value[key];

    if (child !== undefined) {
      bounded[key] = boundJsonNode(child, depth + 1, state);
    }
  }

  if (keys.length > maximumJsonCollectionEntries) {
    bounded["[TRACE]"] = "JSON object entries truncated";
  }

  return bounded;
}

function extractJsonMetadataCandidates(
  value: JsonValue,
  wantedKeys: ReadonlySet<string>,
  sourcePrefix: string
): ResearchDocumentMetadataCandidate[] {
  const candidates: ResearchDocumentMetadataCandidate[] = [];
  const queue: Array<{ readonly value: JsonValue; readonly path: string }> = [
    { value, path: "$" }
  ];
  let visited = 0;

  while (queue.length > 0 && visited < maximumJsonNodes) {
    const current = queue.shift();

    if (current === undefined) {
      break;
    }

    visited += 1;

    if (Array.isArray(current.value)) {
      current.value
        .slice(0, maximumJsonCollectionEntries)
        .forEach((entry, index) => {
          queue.push({
            value: entry,
            path: `${current.path}[${String(index)}]`
          });
        });
      continue;
    }

    if (current.value === null || typeof current.value !== "object") {
      continue;
    }

    for (const key of Object.keys(current.value).sort(compareStrings)) {
      const child = current.value[key];

      if (child === undefined) {
        continue;
      }

      const normalizedKey = key.replace(/[^a-z0-9]/giu, "").toLowerCase();
      const path = `${current.path}.${key}`;

      if (
        wantedKeys.has(normalizedKey) &&
        (typeof child === "string" || typeof child === "number")
      ) {
        addCandidate(candidates, String(child), `${sourcePrefix}:${path}`);
      }

      if (typeof child === "object" && child !== null) {
        queue.push({ value: child, path });
      }
    }
  }

  return deduplicateCandidates(candidates);
}

function extractJsonTableCandidates(value: JsonValue): string[] {
  const candidates: string[] = [];
  const queue: JsonValue[] = [value];
  let visited = 0;

  while (
    queue.length > 0 &&
    visited < maximumJsonNodes &&
    candidates.length < maximumTableCandidates
  ) {
    const current = queue.shift();

    if (current === undefined) {
      break;
    }

    visited += 1;

    if (Array.isArray(current)) {
      const objectRows = current.filter(
        (
          entry
        ): entry is { readonly [key: string]: JsonValue } =>
          entry !== null && typeof entry === "object" && !Array.isArray(entry)
      );

      if (objectRows.length >= 2) {
        const headers = Array.from(
          new Set(
            objectRows
              .slice(0, 50)
              .flatMap((row) => Object.keys(row))
          )
        )
          .sort(compareStrings)
          .slice(0, 20);

        if (headers.length >= 2) {
          const rows = [
            headers.join(" | "),
            ...objectRows.slice(0, 50).map((row) =>
              headers
                .map((header) => jsonCellText(row[header]))
                .join(" | ")
            )
          ];
          candidates.push(rows.join("\n"));
        }
      }

      queue.push(...current.slice(0, maximumJsonCollectionEntries));
      continue;
    }

    if (current !== null && typeof current === "object") {
      for (const key of Object.keys(current).sort(compareStrings)) {
        const child = current[key];

        if (child !== undefined && typeof child === "object" && child !== null) {
          queue.push(child);
        }
      }
    }
  }

  return deduplicateTableCandidates(candidates);
}

function jsonCellText(value: JsonValue | undefined): string {
  if (value === undefined || value === null) {
    return "";
  }

  if (typeof value === "object") {
    return truncateText(JSON.stringify(boundedJsonValue(value)), 500);
  }

  return normalizeInlineText(String(value));
}

function extractDelimitedTableCandidates(text: string): string[] {
  const candidates: string[] = [];
  let currentRows: string[] = [];

  for (const line of stripByteOrderMark(text).split(/\r?\n/u)) {
    const cells = splitTabularLine(line);

    if (cells.length >= 2) {
      currentRows.push(cells.join(" | "));
      continue;
    }

    if (currentRows.length > 0) {
      candidates.push(currentRows.join("\n"));
      currentRows = [];
    }

    if (candidates.length >= maximumTableCandidates) {
      break;
    }
  }

  if (
    currentRows.length > 0 &&
    candidates.length < maximumTableCandidates
  ) {
    candidates.push(currentRows.join("\n"));
  }

  return deduplicateTableCandidates(candidates);
}

function splitTabularLine(line: string): string[] {
  let cells: string[];

  if (line.includes("\t")) {
    cells = line.split(/\t+/u);
  } else if (line.includes("|")) {
    cells = line.replace(/^\s*\||\|\s*$/gu, "").split(/\s*\|\s*/u);
  } else if (/\S\s{2,}\S/u.test(line)) {
    cells = line.split(/\s{2,}/u);
  } else {
    return [];
  }

  return cells
    .map((cell) => normalizeInlineText(cell))
    .filter((cell) => cell.length > 0);
}

function extractPlainTextDateCandidates(
  text: string
): ResearchDocumentMetadataCandidate[] {
  const candidates: ResearchDocumentMetadataCandidate[] = [];
  const pattern =
    /^(?:date|publication date|published|published at|published date)\s*:\s*(.+)$/gimu;

  for (const match of text.matchAll(pattern)) {
    if (match[1] !== undefined) {
      addCandidate(candidates, match[1], "text:labeled-date");
    }
  }

  return filterDateCandidates(candidates);
}

function titleCandidatesFromHeaders(
  headers: Headers,
  url: URL
): ResearchDocumentMetadataCandidate[] {
  const candidates: ResearchDocumentMetadataCandidate[] = [];
  const explicitTitle = headers.get("x-document-title");

  if (explicitTitle !== null) {
    addCandidate(candidates, explicitTitle, "http:x-document-title");
  }

  const contentDisposition = headers.get("content-disposition");
  const filename =
    contentDisposition === null
      ? undefined
      : filenameFromContentDisposition(contentDisposition);

  if (filename !== undefined) {
    addCandidate(candidates, filename, "http:content-disposition");
  }

  const pathSegments = url.pathname.split("/").filter((part) => part.length > 0);
  const lastSegment = pathSegments.at(-1);

  if (lastSegment !== undefined) {
    try {
      const decoded = decodeURIComponent(lastSegment).replace(
        /\.(?:html?|json|pdf|txt)$/iu,
        ""
      );
      addCandidate(candidates, decoded, "url:path");
    } catch {
      addCandidate(candidates, lastSegment, "url:path");
    }
  }

  return deduplicateCandidates(candidates);
}

function filenameFromContentDisposition(value: string): string | undefined {
  const encoded = /filename\*\s*=\s*UTF-8''([^;]+)/iu.exec(value)?.[1];

  if (encoded !== undefined) {
    try {
      return decodeURIComponent(encoded.trim().replace(/^"|"$/gu, ""));
    } catch {
      return encoded.trim().replace(/^"|"$/gu, "");
    }
  }

  return /filename\s*=\s*(?:"([^"]+)"|([^;]+))/iu.exec(value)?.[1] ??
    /filename\s*=\s*(?:"([^"]+)"|([^;]+))/iu.exec(value)?.[2]?.trim();
}

function publishedDateCandidatesFromHeaders(
  headers: Headers
): ResearchDocumentMetadataCandidate[] {
  const candidates: ResearchDocumentMetadataCandidate[] = [];
  const explicitPublishedDate = headers.get("x-published-date");
  const lastModified = headers.get("last-modified");

  if (explicitPublishedDate !== null) {
    addCandidate(
      candidates,
      explicitPublishedDate,
      "http:x-published-date"
    );
  }

  if (lastModified !== null) {
    addCandidate(candidates, lastModified, "http:last-modified");
  }

  return filterDateCandidates(candidates);
}

function addCandidate(
  candidates: ResearchDocumentMetadataCandidate[],
  value: string,
  source: string
): void {
  const normalized = normalizeInlineText(decodeHtmlEntities(value)).slice(
    0,
    maximumMetadataCandidateChars
  );

  if (normalized.length > 0) {
    candidates.push({
      value: normalized,
      source
    });
  }
}

function filterDateCandidates(
  candidates: readonly ResearchDocumentMetadataCandidate[]
): ResearchDocumentMetadataCandidate[] {
  return candidates.filter(
    (candidate) => !Number.isNaN(Date.parse(candidate.value))
  );
}

function deduplicateCandidates(
  candidates: readonly ResearchDocumentMetadataCandidate[]
): ResearchDocumentMetadataCandidate[] {
  const byKey = new Map<string, ResearchDocumentMetadataCandidate>();

  for (const candidate of candidates) {
    const key = `${candidate.source}\u0000${candidate.value}`;

    if (!byKey.has(key)) {
      byKey.set(key, candidate);
    }
  }

  return Array.from(byKey.values()).sort((left, right) =>
    compareStrings(
      `${left.source}\u0000${left.value}`,
      `${right.source}\u0000${right.value}`
    )
  );
}

function deduplicateTableCandidates(
  candidates: readonly string[]
): string[] {
  const normalized = candidates
    .map((candidate) =>
      truncateText(
        normalizeExtractedText(candidate),
        maximumTableCandidateChars
      )
    )
    .filter((candidate) => candidate.length > 0);

  return Array.from(new Set(normalized))
    .sort(compareStrings)
    .slice(0, maximumTableCandidates);
}

function normalizeExtractedText(value: string): string {
  return stripByteOrderMark(value)
    .replace(/\r\n?/gu, "\n")
    .replace(/\u00a0/gu, " ")
    .split("\n")
    .map((line) => normalizeInlineText(line))
    .filter((line) => line.length > 0)
    .join("\n");
}

function normalizeInlineText(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function stripByteOrderMark(value: string): string {
  return value.replace(/^\uFEFF/u, "");
}

function truncateText(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }

  if (maxChars <= truncationMarker.length) {
    return value.slice(0, maxChars);
  }

  return `${value.slice(0, maxChars - truncationMarker.length)}${truncationMarker}`;
}

function providerError(
  code: ResearchDocumentProviderErrorCode,
  message: string,
  url: URL,
  details: {
    readonly status?: number;
    readonly contentType?: string;
    readonly cause?: unknown;
  } = {}
): ResearchDocumentProviderError {
  return new ResearchDocumentProviderError(code, message, {
    url: url.toString(),
    ...(details.status === undefined ? {} : { status: details.status }),
    ...(details.contentType === undefined
      ? {}
      : { contentType: details.contentType }),
    ...(details.cause === undefined ? {} : { cause: details.cause })
  });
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
