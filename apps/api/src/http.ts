import type { Response } from "express";

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter?: string;

  constructor(status: number, code: string, retryAfter?: string) {
    super(code);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export function limiter(max: number, windowMs: number) {
  const counts = new Map<string, { count: number; until: number }>();
  return (key: string) => {
    const now = Date.now();
    const entry = counts.get(key);
    if (entry && entry.until > now) {
      if (entry.count >= max) throw new HttpError(429, "RATE_LIMIT", String(Math.ceil((entry.until - now) / 1000)));
      entry.count++;
      return;
    }
    if (counts.size >= 4096) {
      for (const [id, count] of counts) if (count.until <= now) counts.delete(id);
      if (counts.size >= 4096) throw new HttpError(429, "RATE_LIMIT", "60");
    }
    counts.set(key, { count: 1, until: now + windowMs });
  };
}

export function sendPdf(res: Response, body: Buffer, filename: string) {
  const safeAscii = filename.replace(/[^A-Za-z0-9._ -]/g, "_");
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  // End directly so Express does not perform conditional or partial body handling.
  res.status(200).set({
    "Content-Type": "application/pdf",
    "Content-Length": String(body.length),
    "Content-Disposition": `attachment; filename="${safeAscii}"; filename*=UTF-8''${encoded}`,
    "Accept-Ranges": "none",
  }).end(body);
}
