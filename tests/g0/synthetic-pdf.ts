export const SYNTHETIC_TABLE = [
  ["Region", "Units", "Year"],
  ["North", "42", "2025"],
  ["South", "17", "2025"],
];

export function syntheticPdf(firstPage = "ViralLens synthetic fixture"): Uint8Array {
  const text = firstPage.replace(/[\\()]/g, "\\$&");
  const pageOne = `BT /F1 12 Tf 1 0 0 1 48 740 Tm (${text}) Tj ET\n`;
  const pageTwo = "BT /F1 12 Tf\n" + SYNTHETIC_TABLE.flatMap((row, rowIndex) =>
    row.map((value, columnIndex) =>
      `1 0 0 1 ${48 + columnIndex * 130} ${740 - rowIndex * 22} Tm (${value}) Tj\n`,
    ),
  ).join("") + "ET\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...[pageOne, pageTwo].map((page) => `<< /Length ${Buffer.byteLength(page)} >>\nstream\n${page}endstream`),
  ];

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}
