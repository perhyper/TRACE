import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  ResearchDocumentProviderError,
  fetchResearchDocument
} from "../src/providers/research-document.js";
import type {
  HostnameResolver,
  PdfParserFactory,
  ResearchFetch
} from "../src/providers/research-document.js";

const publicResolver: HostnameResolver = () =>
  Promise.resolve(["93.184.216.34"]);
const fixedNow = (): Date => new Date("2026-07-28T05:30:00.000Z");

function responseFetch(response: Response): ResearchFetch {
  return () => Promise.resolve(response);
}

function textResponse(
  body: string | Uint8Array | null,
  contentType: string,
  init: Omit<ResponseInit, "headers"> & {
    readonly headers?: Readonly<Record<string, string>>;
  } = {}
): Response {
  return new Response(body, {
    ...init,
    headers: {
      "content-type": contentType,
      ...init.headers
    }
  });
}

describe("research document provider", () => {
  it("extracts safe normalized HTML, metadata, tables, and a byte hash", async () => {
    const html = `<!doctype html>
      <html>
        <head>
          <title> TRACE &amp; Research </title>
          <meta property="article:published_time" content="2025-04-03T12:30:00Z">
          <meta property="og:title" content="Evidence &amp; Analysis">
          <style>.secret { display: none; }</style>
          <script>window.secret = "must not appear";</script>
        </head>
        <body>
          <h1>Company&nbsp;facts</h1>
          <p>Revenue grew.</p>
          <table>
            <tr><th>Year</th><th>Revenue</th></tr>
            <tr><td>2024</td><td>$10m</td></tr>
          </table>
        </body>
      </html>`;
    const bytes = new TextEncoder().encode(html);
    const result = await fetchResearchDocument(
      "https://example.com/research.html",
      {
        fetch: responseFetch(
          textResponse(html, "text/html; charset=utf-8", {
            headers: {
              "content-disposition": 'inline; filename="company-report.html"'
            }
          })
        ),
        resolveHostname: publicResolver,
        now: fixedNow
      }
    );

    expect(result.kind).toBe("html");
    expect(result.contentType).toBe("text/html");
    expect(result.retrievedAt).toBe("2026-07-28T05:30:00.000Z");
    expect(result.documentHash).toEqual({
      algorithm: "sha256",
      value: createHash("sha256").update(bytes).digest("hex"),
      contentType: "text/html",
      byteLength: bytes.byteLength
    });
    expect(result.normalizedText).toContain("Company facts");
    expect(result.normalizedText).toContain("Revenue grew.");
    expect(result.normalizedText).not.toContain("window.secret");
    expect(result.normalizedText).not.toContain("display: none");
    expect(result.titleCandidates).toEqual(
      expect.arrayContaining([
        { source: "html:title", value: "TRACE & Research" },
        { source: "html:meta:og:title", value: "Evidence & Analysis" },
        {
          source: "http:content-disposition",
          value: "company-report.html"
        }
      ])
    );
    expect(result.publishedDateCandidates).toContainEqual({
      source: "html:meta:article:published_time",
      value: "2025-04-03T12:30:00Z"
    });
    expect(result.tableTextCandidates).toContain(
      "Year | Revenue\n2024 | $10m"
    );
    expect(result.pageCount).toBe(1);
  });

  it("serializes JSON deterministically within a text bound and finds record tables", async () => {
    const body = JSON.stringify({
      z: 1,
      title: "Annual facts",
      datePublished: "2025-01-31",
      a: { second: 2, first: 1 },
      records: [
        { value: 10, metric: "revenue" },
        { value: 4, metric: "profit" }
      ],
      long: "x".repeat(500)
    });
    const result = await fetchResearchDocument(
      "https://example.com/facts.json",
      {
        fetch: responseFetch(
          textResponse(body, "application/vnd.trace+json")
        ),
        resolveHostname: publicResolver,
        maxTextChars: 240,
        now: fixedNow
      }
    );

    expect(result.kind).toBe("json");
    expect(result.normalizedText.length).toBeLessThanOrEqual(240);
    expect(result.normalizedText).toContain("[TRACE extraction truncated]");
    expect(result.normalizedText.indexOf('"a"')).toBeLessThan(
      result.normalizedText.indexOf('"datePublished"')
    );
    expect(result.titleCandidates).toContainEqual({
      source: "json:$.title",
      value: "Annual facts"
    });
    expect(result.publishedDateCandidates).toContainEqual({
      source: "json:$.datePublished",
      value: "2025-01-31"
    });
    expect(result.tableTextCandidates).toContain(
      "metric | value\nrevenue | 10\nprofit | 4"
    );
  });

  it("normalizes plain text and extracts labeled dates and delimited rows", async () => {
    const body = [
      "\uFEFFPublished: 2024-12-02",
      "",
      "Metric\tValue",
      "ARR\t25",
      "Growth\t40%"
    ].join("\r\n");
    const result = await fetchResearchDocument(
      "https://example.com/metrics.txt",
      {
        fetch: responseFetch(textResponse(body, "text/plain")),
        resolveHostname: publicResolver,
        now: fixedNow
      }
    );

    expect(result.kind).toBe("text");
    expect(result.normalizedText).toBe(
      "Published: 2024-12-02\nMetric Value\nARR 25\nGrowth 40%"
    );
    expect(result.publishedDateCandidates).toContainEqual({
      source: "text:labeled-date",
      value: "2024-12-02"
    });
    expect(result.tableTextCandidates).toContain(
      "Metric | Value\nARR | 25\nGrowth | 40%"
    );
  });

  it("uses PDFParse-compatible getText output and always destroys the parser", async () => {
    const pdfBytes = new TextEncoder().encode("%PDF-1.7\nfixture bytes");
    const destroy = vi.fn(() => Promise.resolve());
    const getText = vi.fn(() =>
      Promise.resolve({
        text: "Metric  Value\nRevenue  100\nProfit  20",
        total: 2,
        pages: [
          {
            num: 1,
            text: "Metric  Value\nRevenue  100\nProfit  20"
          },
          { num: 2, text: "Narrative page" }
        ]
      })
    );
    let parserBytes: Uint8Array | undefined;
    const pdfParserFactory: PdfParserFactory = (data) => {
      parserBytes = Uint8Array.from(data);

      return { getText, destroy };
    };
    const result = await fetchResearchDocument(
      "https://example.com/report.pdf",
      {
        fetch: responseFetch(
          textResponse(pdfBytes, "application/pdf", {
            headers: {
              "x-document-title": "Audited Report"
            }
          })
        ),
        resolveHostname: publicResolver,
        pdfParserFactory,
        now: fixedNow
      }
    );

    expect(parserBytes).toEqual(pdfBytes);
    expect(getText).toHaveBeenCalledOnce();
    expect(destroy).toHaveBeenCalledOnce();
    expect(result.kind).toBe("pdf");
    expect(result.pageCount).toBe(2);
    expect(result.normalizedText).toBe(
      "Metric Value\nRevenue 100\nProfit 20"
    );
    expect(result.tableTextCandidates).toContain(
      "Metric | Value\nRevenue | 100\nProfit | 20"
    );
    expect(result.titleCandidates).toContainEqual({
      source: "http:x-document-title",
      value: "Audited Report"
    });
  });

  it("hashes PDF bytes before a parser can mutate or transfer its input", async () => {
    const pdfBytes = new TextEncoder().encode("%PDF-1.7\nprovenance bytes");
    const expectedHash = createHash("sha256")
      .update(pdfBytes)
      .digest("hex");
    const pdfParserFactory: PdfParserFactory = (data) => ({
      getText: () => {
        data.fill(0);
        return Promise.resolve({
          text: "Example report text",
          total: 1
        });
      },
      destroy: () => Promise.resolve()
    });
    const result = await fetchResearchDocument(
      "https://example.com/mutating-parser.pdf",
      {
        fetch: responseFetch(textResponse(pdfBytes, "application/pdf")),
        resolveHostname: publicResolver,
        pdfParserFactory,
        now: fixedNow
      }
    );

    expect(result.documentHash).toEqual({
      algorithm: "sha256",
      value: expectedHash,
      contentType: "application/pdf",
      byteLength: pdfBytes.byteLength
    });
  });

  it("destroys the PDF parser after a parse failure", async () => {
    const destroy = vi.fn(() => Promise.resolve());
    const pdfParserFactory: PdfParserFactory = () => ({
      getText: () => Promise.reject(new Error("bad PDF")),
      destroy
    });

    await expect(
      fetchResearchDocument("https://example.com/bad.pdf", {
        fetch: responseFetch(
          textResponse("%PDF-broken", "application/pdf")
        ),
        resolveHostname: publicResolver,
        pdfParserFactory
      })
    ).rejects.toMatchObject({
      code: "pdf-parse-failed"
    });
    expect(destroy).toHaveBeenCalledOnce();
  });

  it.each([
    ["http://example.com/file.txt", "https-required"],
    ["https://localhost/file.txt", "blocked-address"],
    ["https://127.0.0.1/file.txt", "blocked-address"],
    ["https://10.1.2.3/file.txt", "blocked-address"],
    ["https://[::1]/file.txt", "blocked-address"]
  ])("rejects unsafe target %s before fetching", async (url, code) => {
    const fetchMock = vi.fn(
      (): Promise<Response> =>
        Promise.resolve(textResponse("unreachable", "text/plain"))
    );

    await expect(
      fetchResearchDocument(url, {
        fetch: fetchMock,
        resolveHostname: publicResolver
      })
    ).rejects.toMatchObject({ code });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects hostnames that resolve to a private address", async () => {
    const fetchMock = vi.fn(
      (): Promise<Response> =>
        Promise.resolve(textResponse("unreachable", "text/plain"))
    );

    await expect(
      fetchResearchDocument("https://example.com/private.txt", {
        fetch: fetchMock,
        resolveHostname: () => Promise.resolve(["192.168.1.4"])
      })
    ).rejects.toMatchObject({
      code: "blocked-address"
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("validates every redirect target before issuing the next request", async () => {
    const fetchMock = vi.fn(
      (): Promise<Response> =>
        Promise.resolve(
          new Response(null, {
            status: 302,
            headers: {
              location: "https://127.0.0.1/internal"
            }
          })
        )
    );

    await expect(
      fetchResearchDocument("https://example.com/start", {
        fetch: fetchMock,
        resolveHostname: publicResolver
      })
    ).rejects.toMatchObject({
      code: "blocked-address"
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("rejects non-success HTTP status codes", async () => {
    await expect(
      fetchResearchDocument("https://example.com/missing", {
        fetch: responseFetch(
          textResponse("not found", "text/plain", { status: 404 })
        ),
        resolveHostname: publicResolver
      })
    ).rejects.toMatchObject({
      code: "http-status",
      status: 404
    });
  });

  it("rejects unsupported content without extracting it", async () => {
    await expect(
      fetchResearchDocument("https://example.com/image.png", {
        fetch: responseFetch(
          textResponse("not really an image", "image/png")
        ),
        resolveHostname: publicResolver
      })
    ).rejects.toMatchObject({
      code: "unsupported-content-type",
      contentType: "image/png"
    });
  });

  it("enforces the streamed byte limit even without Content-Length", async () => {
    await expect(
      fetchResearchDocument("https://example.com/large.txt", {
        fetch: responseFetch(textResponse("123456", "text/plain")),
        resolveHostname: publicResolver,
        maxBytes: 5
      })
    ).rejects.toMatchObject({
      code: "content-too-large"
    });
  });

  it("times out a fetch through an injected AbortSignal", async () => {
    const hangingFetch: ResearchFetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;

        if (signal === undefined || signal === null) {
          reject(new Error("missing AbortSignal"));
          return;
        }

        signal.addEventListener(
          "abort",
          () => {
            reject(new Error("aborted"));
          },
          { once: true }
        );
      });

    await expect(
      fetchResearchDocument("https://example.com/slow.txt", {
        fetch: hangingFetch,
        resolveHostname: publicResolver,
        timeoutMs: 10
      })
    ).rejects.toMatchObject({
      code: "timeout"
    });
  });

  it("rejects empty text after normalization", async () => {
    await expect(
      fetchResearchDocument("https://example.com/empty.html", {
        fetch: responseFetch(
          textResponse(
            "<html><script>onlyScript()</script><style>p{}</style></html>",
            "text/html"
          )
        ),
        resolveHostname: publicResolver
      })
    ).rejects.toBeInstanceOf(ResearchDocumentProviderError);

    await expect(
      fetchResearchDocument("https://example.com/empty.html", {
        fetch: responseFetch(
          textResponse(
            "<html><script>onlyScript()</script><style>p{}</style></html>",
            "text/html"
          )
        ),
        resolveHostname: publicResolver
      })
    ).rejects.toMatchObject({
      code: "empty-extraction"
    });
  });
});
