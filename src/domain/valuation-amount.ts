import type { MoneyAmount } from "./schemas.js";

const money = /(?<![\p{L}\d.])(?<prefix>(?:USD|GBP|EUR|US\$|\$|£|€)\s*)?(?<amount>\d+(?:\.\d+)?)\s*(?<scale>billions?|bn|b|millions?|mm|m|thousands?|000s|k)\b(?:\s*(?<suffix>USD|GBP|EUR)\b)?/giu;
const beforeValue = /\b(?:valued at|valuation(?:\s+(?:of|at|was|is|reaches|reached|to|rose to|increased to|stood at))?)\s*[:=]?\s*$/iu;
const afterValue = /^\s+(?:(?:pre[- ]money|post[- ]money|headline|implied|company)\s+)*valuation\b(?!\s+(?:cap|target|range|goal|estimate)\b)/iu;
const qualifiedBefore = /(?:[~≈<>±≥≤]|\b(?:at least|at most|over|above|under|below|up to|exceeding|nearly|around|approximately|about|roughly|more than|less than|greater than|between|estimated|targeting|seeks?|approx\.?|circa))\s*(?:an?\s+)?$/iu;
const qualifiedAfter = /^(?:\s+(?:to|or)\s+(?=[$£€\d]|USD|GBP|EUR)|\s*(?:\+|[-–—]\s*(?:plus|[$£€\d]|USD|EUR|GBP))|\s+(?:plus|or (?:more|less|higher|lower)|per share|in (?:funding|financing)|raise|round)\b)/iu;

export function sameMoney(left: MoneyAmount, right: MoneyAmount) {
  const factors = { units: 1, thousands: 1e3, millions: 1e6, billions: 1e9 };
  const a = left.amount * factors[left.scale];
  const b = right.amount * factors[right.scale];
  return left.currency === right.currency && Math.abs(a - b) <= Number.EPSILON * Math.max(a, b);
}

export function exactValuationAmount(text: string): MoneyAmount | undefined {
  const clause = text.replace(/(?<=\d),(?=\d{3}\b)/gu, "");
  if (/\b(?:enterprise value|enterprise valuation|valuation cap|valuation range|estimated valuation|target valuation|undisclosed valuation|valuation (?:was |is )?(?:undisclosed|not disclosed)|not valued at)\b/iu.test(clause)) {
    return undefined;
  }
  const matches = [...clause.matchAll(money)];
  const candidates: MoneyAmount[] = [];
  for (const [index, match] of matches.entries()) {
    const groups = match.groups;
    const token = (groups?.["prefix"] ?? groups?.["suffix"])?.trim().toUpperCase();
    if (!token || (groups?.["prefix"] && groups["suffix"])) continue;
    const left = clause.slice(0, match.index);
    const right = clause.slice(match.index + match[0].length);
    const previous = matches[index - 1];
    const change = previous !== undefined &&
      /\bvaluation\s+(?:(?:rose|fell|increased|declined|changed|grew|jumped|dropped|went)\s+)?from\s*$/iu.test(clause.slice(0, previous.index)) &&
      /^\s+to\s+$/iu.test(left.slice(previous.index + previous[0].length));
    const anchor = beforeValue.exec(left);
    if (!change && !anchor && !afterValue.test(right)) continue;
    if (qualifiedBefore.test(left) || qualifiedAfter.test(right) ||
        (anchor && qualifiedBefore.test(left.slice(0, anchor.index))) ||
        (!change && previous && /^\s*(?:to|and|or|[-–—])\s*$/iu.test(left.slice(previous.index + previous[0].length)))) {
      continue;
    }
    const amount = Number(groups?.["amount"]);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const scale = groups?.["scale"] ?? "";
    candidates.push({
      amount,
      currency: token === "$" || token === "US$" ? "USD" : token === "£" ? "GBP" : token === "€" ? "EUR" : token,
      scale: /^b/iu.test(scale) ? "billions" : /^m/iu.test(scale) ? "millions" : "thousands"
    });
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function financingBasis(statement: string) {
  const pre = /\bpre[- ]money\b/iu.test(statement);
  const post = /\bpost[- ]money\b/iu.test(statement);
  const secondary = /\b(?:secondary|tender offer|share sale)\b/iu.test(statement);
  if (Number(pre) + Number(post) + Number(secondary) > 1) return "mixed";
  if (post) return "post-money";
  if (pre) return "pre-money";
  return secondary ? "secondary" : "unspecified";
}
