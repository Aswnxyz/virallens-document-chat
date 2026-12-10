import { MAX_PDF_BYTES } from "../../../packages/shared/src/limits.ts";
import { extractPages } from "./extract.ts";

try {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const part of process.stdin) {
    size += part.length;
    if (size > MAX_PDF_BYTES) throw new Error("PDF_TOO_LARGE");
    parts.push(part);
  }
  const pages = await extractPages(new Uint8Array(Buffer.concat(parts, size)));
  process.stdout.write(JSON.stringify({ pages }));
} catch (error) {
  const code = error instanceof Error ? error.message : "";
  process.stdout.write(JSON.stringify({
    error: ["PAGE_LIMIT", "TEXT_LIMIT", "NO_SEARCHABLE_TEXT", "ENCRYPTED_PDF"].includes(code) ? code : "INVALID_PDF",
  }));
}
