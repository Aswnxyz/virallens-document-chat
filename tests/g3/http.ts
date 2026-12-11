import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { DocumentSummary, Identity } from "../../packages/shared/src/g1.ts";

export const service = process.env.SMOKE_URL ?? "http://proxy:8080";
export const origin = process.env.APP_ORIGIN!;

export async function ready(provider: string) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const response = await fetch(service + "/health/ready", { signal: AbortSignal.timeout(3000) }).catch(() => null);
    if (response?.ok && (await response.json()).provider === provider) return;
    await delay(750);
  }
  throw new Error("Isolated API readiness timed out");
}
export async function register() {
  const response = await fetch(service + "/api/v1/auth/register", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ email: `g3-${randomUUID()}@example.test`, password: "Synthetic suite password" }),
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, 201, "Register a synthetic owner");
  const owner = await response.json() as Identity;
  const cookie = response.headers.get("set-cookie")!.split(";")[0];
  async function call(path: string, method = "GET", body?: object | FormData | null, expected = 200) {
    const headers = new Headers({ Origin: origin, Cookie: cookie });
    if (body && !(body instanceof FormData)) headers.set("Content-Type", "application/json");
    const response = await fetch(service + "/api/v1" + path, {
      method, headers, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(35_000),
    });
    assert.equal(response.status, expected, `${method} returned an unexpected status`);
    return response;
  }
  async function upload(name: string, bytes: Uint8Array, previous?: { id: string; version: string }) {
    const form = new FormData();
    form.set("pdf", new File([new Uint8Array(bytes)], name, { type: "application/pdf" }));
    if (previous) form.set("expectedLatestVersionId", previous.version);
    const response = await call(previous ? `/documents/${previous.id}/versions` : "/documents", "POST", form, 202);
    return response.json() as Promise<{ id: string; version: string }>;
  }
  async function index(id: string) {
    const deadline = Date.now() + 140_000;
    while (Date.now() < deadline) {
      const row: DocumentSummary = await (await call("/documents/" + id)).json();
      if (row.state !== "pending") {
        assert.equal(row.state, "ready", "Synthetic PDF indexing");
        return row;
      }
      await delay(400);
    }
    throw new Error("Synthetic indexing timed out");
  }
  return { owner, call, upload, index };
}
