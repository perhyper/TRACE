import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { evaluateProfiles, evaluateTitles, loadProfiles } from "../scripts/benchmark-screening.js";

describe("exploratory external screening evaluation", () => {
  it("rejects a different directory snapshot", () => {
    expect(() => loadProfiles(Buffer.from("[]"))).toThrow("SHA-256 mismatch");
  });

  it("withholds labels from routing and counts generic answers in the denominator", () => {
    const profile = {
      id: 1, name: "Example", url: "https://example.org", status: "Active",
      one_liner: "A marketplace for factories", long_description: null,
      tags: ["SaaS"], subindustry: "B2B"
    };
    const result = evaluateProfiles([
      profile,
      { ...profile, id: 2, tags: ["Marketplace"] },
      { ...profile, id: 3, one_liner: "We make calendars." },
      { ...profile, id: 4, subindustry: "Fintech -> Payments" },
      { ...profile, id: 5, tags: [] },
      { ...profile, id: 6, status: "Inactive" },
      { ...profile, id: 7, one_liner: "" }
    ]);
    expect(result.excluded).toEqual({ inactiveOrExited: 1, unmapped: 1, multiple: 1, empty: 1 });
    expect(result.overall.trace).toEqual({
      cases: 3, selected: 2, matches: 1, disagreements: 1, unassigned: 1
    });
    expect(result.overall.keyword).toEqual(result.overall.trace);
  });

  it("scores the extracted amount independently of the label and checks both cutoff dates", async () => {
    const example = {
      company: "Example", publishedDate: "2024-01-01", url: "https://example.org/round",
      title: "Example is valued at $1.5 billion"
    };
    const result = await evaluateTitles([1500, 5, null].map((expectedUsdMillions) => ({
      ...example, expectedUsdMillions
    })));
    expect(result.trace).toEqual({ positives: 2, exact: 1, emitted: 3, falsePositives: 1 });
    for (const row of result.cases) {
      expect(row.trace).toEqual([1500]);
      expect(row.admittedOnDate && row.excludedDayBefore).toBe(true);
      expect(row.numericAnswerFields).toEqual([]);
    }
  });

  it("keeps the source titles replayable without network access", async () => {
    const titles = await readFile("eval/public-datasets/screening/financing-titles.json", "utf8");
    const result = await evaluateTitles(JSON.parse(titles));
    expect(result.cases).toHaveLength(12);
    expect(result.cases.every((row) => row.admittedOnDate && row.excludedDayBefore)).toBe(true);
    expect(result.cases.flatMap((row) => row.numericAnswerFields)).toEqual([]);
    expect(result.trace).toEqual({ positives: 6, exact: 6, emitted: 6, falsePositives: 0 });
  });

  it("distinguishes exact valuations from bounds and proceeds in additional sources", async () => {
    const titles = await readFile("eval/public-datasets/screening/follow-up-titles.json", "utf8");
    const result = await evaluateTitles(JSON.parse(titles));
    expect(result.cases).toHaveLength(8);
    expect(result.cases.every((row) => row.admittedOnDate && row.excludedDayBefore)).toBe(true);
    expect(result.trace).toEqual({ positives: 4, exact: 4, emitted: 4, falsePositives: 0 });
  });
});
