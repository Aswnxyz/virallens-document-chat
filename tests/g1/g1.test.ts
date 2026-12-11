import assert from "node:assert/strict";
import { test } from "node:test";
import { Readable } from "node:stream";
import { credentials, passwordHash, passwordMatches } from "../../apps/api/src/auth.ts";
import { readUpload } from "../../apps/api/src/documents.ts";
import { provider } from "../../apps/api/src/provider.ts";
import { contextFor, evidenceFor, validateAnswer, type Candidate } from "../../apps/api/src/rag.ts";
import { chunkPages } from "../../apps/worker/src/chunk.ts";
import { extractPages } from "../../apps/worker/src/extract.ts";
import { parsePdf } from "../../apps/worker/src/parse-pdf.ts";
import { createEncoder } from "../../packages/server/src/encoder.ts";
import { syntheticPdf } from "../g0/synthetic-pdf.ts";

const candidate: Candidate = {
  id: "north", document: "atlas", version: "v1", body: "Region | Units | Year\nNorth | 42 | 2025",
  filename: "Atlas.pdf", page: 2, cosine: 0.67, keyword: false,
};

test("G1 accepts normalized credentials, enforces the password boundary, and verifies salted hashes", async () => {
  const { email, password } = credentials({ email: " Person@Example.test ", password: "long synthetic password" });
  assert.equal(email, "person@example.test");
  assert.throws(() => credentials({ email, password: "7chars!" }), /INVALID_CREDENTIALS/);
  assert.equal(credentials({ email, password: "8chars!!" }).password, "8chars!!");
  assert.equal(credentials({ email, password: "long synthetic password" }).password, "long synthetic password");
  assert.throws(() => credentials({ email, password: "x".repeat(257) }), /INVALID_CREDENTIALS/);
  const hash = await passwordHash(password);
  assert.notEqual(await passwordHash(password), hash);
  assert.equal(await passwordMatches(password, hash), true);
  assert.equal(await passwordMatches("other synthetic password", hash), false);
  assert.equal(await passwordMatches(password), false);
});

function uploadRequest(body: Buffer, type: string) {
  const request = Readable.from([body]);
  return Object.assign(request, { headers: { "content-type": type }, get: () => type, complete: true }) as unknown as Parameters<typeof readUpload>[0];
}

test("G1 multipart upload preserves bytes and rejects extra fields and oversize bodies", async () => {
  const source = Buffer.from(syntheticPdf());
  const type = "multipart/form-data; boundary=fixture";
  const open = Buffer.from('--fixture\r\nContent-Disposition: form-data; name="pdf"; filename="Atlas.pdf"\r\nContent-Type: application/pdf\r\n\r\n');
  const close = Buffer.from("\r\n--fixture--\r\n");
  const parsed = await readUpload(uploadRequest(Buffer.concat([open, source, close]), type));
  assert.deepEqual(parsed, { bytes: source, filename: "Atlas.pdf" });
  const extra = Buffer.from('\r\n--fixture\r\nContent-Disposition: form-data; name="extra"\r\n\r\nextra');
  await assert.rejects(readUpload(uploadRequest(Buffer.concat([open, source, extra, close]), type)), /ONE_PDF_REQUIRED/);
  await assert.rejects(readUpload(uploadRequest(Buffer.concat([open, source, Buffer.alloc(10 * 1024 * 1024), close]), type)), /PDF_TOO_LARGE/);
  await assert.rejects(readUpload(uploadRequest(Buffer.concat([open, Buffer.from("bad"), close]), type)), /INVALID_PDF/);
});

test("G1 extraction indexes physical pages and MiniLM embeds page-local chunks with table headers", async () => {
  const encoder = createEncoder();
  try {
    const pages = await extractPages(syntheticPdf());
    assert.deepEqual(pages.map(({ page }) => page), [1, 2]);
    const chunks = await chunkPages(pages, encoder.tokens);
    assert.match(chunks.find((chunk) => chunk.body.includes("North"))!.body, /Region \| Units \| Year\nNorth \| 42 \| 2025/);
    for (const chunk of chunks) assert.ok(await encoder.tokens(chunk.body) <= 220);
    const vectors = await encoder.embed(chunks.map((chunk) => chunk.body));
    assert.equal(vectors.length, chunks.length);
    for (const vector of vectors) {
      assert.equal(vector.length, 384);
      assert.ok(Math.abs(Math.hypot(...vector) - 1) < 1e-5);
    }
  } finally { await (await encoder.ready).dispose(); }
});

test("G1 context preserves the primary question and caps optional history", async () => {
  const words = async (value: string) => value.split(/\s+/).length;
  assert.equal(await contextFor("What about North?", "one two", words), "one two");
  assert.ok(Buffer.byteLength(await contextFor("North?", "🧪 ".repeat(400), words)) <= 1200);
  await assert.rejects(contextFor("query ".repeat(200), "", words), /QUESTION_WORDPIECE_LIMIT/);
});

test("G1 restricted parser subprocess returns physical pages and a safe error for corrupt input", async () => {
  const signal = AbortSignal.timeout(10_000);
  const valid = await parsePdf(Buffer.from(syntheticPdf()), signal);
  assert.ok("pages" in valid);
  assert.deepEqual(valid.pages.map(({ page }) => page), [1, 2]);
  assert.deepEqual(await parsePdf(Buffer.from("%PDF-1.4\ncorrupt"), signal), { error: "INVALID_PDF" });
});

test("G1 rank fusion weights the question and applies the relevance gate and evidence caps", () => {
  const below = { ...candidate, id: "irrelevant", cosine: 0.2 };
  const lexical = { ...candidate, id: "other", body: "Other evidence", cosine: 0.2, keyword: true };
  const result = evidenceFor([{ weight: 2, candidates: [candidate, below] }, { weight: 1, candidates: [lexical, below] }]);
  assert.deepEqual(result.map(({ id, sourceId }) => [id, sourceId]), [["north", "S1"], ["other", "S2"]]);
  const large = evidenceFor([{ weight: 1, candidates: Array.from({ length: 8 }, (_, i) =>
    ({ ...candidate, id: String(i), body: "🧪".repeat(250) + i })) }]);
  assert.equal(large.length, 4);
});

test("G1 provenance rejects forged IDs, missing quotes, and unsupported response shapes", () => {
  const evidence = evidenceFor([{ weight: 2, candidates: [candidate] }]);
  const raw = (sourceId: string, quote: string) => JSON.stringify({
    status: "answered", claims: [{ text: "North recorded 42 units in 2025.", citations: [{ sourceId, quote }] }],
  });
  assert.equal(validateAnswer(raw("S1", "North  | 42 | 2025"), evidence).matches[0].source.page, 2);
  assert.throws(() => validateAnswer(raw("S2", "North | 42 | 2025"), evidence), /PROVIDER_INVALID_RESPONSE/);
  assert.throws(() => validateAnswer(raw("S1", "North | 99 | 2025"), evidence), /PROVIDER_INVALID_RESPONSE/);
  assert.throws(() => validateAnswer('{"status":"answered","claims":[]}', evidence), /PROVIDER_INVALID_RESPONSE/);
  assert.equal(validateAnswer('{"status":"clarification","claims":[]}', evidence).answer.status, "clarification");
});

test("G1 provider uses the fixed host, rechecks scope and spends the retry budget", async () => {
  const evidence = evidenceFor([{ weight: 2, candidates: [candidate] }]);
  const llmOff = provider({ GROQ_FREE_TIER_CONFIRMED: "false" }, async () => { throw new Error("unexpected network"); });
  const check = async () => {};
  await assert.rejects(llmOff.generate("North?", "", evidence, check), /PROVIDER_DISABLED/);
  const mock = provider({ LLM_PROVIDER: "mock" });
  assert.equal(validateAnswer(await mock.generate("North?", "", evidence, check), evidence).matches[0].source.page, 2);
  let calls = 0;
  let checks = 0;
  const llm = provider({ GROQ_API_KEY: "synthetic", GROQ_FREE_TIER_CONFIRMED: "true" }, async (url, request) => {
    assert.equal(new URL(String(url)).hostname, "api.groq.com");
    const body = JSON.parse(String(request?.body));
    assert.equal(body.max_completion_tokens, 768);
    assert.equal(body.temperature, 0.6);
    assert.equal(body.response_format.json_schema.strict, true);
    assert.equal(checks, ++calls);
    if (calls === 1) return new Response(null, { status: 503 });
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: '{"status":"clarification","claims":[]}' } }] });
  });
  const before = async () => { checks++; };
  assert.equal(validateAnswer(await llm.generate("North?", "", evidence, before), evidence).answer.status, "clarification");
  await assert.rejects(llm.generate("North?", "", evidence, check), /PROVIDER_RATE_LIMIT/);
  assert.equal(calls, 2);
});

test("G1 provider records sanitized Groq HTTP failures", async () => {
  const evidence = evidenceFor([{ weight: 2, candidates: [candidate] }]);
  const logs: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { logs.push(args.map((value) => String(value)).join(" ")); };
  try {
    const llm = provider({ GROQ_API_KEY: "synthetic-key", GROQ_FREE_TIER_CONFIRMED: "true" }, async () =>
      Response.json({
        error: {
          type: "invalid_request_error", code: "json_validate_failed", param: null,
          message: "PRIVATE_SENTINEL_MESSAGE", failed_generation: "PRIVATE_SENTINEL_GENERATION",
        },
      }, { status: 400, headers: { "x-request-id": "req_synthetic_failure" } }));
    await assert.rejects(llm.generate("North?", "", evidence, async () => {}), /PROVIDER_UNAVAILABLE/);
    const log = logs.join("\n");
    assert.match(log, /"status":400/);
    assert.match(log, /"code":"json_validate_failed"/);
    assert.match(log, /req_synthetic_failure/);
    assert.doesNotMatch(log, /PRIVATE_SENTINEL/);
  } finally { console.error = original; }
});

test("G1 provider records response metadata without model content", async () => {
  const evidence = evidenceFor([{ weight: 2, candidates: [candidate] }]);
  const logs: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { logs.push(args.map((value) => String(value)).join(" ")); };
  try {
    const llm = provider({ GROQ_API_KEY: "synthetic-key", GROQ_FREE_TIER_CONFIRMED: "true" }, async () =>
      Response.json({ choices: [{ finish_reason: "length", message: { content: "PRIVATE_SENTINEL_OUTPUT" } }], usage: { completion_tokens: 768 } }));
    await assert.rejects(llm.generate("North?", "", evidence, async () => {}), /PROVIDER_INVALID_RESPONSE/);
    const log = logs.join("\n");
    assert.match(log, /PROVIDER_RESPONSE_INVALID/);
    assert.match(log, /"finishReason":"length"/);
    assert.doesNotMatch(log, /PRIVATE_SENTINEL/);
  } finally { console.error = original; }
});
