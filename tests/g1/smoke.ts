import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { syntheticPdf } from "../g0/synthetic-pdf.ts";

const service = process.env.SMOKE_URL!;
const origin = process.env.APP_ORIGIN!;
const expected = process.env.EXPECTED_PROVIDER;
let cookie = "";
async function call(path: string, method = "GET", body?: object | FormData, session = cookie, requestOrigin = origin) {
  const headers = new Headers({ Origin: requestOrigin });
  if (session) headers.set("Cookie", session);
  if (body && !(body instanceof FormData)) headers.set("Content-Type", "application/json");
  return fetch(service + "/api/v1" + path, {
    method, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
    headers, signal: AbortSignal.timeout(35_000),
  });
}
async function expect(response: Response, status: number) {
  assert.equal(response.status, status, JSON.stringify(await response.clone().json().catch(() => ({}))));
  return response;
}
function assertSecurityHeaders(response: Response) {
  for (const [name, value] of [
    ["X-Content-Type-Options", "nosniff"],
    ["Referrer-Policy", "no-referrer"],
    ["X-Frame-Options", "DENY"],
  ]) {
    assert.equal(response.headers.get(name), value, `${response.url} must return exactly one ${name} value`);
  }
}
async function eventually<T>(read: () => Promise<T | undefined>, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  do {
    const result = await read();
    if (result !== undefined) return result;
    await delay(2000);
  } while (Date.now() < deadline);
  throw new Error("Smoke readiness or indexing timed out");
}
function multipart(bytes: Uint8Array, filename: string) {
  const form = new FormData();
  form.append("pdf", new File([new Uint8Array(bytes)], filename, { type: "application/pdf" }));
  return form;
}
async function register() {
  const response = await expect(await call("/auth/register", "POST", {
    email: `smoke-${randomUUID()}@example.test`, password: "G1 synthetic fixture password",
  }, ""), 201);
  const user = await response.json();
  assert.equal(user.provider, expected);
  const header = response.headers.get("Set-Cookie");
  assert.match(header ?? "", /HttpOnly/i);
  return header!.split(";")[0];
}
async function ready(id: string) {
  return eventually(async () => {
    const doc = await (await expect(await call("/documents/" + id), 200)).json();
    if (doc.state === "pending") return undefined;
    return doc;
  }, 190_000);
}

await eventually(async () => {
  const reply = await fetch(service + "/health/ready", { signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (reply?.ok && (await reply.json()).provider === expected) {
    assertSecurityHeaders(reply);
    return true;
  }
}, 75_000);
const web = await fetch(service, { signal: AbortSignal.timeout(20_000) });
assert.equal(web.status, 200);
assertSecurityHeaders(web);
assert.match(await web.text(), /ViralLens/);
const document = syntheticPdf(expected === "groq"
  ? "Education - Jordan Vale earned a Bachelor of Science in Geology."
  : undefined);
assertSecurityHeaders(await expect(await call("/documents", "POST", multipart(document, "synthetic.pdf"), ""), 401));
await expect(await call("/documents", "POST", multipart(document, "synthetic.pdf"), "", "http://invalid.example"), 403);
cookie = await register();
const accepted = await expect(await call("/documents", "POST", multipart(document, "synthetic.pdf")), 202);
const { id } = await accepted.json();
assert.equal((await ready(id)).state, "ready");
const broken = await expect(await call("/documents", "POST", multipart(Buffer.from("%PDF-1.4\ncorrupt"), "corrupt.pdf")), 202);
assert.equal((await ready((await broken.json()).id)).state, "failed");

const chat = await (await expect(await call("/conversations", "POST", { documentIds: [id] }), 201)).json();
const question = { question: "How many units did North record in 2025?", turnId: randomUUID() };
const path = `/conversations/${chat.id}/messages`;
const answer = await (await expect(await call(path, "POST", question), 200)).json();
assert.equal(answer.answer.status, "answered");
assert.match(answer.answer.claims.join(" "), /\b42\b/);
assert.ok(answer.citations.length > 0);
const source = answer.citations.find((citation: { page: number; quote: string }) => citation.page === 2 && /\b42\b/.test(citation.quote));
assert.ok(source, "The cited physical page must contain the expected units");
const replay = await (await expect(await call(path, "POST", question), 200)).json();
assert.deepEqual(replay, answer);
await expect(await call(path, "POST", { ...question, question: "A different question" }), 409);
const saved = await (await expect(await call(`/conversations/${chat.id}`), 200)).json();
assert.equal(saved.turns.length, 1);
const sourcePath = `/conversations/${chat.id}/citations/${source.id}/file`;
for (const range of [undefined, "bytes=0-9"]) {
  const original = await expect(await fetch(service + "/api/v1" + sourcePath, {
    headers: { Cookie: cookie, ...(range ? { Range: range } : {}) },
  }), 200);
  assert.equal(original.headers.get("Content-Type"), "application/pdf");
  assert.equal(original.headers.get("Content-Length"), String(document.byteLength));
  assert.equal(original.headers.get("Cache-Control"), "private, no-store");
  assert.equal(original.headers.get("Accept-Ranges"), "none");
  assert.equal(original.headers.get("Content-Range"), null);
  assertSecurityHeaders(original);
  assert.equal(original.headers.get("Content-Disposition"), `attachment; filename="synthetic.pdf"; filename*=UTF-8''synthetic.pdf`);
  assert.deepEqual(new Uint8Array(await original.arrayBuffer()), document);
}
const other = await register();
await expect(await call("/documents/" + id, "GET", undefined, other), 404);
await expect(await call(`/conversations/${chat.id}`, "GET", undefined, other), 404);
await expect(await call("/conversations", "POST", { documentIds: [id] }, other), 409);
await expect(await call(sourcePath, "GET", undefined, other), 404);
await expect(await call(`/conversations/${chat.id}/citations/${randomUUID()}/file`), 404);
if (expected === "groq") {
  const education = { question: "What educational qualification did Jordan Vale earn?", turnId: randomUUID() };
  const qualified = await (await expect(await call(path, "POST", education), 200)).json();
  assert.equal(qualified.answer.status, "answered");
  assert.match(qualified.answer.claims.join(" "), /\b(?:Bachelor of Science|B\.?Sc\.?)\b/i);
  assert.match(qualified.answer.claims.join(" "), /\bGeology\b/i);
  assert.ok(qualified.citations.some((citation: { page: number; quote: string }) =>
    citation.page === 1 && /Bachelor of Science in Geology/.test(citation.quote)));

  const unsupported = { question: "What salary did Jordan Vale earn in 2025?", turnId: randomUUID() };
  const limited = await expect(await call(path, "POST", unsupported), 429);
  assert.equal((await limited.json()).code, "PROVIDER_RATE_LIMIT");
  const seconds = Number(limited.headers.get("Retry-After"));
  assert.ok(Number.isInteger(seconds) && seconds > 0 && seconds <= 60);
  const afterLimit = await (await expect(await call(`/conversations/${chat.id}`), 200)).json();
  assert.deepEqual(afterLimit.turns.map((turn: { id: string }) => turn.id).sort(),
    [question.turnId, education.turnId].sort());
  await delay((seconds + 1) * 1000);
  const recovered = await (await expect(await call(path, "POST", unsupported), 200)).json();
  assert.equal(recovered.answer.status, "insufficient_evidence");
  assert.deepEqual(recovered.citations, []);
  assert.deepEqual(await (await expect(await call(path, "POST", unsupported), 200)).json(), recovered);
  const afterRetry = await (await expect(await call(`/conversations/${chat.id}`), 200)).json();
  assert.deepEqual(afterRetry.turns.map((turn: { id: string }) => turn.id).sort(),
    [question.turnId, education.turnId, unsupported.turnId].sort());
  console.log("PASS G1 live closure: education cited on page 1, unsupported salary abstained, 429 Retry-After recovery and same-ID replay persisted one turn");
}
await expect(await call("/auth/logout", "POST"), 204);
await expect(await call("/auth/me"), 401);
console.log(`PASS G1 ${expected}: signup, origin, private upload, automatic index, failure, grounded answer, replay, citation bytes and physical page, tenant isolation, logout`);
