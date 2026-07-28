import { describe, expect, it, vi } from "vitest";

import {
  BraveSearchProviderError,
  braveWebSearchEndpoint,
  searchBraveWeb
} from "../src/providers/brave-search.js";
import type {
  BraveSafeSearch,
  BraveWebSearchOptions
} from "../src/providers/brave-search.js";

const fixedNow = (): Date => new Date("2026-07-28T05:30:00.000Z");

function jsonResponse(
  value: unknown,
  init: Omit<ResponseInit, "headers"> & {
    readonly headers?: Readonly<Record<string, string>>;
  } = {}
): Response {
  return new Response(JSON.stringify(value), {
    ...init,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...init.headers
    }
  });
}

async function captureProviderError(
  promise: Promise<unknown>
): Promise<BraveSearchProviderError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(BraveSearchProviderError);
    return error as BraveSearchProviderError;
  }

  throw new Error("Expected Brave Search provider to reject.");
}

describe("Brave Search provider", () => {
  it("requests only web discovery metadata and normalizes public HTTPS results", async () => {
    const apiKey = "test-secret-subscription-token";
    const fetchImplementation = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        jsonResponse({
          web: {
            results: [
              {
                title: " First\nresult ",
                url: "https://Example.COM:443/report?b=2&a=1#top",
                description: " Discovery\ttext only "
              },
              {
                title: "Duplicate",
                url: "https://example.com/report?a=1&b=2#duplicate",
                description: "Must be removed"
              },
              {
                title: "Plain HTTP",
                url: "http://example.com/insecure"
              },
              {
                title: "Localhost",
                url: "https://localhost/private"
              },
              {
                title: "Credentials",
                url: "https://user:password@example.com/private"
              },
              {
                title: "IP literal",
                url: "https://93.184.216.34/report"
              },
              {
                title: "Internal suffix",
                url: "https://records.internal/report"
              },
              {
                title: "Second public result",
                url: "https://docs.brave.com/page",
                description: "Another discovery lead"
              }
            ]
          }
        })
      )
    );

    const result = await searchBraveWeb({
      apiKey,
      query: " private company valuation ",
      count: 6,
      safesearch: "moderate",
      searchLanguage: "ko",
      fetchImplementation,
      now: fixedNow
    });

    expect(fetchImplementation).toHaveBeenCalledOnce();
    const requestInput = fetchImplementation.mock.calls[0]?.[0];
    const requestInit = fetchImplementation.mock.calls[0]?.[1];
    const requestUrl = new URL(
      requestInput instanceof URL
        ? requestInput.href
        : typeof requestInput === "string"
          ? requestInput
          : requestInput?.url ?? ""
    );
    const requestHeaders = new Headers(requestInit?.headers);

    expect(requestUrl.origin + requestUrl.pathname).toBe(
      braveWebSearchEndpoint
    );
    expect(requestUrl.searchParams.get("q")).toBe(
      "private company valuation"
    );
    expect(requestUrl.searchParams.get("count")).toBe("6");
    expect(requestUrl.searchParams.get("safesearch")).toBe("moderate");
    expect(requestUrl.searchParams.get("search_lang")).toBe("ko");
    expect(requestUrl.searchParams.get("result_filter")).toBe("web");
    expect(requestUrl.searchParams.get("text_decorations")).toBe("false");
    expect(requestUrl.href).not.toContain(apiKey);
    expect(requestInit).toMatchObject({
      method: "GET",
      redirect: "error"
    });
    expect(requestHeaders.get("accept")).toBe("application/json");
    expect(requestHeaders.get("x-subscription-token")).toBe(apiKey);

    expect(result).toEqual({
      provider: "brave-web-search",
      kind: "discovery-metadata",
      endpoint: braveWebSearchEndpoint,
      query: "private company valuation",
      safesearch: "moderate",
      searchLanguage: "ko",
      requestedCount: 6,
      retrievedAt: "2026-07-28T05:30:00.000Z",
      retrievalPolicy: "revalidate-with-pinned-document-provider",
      results: [
        {
          rank: 1,
          title: "First result",
          url: "https://example.com/report?a=1&b=2",
          discoverySnippet: "Discovery text only"
        },
        {
          rank: 8,
          title: "Second public result",
          url: "https://docs.brave.com/page",
          discoverySnippet: "Another discovery lead"
        }
      ]
    });
    expect(JSON.stringify(result)).not.toMatch(
      /observedFacts|epistemicClass|evidenceLedger/u
    );
  });

  it("accepts an empty web result set without inventing evidence", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(() =>
      Promise.resolve(jsonResponse({ type: "search", web: null }))
    );

    const result = await searchBraveWeb({
      apiKey: "test-key",
      query: "Example Bio funding",
      fetchImplementation,
      now: fixedNow
    });

    expect(result.searchLanguage).toBeUndefined();
    expect(result.results).toEqual([]);
    const requestedUrl = fetchImplementation.mock.calls[0]?.[0];
    const requestedHref =
      requestedUrl instanceof URL
        ? requestedUrl.href
        : typeof requestedUrl === "string"
          ? requestedUrl
          : requestedUrl?.url ?? "";
    expect(requestedHref).not.toContain("search_lang=");
  });

  it("fails closed on invalid credentials and request parameters before fetch", async () => {
    const fetchImplementation = vi.fn<typeof fetch>();
    const baseOptions: BraveWebSearchOptions = {
      apiKey: "test-key",
      query: "valid query",
      fetchImplementation
    };
    const invalidCases: ReadonlyArray<{
      readonly options: BraveWebSearchOptions;
      readonly code: string;
    }> = [
      {
        options: { ...baseOptions, apiKey: " " },
        code: "invalid-api-key"
      },
      {
        options: { ...baseOptions, apiKey: "key with whitespace" },
        code: "invalid-api-key"
      },
      {
        options: { ...baseOptions, query: " " },
        code: "invalid-query"
      },
      {
        options: { ...baseOptions, query: "x".repeat(401) },
        code: "invalid-query"
      },
      {
        options: {
          ...baseOptions,
          query: Array.from({ length: 51 }, () => "word").join(" ")
        },
        code: "invalid-query"
      },
      {
        options: { ...baseOptions, count: 0 },
        code: "invalid-count"
      },
      {
        options: { ...baseOptions, count: 21 },
        code: "invalid-count"
      },
      {
        options: {
          ...baseOptions,
          safesearch: "off" as BraveSafeSearch
        },
        code: "invalid-safesearch"
      },
      {
        options: { ...baseOptions, searchLanguage: "EN" },
        code: "invalid-search-language"
      },
      {
        options: { ...baseOptions, searchLanguage: "e" },
        code: "invalid-search-language"
      },
      {
        options: { ...baseOptions, timeoutMs: 0 },
        code: "invalid-timeout"
      },
      {
        options: { ...baseOptions, maxResponseBytes: 0 },
        code: "invalid-size-limit"
      }
    ];

    for (const invalidCase of invalidCases) {
      await expect(
        searchBraveWeb(invalidCase.options)
      ).rejects.toMatchObject({
        code: invalidCase.code,
        retryable: false
      });
    }

    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("classifies HTTP and network failures without retaining API-key material", async () => {
    const rateLimitError = await captureProviderError(
      searchBraveWeb({
        apiKey: "test-key",
        query: "rate limited query",
        fetchImplementation: vi.fn<typeof fetch>(() =>
          Promise.resolve(new Response("rate limited", { status: 429 }))
        )
      })
    );

    expect(rateLimitError).toMatchObject({
      code: "http-status",
      status: 429,
      retryable: true
    });

    const apiKey = "must-never-appear-in-provider-errors";
    const failedFetch = vi.fn<typeof fetch>(() =>
      Promise.reject(new Error(`upstream leaked ${apiKey}`))
    );
    const networkError = await captureProviderError(
      searchBraveWeb({
        apiKey,
        query: "network failure query",
        fetchImplementation: failedFetch
      })
    );

    expect(networkError).toMatchObject({
      code: "network-error",
      message: "Brave Search request failed.",
      retryable: true
    });
    expect(networkError.cause).toBeUndefined();
    expect(String(networkError)).not.toContain(apiKey);
  });

  it("distinguishes caller cancellation from provider timeout", async () => {
    const neverCalledFetch = vi.fn<typeof fetch>();
    const controller = new AbortController();
    controller.abort();

    await expect(
      searchBraveWeb({
        apiKey: "test-key",
        query: "cancelled query",
        fetchImplementation: neverCalledFetch,
        signal: controller.signal
      })
    ).rejects.toMatchObject({
      code: "request-aborted",
      retryable: false
    });
    expect(neverCalledFetch).not.toHaveBeenCalled();

    const hangingFetch = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          const abort = (): void => {
            reject(new DOMException("aborted", "AbortError"));
          };

          if (signal?.aborted === true) {
            abort();
            return;
          }

          signal?.addEventListener("abort", abort, { once: true });
        })
    );

    await expect(
      searchBraveWeb({
        apiKey: "test-key",
        query: "timeout query",
        fetchImplementation: hangingFetch,
        timeoutMs: 5
      })
    ).rejects.toMatchObject({
      code: "request-timeout",
      retryable: true
    });
  });

  it("enforces content type and declared or streamed response-size limits", async () => {
    await expect(
      searchBraveWeb({
        apiKey: "test-key",
        query: "wrong media type",
        fetchImplementation: vi.fn<typeof fetch>(() =>
          Promise.resolve(
            new Response("<html>not json</html>", {
              headers: { "content-type": "text/html" }
            })
          )
        )
      })
    ).rejects.toMatchObject({
      code: "unexpected-content-type"
    });

    await expect(
      searchBraveWeb({
        apiKey: "test-key",
        query: "declared too large",
        maxResponseBytes: 10,
        fetchImplementation: vi.fn<typeof fetch>(() =>
          Promise.resolve(
            new Response("{}", {
              headers: {
                "content-type": "application/json",
                "content-length": "100"
              }
            })
          )
        )
      })
    ).rejects.toMatchObject({
      code: "response-too-large"
    });

    await expect(
      searchBraveWeb({
        apiKey: "test-key",
        query: "stream too large",
        maxResponseBytes: 4,
        fetchImplementation: vi.fn<typeof fetch>(() =>
          Promise.resolve(
            new Response("123456789", {
              headers: { "content-type": "application/json" }
            })
          )
        )
      })
    ).rejects.toMatchObject({
      code: "response-too-large"
    });
  });

  it("rejects malformed JSON and unexpected response schemas", async () => {
    await expect(
      searchBraveWeb({
        apiKey: "test-key",
        query: "malformed json",
        fetchImplementation: vi.fn<typeof fetch>(() =>
          Promise.resolve(
            new Response("{", {
              headers: { "content-type": "application/json" }
            })
          )
        )
      })
    ).rejects.toMatchObject({
      code: "invalid-json"
    });

    await expect(
      searchBraveWeb({
        apiKey: "test-key",
        query: "invalid schema",
        fetchImplementation: vi.fn<typeof fetch>(() =>
          Promise.resolve(
            jsonResponse({
              web: {
                results: [{ url: "https://example.com/missing-title" }]
              }
            })
          )
        )
      })
    ).rejects.toMatchObject({
      code: "unexpected-response-schema"
    });
  });
});
