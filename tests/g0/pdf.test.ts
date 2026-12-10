import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { inspectFixturePdf } from "../../apps/worker/src/g0-pdf.ts";
import { MAX_PDF_BYTES } from "../../packages/shared/src/limits.ts";
import { syntheticPdf, SYNTHETIC_TABLE } from "./synthetic-pdf.ts";

test("PDF.js extracts both physical pages and positioned table cells and renders the table page", async () => {
  const { pages, renderedPage, hasTextInk } = await inspectFixturePdf(syntheticPdf());
  assert.deepEqual(pages.map(({ pageNumber }) => pageNumber), [1, 2]);
  assert.equal(pages[0].items.map(({ text }) => text).join(" "), "ViralLens synthetic fixture");

  const rows = new Map<number, typeof pages[1]["items"]>();
  for (const item of pages[1].items) {
    const row = rows.get(item.y) ?? [];
    row.push(item);
    rows.set(item.y, row);
  }
  const extracted = [...rows.entries()]
    .sort(([left], [right]) => right - left)
    .map(([, row]) => row.sort((left, right) => left.x - right.x).map(({ text }) => text));
  assert.deepEqual(extracted, SYNTHETIC_TABLE);
  assert.equal(renderedPage.subarray(1, 4).toString(), "PNG");
  assert.equal(hasTextInk, true, "render contains visible ink");
  const output = new URL("../../artifacts/g0/", import.meta.url);
  await mkdir(output, { recursive: true });
  await writeFile(new URL("synthetic-table.png", output), renderedPage);
});

test("PDF.js rejects a corrupt file with a valid PDF header", async () => {
  await assert.rejects(
    inspectFixturePdf(new TextEncoder().encode("%PDF-1.4\nnot a PDF body\n")),
    { name: "InvalidPDFException" },
  );
});

test("oversized PDF is rejected before the parser runs", async () => {
  const oversized = new Uint8Array(MAX_PDF_BYTES + 1);
  oversized.set(syntheticPdf());
  await assert.rejects(inspectFixturePdf(oversized), /exceeds 10 MiB/);
});
