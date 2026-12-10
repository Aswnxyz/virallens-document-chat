import { fileURLToPath } from "node:url";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { checkPdfInput } from "./pdf-input.ts";

export async function inspectFixturePdf(bytes: Uint8Array) {
  checkPdfInput(bytes);
  const standardFontDataUrl = fileURLToPath(
    new URL("standard_fonts/", import.meta.resolve("pdfjs-dist/package.json")),
  ).replaceAll("\\", "/");
  const task = getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: false, standardFontDataUrl });
  try {
    const document = await task.promise;
    const pages = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const page = await document.getPage(pageNumber);
      const text = await page.getTextContent();
      const items = text.items.flatMap((item) =>
        "str" in item && item.str.trim()
          ? [{ text: item.str.trim(), x: item.transform[4], y: item.transform[5] }]
          : [],
      );
      pages.push({ pageNumber: page.pageNumber, items });
    }
    const lastPage = await document.getPage(document.numPages);
    const viewport = lastPage.getViewport({ scale: 1 });
    const { canvas, context } = document.canvasFactory.create(viewport.width, viewport.height);
    await lastPage.render({ canvas, canvasContext: context, viewport }).promise;
    const { width, height } = viewport;
    const pixels = context.getImageData(0, 0, width, height).data;
    const hasTextInk = pixels.some((value: number, index: number) =>
      index % 4 === 0 && value < 128 && pixels[index + 3] > 0,
    );
    return { pages, renderedPage: canvas.toBuffer("image/png"), hasTextInk };
  } finally {
    await task.destroy();
  }
}
