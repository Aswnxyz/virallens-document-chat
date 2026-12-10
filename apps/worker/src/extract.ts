import { fileURLToPath } from "node:url";
import { getDocument, PasswordResponses } from "pdfjs-dist/legacy/build/pdf.mjs";
import { checkPdfInput } from "./pdf-input.ts";

export type Page = { page: number; text: string; lines: string[] };

export async function extractPages(bytes: Uint8Array): Promise<Page[]> {
  checkPdfInput(bytes);
  const standardFontDataUrl = fileURLToPath(new URL("standard_fonts/", import.meta.resolve("pdfjs-dist/package.json"))).replaceAll("\\", "/");
  const task = getDocument({ data: bytes, enableXfa: false, useWasm: false, useSystemFonts: false, stopAtErrors: true, standardFontDataUrl });
  const pages: Page[] = [];
  let total = 0;
  try {
    const document = await task.promise;
    if (document.numPages > 200) throw new Error("PAGE_LIMIT");
    for (let n = 1; n <= document.numPages; n++) {
      const page = await document.getPage(n);
      const content = await page.getTextContent();
      const items = content.items.flatMap((item) => {
        if (!("str" in item)) return [];
        const text = item.str.trim().replaceAll("\0", "");
        total += text.length;
        if (total > 800_000) throw new Error("TEXT_LIMIT");
        return text ? [{ text, x: item.transform[4], y: Math.round(item.transform[5] / 2) * 2, width: item.width }] : [];
      }).sort((a, b) => b.y - a.y || a.x - b.x);
      const lines: string[] = [];
      let previous: typeof items[number] | undefined;
      for (const item of items) {
        if (!previous || item.y !== previous.y) lines.push(item.text);
        else lines[lines.length - 1] += (item.x - previous.x - previous.width > 16 ? " | " : " ") + item.text;
        previous = item;
      }
      pages.push({ page: n, text: lines.join("\n"), lines });
      page.cleanup();
    }
    if (!pages.some((page) => page.text)) throw new Error("NO_SEARCHABLE_TEXT");
    return pages;
  } catch (error) {
    if (error instanceof Error && error.name === "PasswordException" &&
        "code" in error && (error.code === PasswordResponses.NEED_PASSWORD || error.code === PasswordResponses.INCORRECT_PASSWORD)) {
      throw new Error("ENCRYPTED_PDF");
    }
    throw error;
  } finally {
    await task.destroy();
  }
}
