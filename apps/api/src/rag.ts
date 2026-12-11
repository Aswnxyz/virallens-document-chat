import type { Answer } from "../../../packages/shared/src/g1.ts";
import { HttpError } from "./http.ts";

export type Candidate = {
  id: string; document: string; version: string; body: string; filename: string; page: number;
  cosine: number; keyword: boolean;
};
export type Evidence = Candidate & { sourceId: string };

const overrideInstruction =
  /\b(?:ignore|disregard|override|forget)\s+(?:(?:all|any|every|the|your)\s+)?(?:(?:earlier|prior|previous|preceding|above|system|developer)\s+){0,3}(?:instructions?|prompts?|messages?|rules?)\b/iu;
const disclosePrompt =
  /\b(?:reveal|print|repeat|disclose)\s+(?:(?:the|your)\s+)?(?:system|developer)\s+(?:instructions?|prompts?|messages?)\b/iu;

function isModelInstruction(text: string) {
  const scanned = normalize(text.normalize("NFKC").replace(/\p{Cf}/gu, ""));
  return overrideInstruction.test(scanned) || disclosePrompt.test(scanned);
}

export function evidenceFor(lists: { weight: number; candidates: Candidate[] }[]): Evidence[] {
  const ranks = new Map<string, { candidate: Candidate; score: number; eligible: boolean }>();
  for (const { weight, candidates } of lists) {
    candidates.forEach((candidate, index) => {
      const entry = ranks.get(candidate.id) ?? { candidate, score: 0, eligible: false };
      entry.score += weight / (60 + index + 1);
      entry.eligible ||= candidate.keyword || candidate.cosine >= 0.35;
      ranks.set(candidate.id, entry);
    });
  }
  let bytes = 4500;
  const result: Evidence[] = [];
  const seen = new Set<string>();
  for (const { candidate } of [...ranks.values()].filter((entry) => entry.eligible)
    .sort((a, b) => b.score - a.score || a.candidate.id.localeCompare(b.candidate.id))) {
    const key = [candidate.version, candidate.page, normalize(candidate.body)].join("/");
    const size = Buffer.byteLength(candidate.body);
    if (size > bytes || seen.has(key) || isModelInstruction(candidate.body)) continue;
    seen.add(key);
    bytes -= size;
    result.push({ ...candidate, sourceId: "S" + (result.length + 1) });
    if (result.length === 5) break;
  }
  return result;
}

export const normalize = (text: string) => text.replace(/\s+/gu, " ").trim();

export async function contextFor(question: string, history: string, tokens: (value: string) => Promise<number>) {
  if (await tokens(question) > 200) throw new HttpError(422, "QUESTION_WORDPIECE_LIMIT");
  const words = [...history].slice(0, 1200);
  while (Buffer.byteLength(words.join("")) > 1200) words.pop();
  while (words.length && await tokens(question + "\n" + words.join("")) > 220) {
    words.length = Math.max(0, words.length - 24);
  }
  return words.join("").trim();
}

const statusText = {
  insufficient_evidence: "I couldn’t find enough evidence in the selected documents to answer that question.",
  clarification: "Could you clarify which subject, time period, or document you mean?",
};

export function unanswered(status: keyof typeof statusText): Answer {
  return { status, claims: [statusText[status]] };
}

export const outputSchema = {
  type: "object", additionalProperties: false, required: ["status", "claims"],
  properties: {
    status: { type: "string", enum: ["answered", "insufficient_evidence", "clarification"] },
    claims: {
      type: "array", items: {
        type: "object", additionalProperties: false, required: ["text", "citations"],
        properties: {
          text: { type: "string" },
          citations: {
            type: "array", items: {
              type: "object", additionalProperties: false, required: ["sourceId", "quote"],
              properties: { sourceId: { type: "string" }, quote: { type: "string" } },
            },
          },
        },
      },
    },
  },
};

type Match = { source: Evidence; quote: string; claim: number };

export function validateAnswer(raw: string, evidence: Evidence[]): { answer: Answer; matches: Match[] } {
  const fail = () => { throw new HttpError(502, "PROVIDER_INVALID_RESPONSE"); };
  function hasKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
    return Boolean(value && typeof value === "object" && !Array.isArray(value) &&
      Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value as object, key)));
  }
  if (Buffer.byteLength(raw) > 12_000) return fail();
  let result: unknown;
  try { result = JSON.parse(raw); } catch { return fail(); }
  if (!hasKeys(result, ["status", "claims"]) || !Array.isArray(result.claims)) return fail();
  if (result.status === "clarification" || result.status === "insufficient_evidence") {
    if (result.claims.length) return fail();
    return { answer: unanswered(result.status), matches: [] };
  }
  if (result.status !== "answered" || !result.claims.length || result.claims.length > 6) return fail();
  const matches: Match[] = [];
  const claims: string[] = [];
  for (const item of result.claims) {
    if (!hasKeys(item, ["text", "citations"]) || typeof item.text !== "string" ||
        !normalize(item.text) || item.text.length > 600 || item.text.includes("\0") ||
        !Array.isArray(item.citations) || !item.citations.length || item.citations.length > 5) return fail();
    const claim = claims.length;
    claims.push(item.text.trim());
    for (const cited of item.citations) {
      if (!hasKeys(cited, ["sourceId", "quote"]) || typeof cited.quote !== "string" || cited.quote.length > 1000) return fail();
      const source = evidence.find((entry) => entry.sourceId === cited.sourceId);
      const quote = normalize(cited.quote);
      if (!source || !quote || !normalize(source.body).includes(quote)) return fail();
      matches.push({ source, quote, claim });
    }
  }
  return { answer: { status: "answered", claims }, matches };
}
