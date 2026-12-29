// Paycom prints either a label/value pair on one line or an indented value below it.
// Keep line boundaries so a missing field can't swallow the following policy or incident.
type TextItem = { str?: string; transform?: number[]; width?: number };
export function warningLines(items: TextItem[]) {
  const lines: { y: number; parts: TextItem[] }[] = [];
  for (const item of items) {
    if (!item.str?.trim() || !item.transform) continue;
    const y = item.transform[5];
    const row = lines.find((line) => Math.abs(line.y - y) < 2);
    if (row) row.parts.push(item);
    else lines.push({ y, parts: [item] });
  }
  return lines
    .sort((a, b) => b.y - a.y)
    .map(({ parts }) => {
      parts.sort((a, b) => a.transform![4] - b.transform![4]);
      let end = 0,
        line = "";
      for (const part of parts) {
        const x = part.transform![4];
        if (line && x - end > 1) line += " ";
        line += part.str;
        end = x + (part.width ?? 0);
      }
      return line;
    })
    .join("\n");
}

function dateValue(value: string) {
  const m = /^(\d{1,4})[-/](\d{1,2})[-/](\d{1,4})$/.exec(value);
  if (!m) return null;
  const [year, month, day] = m[1].length === 4 ? [m[1], m[2], m[3]] : [m[3], m[1], m[2]];
  if (year.length !== 4) return null;
  const iso = [year, month.padStart(2, "0"), day.padStart(2, "0")].join("-");
  const d = new Date(iso);
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === iso ? iso : null;
}

export function warningFields(text: string, employeeCode: string) {
  const lines = text
    .normalize("NFKC")
    // Both versions of the form use the same field with different captions.
    .replace(
      /\bDISCIPLINE\s*(?:\/\s*DOCUMENT\s*)?TYPE\b(?:\s*\(\s*TERMS\s+ONLY\s+ON\s+PAF\s*\))?/gi,
      "DISCIPLINE TYPE",
    )
    .replace(/(DATE OF INSTANCE)\s*\(OCC[A-Z]+\)/gi, "$1")
    // Some PDF producers join adjacent headings into one text item.
    .replace(
      /[ \t]+(?=(?:FORM DATE|EMPLOYEE NAME & CODE|EE DEPARTMENT|EMPLOYEE LOCATION|DISCIPLINE TYPE|AREA|DATE OF (?:INSTANCE|OCCURRENCE)|WHICH COMPANY POLICY\??|DETAILS)\s*\*?\s*:)/gi,
      "\n",
    )
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const fields = new Map<string, string>();
  const label =
    /^(FORM DATE|EMPLOYEE NAME & CODE|EE DEPARTMENT|DISCIPLINE TYPE|AREA|DATE OF (?:INSTANCE|OCCURRENCE))\s*\*?\s*:\s*(.*)$/i;
  const heading = /^[^:]{1,90}[:?]/;
  for (const [index, line] of lines.entries()) {
    if (/^(?:DETAILS\b|DESCRIPTION OF|DESCRIBE\b|EMPLOYEE COMMITMENT|LIST COACHING)/i.test(line)) break;
    const match = label.exec(line);
    if (!match) continue;
    const key = match[1].toUpperCase();
    if (fields.has(key)) continue;
    let value = match[2];
    let next = index + 1;
    if (!value && lines[next] && !heading.test(lines[next])) value = lines[next++];
    // Long Area choices such as Safety wrap within the parenthetical.
    if (key === "AREA" && value.includes("(") && !value.includes(")")) {
      while (lines[next] && !heading.test(lines[next]) && !value.includes(")") && value.length <= 240)
        value += " " + lines[next++];
      if (!value.includes(")")) value = "";
    }
    fields.set(key, value);
  }
  const code = /^\(\s*([A-Z0-9_-]+)\s*\)/i.exec(fields.get("EMPLOYEE NAME & CODE") ?? "")?.[1];
  if (code && code.toUpperCase() !== employeeCode.toUpperCase()) throw Error("Employee code mismatch");
  const choice = (key: string) => {
    const value = fields.get(key) ?? "";
    return value.length <= 240 && /^[\p{L}\p{N} &,.‘'’()/+_#%–—-]+$/u.test(value) ? value : "";
  };
  return {
    verifiedCode: !!code,
    hasText: lines.length > 0,
    disciplineType: choice("DISCIPLINE TYPE").toUpperCase(),
    area: choice("AREA").toUpperCase(),
    department: choice("EE DEPARTMENT") || null,
    formDate: dateValue(fields.get("FORM DATE") ?? ""),
    instanceDate: dateValue(fields.get("DATE OF INSTANCE") ?? fields.get("DATE OF OCCURRENCE") ?? ""),
  };
}

type PdfPage = {
  getTextContent(): Promise<{ items: TextItem[] }>;
};
type PDF = {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(options: object): {
    destroy(): Promise<void>;
    promise: Promise<{ numPages: number; getPage(i: number): Promise<PdfPage> }>;
  };
};
async function moduleAt(path: string) {
  return import(/* webpackIgnore: true */ /* turbopackIgnore: true */ path);
}
async function readLines(pdf: ArrayBuffer, employeeCode?: string) {
  const reader: PDF = await moduleAt("/warning-reader/pdf.min.mjs");
  reader.GlobalWorkerOptions.workerSrc = "/warning-reader/pdf.worker.min.mjs";
  const task = reader.getDocument({
    data: pdf,
    enableXfa: false,
    isEvalSupported: false,
    useSystemFonts: true,
    verbosity: 0,
    maxImageSize: 16000000,
    useWorkerFetch: false,
  });
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    if (!employeeCode && doc.numPages > 100) throw Error("Select a shorter safety report.");
    for (let i = 1; i <= Math.min(employeeCode ? 3 : 100, doc.numPages); i++) {
      const page = await doc.getPage(i);
      pages.push(warningLines((await page.getTextContent()).items));
      if (!employeeCode) continue;
      const fields = warningFields(pages.join("\n"), employeeCode);
      if (fields.disciplineType && fields.area && fields.instanceDate && fields.verifiedCode) break;
    }
    return pages.join("\n");
  } finally {
    await task.destroy();
  }
}

export async function warningKey(code: string, documentId: string) {
  const data = new TextEncoder().encode("paycom-warning/" + code + "/" + documentId);
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function readWarning(pdf: ArrayBuffer, employeeCode: string) {
  return warningFields(await readLines(pdf, employeeCode), employeeCode);
}

export async function readSafety(file: File) {
  if (file.size > 10_000_000) throw Error("Select a PDF up to 10 MB.");
  return readLines(await file.arrayBuffer());
}
