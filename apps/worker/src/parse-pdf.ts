import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Page } from "./extract.ts";

export type ParseResult = { pages: Page[] } | { error: string };

export function parsePdf(body: Buffer, signal: AbortSignal): Promise<ParseResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      "--max-old-space-size=256", "--permission",
      "--allow-fs-read=" + fileURLToPath(new URL("../../../", import.meta.url)),
      fileURLToPath(new URL("./parser-process.ts", import.meta.url)),
    ], { signal, env: {}, stdio: ["pipe", "pipe", "ignore"] });
    const parts: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (part: Buffer) => {
      size += part.length;
      if (size > 10 * 1024 * 1024) child.kill();
      else parts.push(part);
    });
    child.stdin.on("error", () => {});
    child.on("error", reject);
    child.on("close", (code) => {
      try {
        if (code !== 0) throw new Error("PARSER_FAILED");
        resolve(JSON.parse(Buffer.concat(parts).toString("utf8")));
      } catch (error) { reject(error); }
    });
    child.stdin.end(body);
  });
}
