import type { Page } from "./extract.ts";

export async function chunkPages(pages: Page[], tokens: (text: string) => Promise<number>) {
  const result: { page: number; ordinal: number; body: string; kind: "text" | "table" }[] = [];
  for (const page of pages) {
    let ordinal = 0;
    const add = (body: string, kind: "text" | "table") => {
      if (result.length >= 1500) throw new Error("CHUNK_LIMIT");
      result.push({ page: page.page, ordinal: ordinal++, body, kind });
    };
    let prose: string[] = [];
    let header = "";
    const flush = async () => {
      let start = 0;
      while (start < prose.length) {
        let end = Math.min(start + 160, prose.length);
        while (end > start && await tokens(prose.slice(start, end).join(" ")) > 180) end--;
        if (end === start) throw new Error("TEXT_LIMIT");
        add(prose.slice(start, end).join(" "), "text");
        if (end === prose.length) break;
        let overlap = end;
        while (overlap > start + 1 && await tokens(prose.slice(overlap - 1, end).join(" ")) <= 32) overlap--;
        start = overlap;
      }
      prose = [];
    };
    for (const line of page.lines) {
      if (line.includes(" | ")) {
        await flush();
        if (!header) header = line;
        const body = header === line ? line : header + "\n" + line;
        if (await tokens(body) <= 220) {
          add(body, "table");
        } else {
          prose.push(...line.match(/\S{1,120}/gu) ?? []);
        }
      } else {
        header = "";
        prose.push(...line.match(/\S{1,120}/gu) ?? []);
      }
    }
    await flush();
  }
  return result;
}
