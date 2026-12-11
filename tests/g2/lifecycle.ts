import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Conversation, DocumentVersion, Turn } from "../../packages/shared/src/g1.ts";
import { fixturePdf } from "./fixtures.ts";

const service = process.env.SMOKE_URL!;
const origin = process.env.APP_ORIGIN!;
type Accepted = { id: string; version: string };
function session(cookie = "") {
  return (path: string, method = "GET", payload?: object | FormData, headers?: HeadersInit) => {
    const settings = new Headers(headers);
    if (cookie) settings.set("Cookie", cookie);
    if (!settings.has("Origin")) settings.set("Origin", origin);
    if (payload && !(payload instanceof FormData)) settings.set("Content-Type", "application/json");
    return fetch(service + "/api/v1" + path, {
      method, headers: settings, body: payload instanceof FormData ? payload : payload ? JSON.stringify(payload) : undefined,
      signal: AbortSignal.timeout(40_000),
    });
  };
}
async function status(response: Response, expected: number, code?: string) {
  assert.equal(response.status, expected, `${response.url} ${await response.clone().json().then((body) => body?.code ?? "", () => "")}`);
  if (code) assert.equal((await response.clone().json()).code, code);
  return response;
}
async function register() {
  const response = await status(await session()("/auth/register", "POST", {
    email: `g2-${randomUUID()}@example.test`, password: "Synthetic acceptance password",
  }), 201);
  assert.equal((await response.json()).provider, "mock");
  return session(response.headers.get("Set-Cookie")!.split(";")[0]);
}
async function limitedUpload(send: () => Promise<Response>) {
  const response = await send();
  if (response.status !== 429) return response;
  assert.equal((await response.json()).code, "RATE_LIMIT");
  const seconds = Number(response.headers.get("Retry-After"));
  assert.ok(Number.isInteger(seconds) && seconds > 0 && seconds <= 60);
  await delay((seconds + 1) * 1000);
  return send();
}
function multipart(bytes: Uint8Array, version?: string) {
  const form = new FormData();
  if (version) form.set("expectedLatestVersionId", version);
  form.set("pdf", new File([new Uint8Array(bytes)], "fixture.pdf", { type: "application/pdf" }));
  return form;
}
async function pdf(response: Response, original: Uint8Array) {
  await status(response, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.equal(response.headers.get("content-length"), String(original.length));
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("accept-ranges"), "none");
  assert.equal(response.headers.get("content-range"), null);
  assert.equal(response.headers.get("content-disposition"), `attachment; filename="fixture.pdf"; filename*=UTF-8''fixture.pdf`);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), original);
}

const owner = await register();
const stranger = await register();
const original = fixturePdf(["Orchid survey recorded exactly 31 specimens."]);
const upload = await (await status(await owner("/documents", "POST", multipart(original)), 202)).json() as Accepted;
const path = "/documents/" + upload.id;
const versionsPath = path + "/versions";
const history = async () => (await status(await owner(versionsPath), 200)).json() as Promise<DocumentVersion[]>;
async function settled(read = history) {
  const deadline = Date.now() + 90_000;
  do {
    const [version] = await read();
    if (version.state !== "pending") return version;
    await delay(500);
  } while (Date.now() < deadline);
  throw new Error("Indexing did not settle");
}
const chat = async () => (await status(await owner("/conversations", "POST", { documentIds: [upload.id] }), 201)).json() as Promise<Conversation>;
const answer = async (id: string) => (await status(await owner(`/conversations/${id}/messages`, "POST", {
  question: "How many specimens did the Orchid survey record?", turnId: randomUUID(),
}), 200)).json() as Promise<Turn>;
const currentFile = (version: string) => versionsPath + "/" + version + "/file";

assert.equal((await settled()).state, "ready");
const oldChat = await chat();
const oldAnswer = await answer(oldChat.id);
assert.match(oldAnswer.answer.claims.join(" "), /\b31\b/);
const source = `/conversations/${oldChat.id}/citations/${oldAnswer.citations[0].id}/file`;
await pdf(await owner(currentFile(upload.version), "GET", undefined, { Range: "bytes=0-3" }), original);
await status(await stranger(versionsPath), 404);
await status(await stranger(currentFile(upload.version)), 404);
await status(await stranger(path, "DELETE"), 404);
await status(await stranger(versionsPath, "POST", multipart(original, upload.version)), 404);
await status(await stranger(versionsPath + "/" + upload.version + "/retry", "POST"), 404);
await status(await owner(path, "DELETE", undefined, { Origin: "https://outside.invalid" }), 403, "ORIGIN_REQUIRED");
await status(await owner(versionsPath, "POST", multipart(original)), 400, "EXPECTED_VERSION_REQUIRED");

const candidates = [
  fixturePdf(["Orchid survey recorded exactly 73 specimens."]),
  fixturePdf(["Orchid survey recorded exactly 89 specimens."]),
];
const outcomes = await Promise.all(candidates.map((bytes) => owner(versionsPath, "POST", multipart(bytes, upload.version))));
assert.deepEqual(outcomes.map((response) => response.status).sort(), [202, 409]);
await status(outcomes.find((response) => response.status === 409)!, 409, "STALE_DOCUMENT_VERSION");
const winner = outcomes.findIndex((response) => response.status === 202);
const replacement = await outcomes[winner].json() as Accepted;
const storedChat = await (await status(await owner("/conversations/" + oldChat.id), 200)).json() as Conversation;
assert.equal(storedChat.readOnly, true);
assert.equal(storedChat.turns[0].citations[0].historical, true);
await status(await owner("/conversations/" + oldChat.id + "/messages", "POST", {
  question: "How many specimens?", turnId: randomUUID(),
}), 409, "CONVERSATION_READ_ONLY");
await status(await owner(currentFile(upload.version)), 404);
await status(await stranger(source), 404);
await status(await owner(source.replace(oldAnswer.citations[0].id, randomUUID())), 404);
await pdf(await owner(source, "GET", undefined, { Range: "bytes=0-3" }), original);
assert.equal((await settled()).versionId, replacement.version);
await pdf(await owner(currentFile(replacement.version)), candidates[winner]);
const newChat = await chat();
const newAnswer = await answer(newChat.id);
const expected = winner === 0 ? "73" : "89";
assert.ok(newAnswer.answer.claims.join(" ").includes(expected));
assert.equal(newAnswer.answer.claims.join(" ").includes("31"), false);
assert.ok(newAnswer.citations.every((item) => item.version === 2 && !item.historical));

const noText = await (await status(await owner(versionsPath, "POST", multipart(fixturePdf([""]), replacement.version)), 202)).json() as Accepted;
assert.equal((await settled()).errorCode, "NO_SEARCHABLE_TEXT");
await status(await owner("/conversations", "POST", { documentIds: [upload.id] }), 409, "SCOPE_UNAVAILABLE");
await status(await owner(currentFile(replacement.version)), 404);
await status(await owner(versionsPath + "/" + noText.version + "/retry", "POST"), 409, "RETRY_UNAVAILABLE");
await pdf(await owner(source), original);

const tooManyPages = fixturePdf(Array.from({ length: 201 }, () => "Synthetic page."));
const tooLong = await (await status(await limitedUpload(() => owner(versionsPath, "POST", multipart(tooManyPages, noText.version))), 202)).json() as Accepted;
assert.equal((await settled()).errorCode, "PAGE_LIMIT");
const final = await (await status(await limitedUpload(() => owner(versionsPath, "POST", multipart(original, tooLong.version))), 202)).json() as Accepted;
assert.equal((await settled()).state, "ready");
const beforeQuota = await history();
assert.equal(beforeQuota.length, 5);
await status(await limitedUpload(() => owner(versionsPath, "POST", multipart(original, final.version))), 409, "VERSION_LIMIT_REACHED");
assert.deepEqual(await history(), beforeQuota);
await pdf(await owner(source), original);
await status(await owner(path, "DELETE"), 204);
await status(await owner(path), 404);
await status(await owner(versionsPath), 404);
await status(await owner(currentFile(final.version)), 404);
await status(await owner("/conversations/" + oldChat.id), 404);
await status(await owner("/conversations/" + newChat.id), 404);
await status(await owner(source), 404);
const listed = await (await status(await owner("/conversations"), 200)).json();
assert.deepEqual(listed, []);
await status(await owner("/auth/logout", "POST"), 204);
await status(await owner("/auth/me"), 401);
console.log("PASS G2 HTTP: concurrent replacement, immutable history, fresh retrieval, historical citation isolation, failed replacement, page cap, five-version limit, deletion, origin and sessions");
