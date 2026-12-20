function terms(text: string) {
  return text.normalize("NFKC").toLowerCase()
    .replace(/(?<=\d),(?=\d{3}\b)/gu, "")
    .match(/[\p{L}]+|\d+(?:\.\d+)?/gu) ?? [];
}

export function indexEvidence<T extends { id: number; context: string }>(passages: T[]) {
  const frequencies = new Map<string, number>();
  const documents = passages.map((passage) => {
    const tokens = terms(passage.context);
    const counts = new Map<string, number>();
    for (const term of tokens) counts.set(term, (counts.get(term) ?? 0) + 1);
    for (const term of counts.keys()) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    return { passage, counts, length: tokens.length };
  });
  const average = documents.reduce((sum, doc) => sum + doc.length, 0) / documents.length || 1;
  return (claim: string, method: "bm25" | "overlap" = "bm25") => {
    const query = [...new Set(terms(claim))];
    return documents.map(({ passage, counts, length }) => {
      let score = 0;
      for (const term of query) {
        const hits = counts.get(term);
        if (!hits) continue;
        const df = frequencies.get(term) ?? 0;
        const idf = Math.log(1 + (documents.length - df + 0.5) / (df + 0.5));
        score += method === "overlap" ? 1 : idf * hits * 2.2 / (hits + 1.2 * (0.25 + 0.75 * length / average));
      }
      return { passage, score };
    }).filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score || a.passage.id - b.passage.id)
      .map(({ passage }) => passage);
  };
}

export function missingNumbers(claim: string, contexts: string[]) {
  const available = new Set(contexts.flatMap(terms));
  return [...new Set(terms(claim))].filter((term) => /^\d/u.test(term) && !available.has(term));
}
