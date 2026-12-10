import assert from "node:assert/strict";
import test from "node:test";
import { loadLocalFixtureEncoder } from "../../packages/server/src/g0-embedding.ts";
import { EMBEDDING_DIMENSION } from "../../packages/shared/src/limits.ts";

test("local MiniLM returns a normalized, finite 384-dimensional vector", async () => {
  const before = process.memoryUsage().rss;
  const encoder = await loadLocalFixtureEncoder();
  try {
    const warmed = process.memoryUsage().rss;
    const output = await encoder("ViralLens synthetic embedding fixture.", {
      pooling: "mean",
      normalize: true,
    });
    assert.deepEqual(output.dims, [1, EMBEDDING_DIMENSION]);
    const vector = Array.from(output.data as Float32Array);
    assert.equal(vector.length, EMBEDDING_DIMENSION);
    assert.ok(vector.every(Number.isFinite));
    const norm = Math.hypot(...vector);
    assert.ok(Math.abs(norm - 1) < 0.0001);
    console.log(JSON.stringify({
      dimensions: vector.length,
      norm,
      rssBeforeLoadBytes: before,
      rssAfterLoadBytes: warmed,
      rssAfterInferenceBytes: process.memoryUsage().rss,
      peakRssKiB: process.resourceUsage().maxRSS,
    }));
  } finally {
    await encoder.dispose();
  }
});
