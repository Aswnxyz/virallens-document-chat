import { MAX_PDF_BYTES } from "../../../packages/shared/src/limits.ts";

const PDF_SIGNATURE = new TextEncoder().encode("%PDF-");

export function checkPdfInput(bytes: Uint8Array): void {
  if (bytes.byteLength > MAX_PDF_BYTES) throw new Error("PDF exceeds 10 MiB");
  if (!PDF_SIGNATURE.every((value, offset) => bytes[offset] === value)) {
    throw new Error("Input does not have a PDF signature");
  }
}
