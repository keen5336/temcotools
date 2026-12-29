import { readWarning, warningKey } from "./warning-reader";

export type Saved = {
  id: string;
  revision: string;
  employeeName: string;
  employeeCode: string;
  disciplineType: string | null;
  area: string;
  department: string | null;
  formDate: string | null;
  instanceDate: string | null;
};
export type Draft = Saved & {
  source?: Blob;
  disciplineType: string;
  previousRevision: string | null;
  modified?: string;
  verifiedCode: boolean;
  hasText: boolean;
  checked: boolean;
};

export function missingWarningFields(row: Pick<Draft, "area" | "disciplineType">) {
  const missing = [];
  if (row.disciplineType.trim().length < 2) missing.push("Discipline Type");
  if (row.area.trim().length < 2) missing.push("Area");
  return missing;
}

export function canVerifyWarning(row: Draft) {
  return missingWarningFields(row).length === 0;
}

export function setAllVerified(drafts: Draft[], checked: boolean) {
  return drafts.map((row) => ({ ...row, checked: checked && canVerifyWarning(row) }));
}

export type ResponseData = {
  people?: { name: string; code: string }[];
  documents?: { id: string; stamp: string | null; modified?: string }[];
  pdf?: ArrayBuffer;
  error?: string;
  fatal?: boolean;
  type?: string;
};
export class ScanInterrupted extends Error {}

type ScanOptions = {
  ask: (message: object) => Promise<ResponseData>;
  rows: Saved[];
  stopped: () => boolean;
  progress: (text: string, done: number, total: number) => void;
  extract?: typeof readWarning;
};

async function fingerprint(data: ArrayBuffer | string) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

// The signed-in tab holds a single employee's document links at a time.
// Finish that employee before asking for the next list.
export async function scanWarnings({ ask, rows, stopped, progress, extract = readWarning }: ScanOptions) {
  const saved = new Map(rows.map((row) => [row.id, row]));
  const drafts: Draft[] = [];
  const issues: string[] = [];
  const { people } = await ask({ type: "roster" });
  if (!people) throw new ScanInterrupted("No roster was returned. Reconnect Paycom.");
  let checked = 0,
    unchanged = 0,
    found = 0;
  let interruption = "";
  try {
    scan: for (const { code, name } of people) {
      if (stopped()) break;
      const employee = name + " (" + code + ")";
      progress("Checking " + employee, checked, people.length);
      let documents;
      try {
        documents = (await ask({ type: "list", code })).documents;
        if (!documents) throw Error("Missing document list");
      } catch (error) {
        if (error instanceof ScanInterrupted) throw error;
        issues.push(employee + " · Could not check documents");
        continue;
      }
      found += documents.length;
      for (const [index, doc] of documents.entries()) {
        if (stopped()) break scan;
        const id = await warningKey(code, doc.id);
        const previous = saved.get(id);
        let revision = doc.stamp ? await fingerprint(doc.stamp) : null;
        if (previous && revision === previous.revision) {
          unchanged++;
          continue;
        }
        progress(
          employee + " · Reading warning " + (index + 1) + " of " + documents.length,
          checked,
          people.length,
        );
        try {
          const { pdf } = await ask({ type: "read", code, id: doc.id });
          if (stopped()) break scan;
          if (!pdf) throw Error("Missing PDF");
          // Without both listing markers we must read the PDF to compare it.
          if (!revision) {
            revision = await fingerprint(pdf);
            if (previous?.revision === revision) {
              unchanged++;
              continue;
            }
          }
          // PDF.js transfers the buffer to its worker. Keep a browser-only copy for incomplete drafts.
          const source = new Blob([pdf], { type: "application/pdf" });
          const fields = await extract(pdf, code);
          drafts.push({
            id,
            modified: doc.modified,
            employeeName: name,
            employeeCode: code,
            revision,
            previousRevision: previous?.revision ?? null,
            ...fields,
            source: missingWarningFields(fields).length ? source : undefined,
            checked: false,
          });
        } catch (error) {
          if (error instanceof ScanInterrupted) throw error;
          issues.push(employee + " · Could not verify warning " + (index + 1));
        }
      }
      checked++;
    }
  } catch (error) {
    interruption = error instanceof ScanInterrupted ? error.message : "Paycom scan interrupted.";
  }
  return { drafts, issues, checked, total: people.length, found, unchanged, interruption };
}
