import assert from "node:assert/strict";
import test from "node:test";
import { readProviderConfig } from "../../apps/api/src/provider-config.ts";
import { checkPdfInput } from "../../apps/worker/src/pdf-input.ts";
import { MAX_PDF_BYTES } from "../../packages/shared/src/limits.ts";
import { syntheticPdf } from "./synthetic-pdf.ts";

test("synthetic PDF has valid object offsets and passes the upload preflight", () => {
  const bytes = syntheticPdf();
  checkPdfInput(bytes);
  const pdf = new TextDecoder().decode(bytes);
  const xrefOffset = Number(pdf.match(/startxref\n(\d+)\n/)?.[1]);
  assert.equal(pdf.slice(xrefOffset, xrefOffset + 4), "xref");
  const offsets = [...pdf.matchAll(/^(\d{10}) 00000 n /gm)];
  assert.equal(offsets.length, 7);
  for (const [index, offset] of offsets.entries()) {
    assert.ok(pdf.startsWith(`${index + 1} 0 obj`, Number(offset[1])));
  }
});

test("preflight rejects non-PDF and oversized input", () => {
  assert.throws(() => checkPdfInput(new Uint8Array([1, 2, 3])), /PDF signature/);
  const oversized = new Uint8Array(MAX_PDF_BYTES + 1);
  oversized.set(syntheticPdf());
  assert.throws(() => checkPdfInput(oversized), /exceeds 10 MiB/);
});

test("Groq stays disabled without explicit Free-plan confirmation and a non-placeholder key", () => {
  assert.deepEqual(readProviderConfig({}), {
    provider: "groq",
    enabled: false,
    model: "openai/gpt-oss-20b",
    endpoint: "https://api.groq.com/openai/v1/chat/completions",
  });
  assert.match(JSON.stringify(readProviderConfig({
    GROQ_API_KEY: "<example>",
    GROQ_FREE_TIER_CONFIRMED: "true",
  })), /"enabled":false/);
  const config = readProviderConfig({
    GROQ_API_KEY: "synthetic-test-value",
    GROQ_FREE_TIER_CONFIRMED: "true",
  });
  assert.ok(config.provider === "groq" && config.enabled);
  assert.ok(!JSON.stringify(config).includes("synthetic-test-value"));
  assert.deepEqual(readProviderConfig({ LLM_PROVIDER: "mock" }), { provider: "mock" });
  assert.throws(() => readProviderConfig({ LLM_PROVIDER: "unsupported" }), /groq or mock/);
});
