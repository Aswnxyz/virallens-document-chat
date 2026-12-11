export type Identity = { id: string; email: string; provider: "mock" | "groq" | "disabled" };
export type DocumentSummary = {
  id: string; versionId: string; title: string; filename: string; number: number; byteCount: number;
  state: "pending" | "ready" | "failed" | "superseded";
  status: string; updatedAt: string; errorCode: string | null; textlessCount: number | null;
};
export type DocumentVersion = DocumentSummary & { current: boolean; createdAt: string; pageCount: number | null; canRetry: boolean };
export type Citation = { id: string; claim: number; quote: string; filename: string; version: number; page: number; historical: boolean };
export type Answer = { status: "answered" | "insufficient_evidence" | "clarification"; claims: string[] };
export type Turn = { id: string; question: string; answer: Answer; citations: Citation[] };
export type Conversation = {
  id: string; title: string; readOnly: boolean;
  scope: { id: string; title: string; version: number }[];
  turns: Turn[];
};
export const validId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
