import { getSection, loadSections } from "./policies";

export interface Evidence {
  refs: string[];
  numbers: number[];
  refundPaid: boolean;
  requestPending?: boolean;
}

const CITATION = /\[([^\[\]]+? §\d+)\]/g;
const IDS = /\b(?:ORD|ACT|ESC|RF|A)-[\w-]+/gi;

// Models write [A §1, B §2], [A §1, §2] or a bare A §1. Turn all of them into [A §1] [B §2].
export function normalizeCitations(text: string): string {
  const refs = loadSections().map((s) => s.ref).sort((a, b) => b.length - a.length);
  const withoutToolNames = text.replace(/\s*\[[a-z]+(?:_[a-z]+)+\]/g, "");
  const split = withoutToolNames.replace(/\[([^\[\]]*§\d+[^\[\]]*)\]/g, (whole, inner: string) => {
    let doc = "";
    const parts = inner.split(/\s*(?:,|;|\band\b)\s*(?=[A-Z§])/).map((p) => p.trim()).filter(Boolean).map((p) => {
      if (p.startsWith("§") && doc) return `${doc} ${p}`;
      doc = p.replace(/ §\d+$/, "");
      return p;
    });
    return parts.every((p) => / §\d+$/.test(p)) ? parts.map((p) => `[${p}]`).join(" ") : whole;
  });
  return split
    .split(/(\[[^\[\]]*\])/)
    .map((part) => {
      if (part.startsWith("[")) return part;
      const bare = new RegExp(`(?:${refs.map((ref) => ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?!\\d)`, "g");
      return part.replace(bare, "[$&]");
    })
    .join("");
}

// The user's own numbers may be repeated as facts ("on day 40"), but not as a rule, a rate or an amount.
function statesARule(line: string, start: number, end: number): boolean {
  const before = line.slice(Math.max(0, start - 30), start);
  const after = line.slice(end, end + 40);
  return (
    /^\s*(?:%|percent|rupees)/i.test(after) || /(?:₹|Rs\.?|INR)\s*$/i.test(before) ||
    /^[\s-]*days?[\s-]+(?:refund|return|window|period|limit|policy|threshold|to (?:request|ask|return))/i.test(after) ||
    /\b(?:within|up to|have|has|get|gives?|allows?|is|are|of)\s+$/i.test(before)
  );
}

export const citationsIn = (text: string) => [...text.matchAll(CITATION)].map((m) => m[1].trim());

export function numbersIn(text: string): number[] {
  return (text.replace(IDS, " ").replace(/§\d+/g, " ").match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => parseFloat(n.replace(/,/g, "")));
}

const claimText = (line: string) =>
  line.replace(CITATION, " ").replace(/Addendum 2026-A/gi, " ").replace(/§\d+/g, " ").replace(/^\s*(?:\d+[.)]|[-*])\s+/, "");

export function checkGrounding(text: string, kind: string, evidence: Evidence, userNumbers: number[], sawPolicy = false): string[] {
  const problems: string[] = [];
  const cited = citationsIn(text);
  const seen = new Set(evidence.refs);
  const facts = new Set(evidence.numbers);

  for (const ref of new Set(cited)) {
    if (!getSection(ref)) problems.push(`[${ref}] is not a real section.`);
    else if (!seen.has(ref)) problems.push(`[${ref}] was not retrieved in this conversation.`);
  }

  for (const line of text.split(/\n+/)) {
    const refs = citationsIn(line);
    const allowed = new Set(facts);
    for (const ref of refs) if (seen.has(ref)) numbersIn(getSection(ref)?.text ?? "").forEach((n) => allowed.add(n));
    const claim = claimText(line).replace(IDS, " ");
    const reported = new Set<number>();
    for (const m of claim.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
      const n = parseFloat(m[0].replace(/,/g, ""));
      const fromUser = userNumbers.includes(n) && (!refs.length || !statesARule(claim, m.index, m.index + m[0].length));
      if (!allowed.has(n) && !fromUser && !reported.has(n)) {
        reported.add(n);
        problems.push(refs.length ? `The number ${n} is not in the cited section or the tool results.` : `The number ${n} has no citation or tool result behind it.`);
      }
    }
  }

  if (kind === "answer" && !cited.length && (sawPolicy || !evidence.numbers.length)) {
    problems.push("An answer needs at least one citation or a tool result. If the documents do not cover it, use kind abstain.");
  }
  const claimsPaid = /\brefund(?:ed)?\b[^.\n]{0,40}\b(?:has been|have been|was|were|is|been)\s+(?:successfully\s+)?(?:issued|processed|completed|paid|approved)\b|\b(?:I|we)(?:'ve| have)? (?:issued|processed|refunded|approved)\b/i;
  if (!evidence.refundPaid && claimsPaid.test(text)) {
    problems.push(
      evidence.requestPending
        ? "The reply says a refund already happened. It has not. The request is waiting for approval."
        : "The reply says a refund already happened. It has not, and no request is waiting for approval either. Say that nothing was refunded or requested.",
    );
  }
  const claimsPending = /\b(?:waiting|awaiting|pending|submitted|prepared|ready)\b[^.\n]{0,40}\b(?:approval|refund request)\b|\bclick Approve\b/i;
  const denies = /\b(?:no|not|never|nothing)\b(?:\s+[\w-]+){0,6}\s+(?:waiting|awaiting|pending|submitted|prepared|ready)\b/i;
  const sentences = text.split(/(?<=[.!?])\s+|\n+/);
  if (!evidence.requestPending && sentences.some((s) => claimsPending.test(s) && !denies.test(s))) {
    problems.push("No refund request is waiting for approval. The rules engine refused it or none was made. Say that, give the reason from the tool result and cite it.");
  }
  return problems;
}
