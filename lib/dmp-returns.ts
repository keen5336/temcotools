import type { Delivery, DmpLine } from "./dmp-deliveries";
import type { MarsReturn } from "./mars/sync";
import { isCancelled } from "./dmp-merchandise";

const noteFields = [
  "referenceId", "createTimeStamp", "lastUpdTimeStamp", "lastUpdUserId", "deliveryNoteType",
  "companyName", "poNumber", "workOrderNo", "lineType", "lineNumber", "label",
] as const;
export type NoteMetadata = Partial<Record<typeof noteFields[number], string>>;

export function readNotes(raw: unknown) {
  const notes: string[] = [], noteMetadata: NoteMetadata[] = [];
  if (Array.isArray(raw)) for (const n of raw) {
    if (typeof n?.deliveryNoteText !== "string") continue;
    const meta: NoteMetadata = {};
    for (const k of noteFields) {
      const value = n[k];
      if (typeof value === "string" || typeof value === "number")
        meta[k] = String(value).replaceAll("\0", "").trim();
    }
    notes.push(n.deliveryNoteText.replaceAll("\0", ""));
    noteMetadata.push(meta);
  }
  return { notes, noteMetadata };
}

export function mergeNotes(a: Delivery, b: Delivery) {
  const rows = new Map<string, { text: string; meta: NoteMetadata }>();
  for (const d of [a, b]) d.notes?.forEach((text, i) => {
    const meta = d.noteMetadata?.[i] ?? {};
    const key = JSON.stringify([text, ...noteFields.map(k => meta[k])]);
    rows.set(key, { text, meta });
  });
  return {
    notes: [...rows.values()].map(r => r.text),
    noteMetadata: [...rows.values()].map(r => r.meta),
    reviewSignals: [...new Set([...(a.reviewSignals ?? []), ...(b.reviewSignals ?? [])])],
  };
}

export type ReturnCheck = {
  request: string; model: string; serial: string;
  state: "Matched" | "Missing from export" | "Conflicting evidence" | "No export";
  status?: string; reason?: string;
};
export type UnitLink = {
  kind: "Original" | "Possible replacement"; delivery: string; msn: string; serial: string; request: string;
};

const norm = (s?: string) => (s ?? "").trim().toUpperCase();
// Accept only the machine-generated sentence. A comment mentioning MARS
// or a cancellation is never an instruction to move a physical unit.
export function returnNote(text: string) {
  const match = /^Return Request\s*#\s*([A-Z0-9-]{1,60})\s+created in MARS for item\s*#\s*([A-Z0-9._/-]{1,120})\s*\/\s*serial\s*#\s*([A-Z0-9._/-]{1,120}?)\.?$/i.exec(text.trim());
  if (!match || /^(NO[ _-]?SERIAL|N\/?A|UNKNOWN|NONE|0+|X+)$/i.test(match[3])) return null;
  return { request: norm(match[1]), model: norm(match[2]), serial: norm(match[3]) };
}

type Unit = { d: Delivery; l: DmpLine };
// Order notes are repeated on other attempts, including replacement deliveries.
// Bind the referenced serial across the whole order, never to the enclosing row.
export function linkReturns(deliveries: Delivery[], mars?: MarsReturn[]) {
  const requests = new Map<string, MarsReturn[]>();
  for (const r of mars ?? []) {
    const k = norm(r.requestNumber);
    requests.set(k, [...(requests.get(k) ?? []), r]);
  }
  const orders = new Map<string, Delivery[]>();
  const result: Delivery[] = deliveries.map(d => {
    const copy = { ...d, lines: d.lines.map(l => {
      const line = { ...l };
      delete line.returnChecks;
      delete line.relatedUnit;
      return line;
    }) };
    delete copy.returnChecks;
    return copy;
  });
  for (const d of result) {
    if (!d.order) continue;
    if (!orders.has(d.order)) orders.set(d.order, []);
    orders.get(d.order)!.push(d);
  }
  for (const [order, history] of orders) {
    const units: Unit[] = history.flatMap(d => d.lines.map(l => ({ d, l })));
    const returns = new Map<string, ReturnCheck>();
    for (const d of history) for (const text of d.notes ?? []) {
      const note = returnNote(text);
      if (!note) continue;
      const key = JSON.stringify(note);
      if (!returns.has(key)) {
        const rows = requests.get(note.request) ?? [];
        const r = rows[0];
        const original = units.filter(({ l }) => l.model === note.model && l.serial === note.serial);
        const verified = rows.length === 1 && norm(r.orderNumber) === order &&
          norm(r.modelNumber) === note.model && norm(r.serialNumber) === note.serial &&
          original.every(({ l }) => !l.msn || !norm(r.msNumber) || l.msn === norm(r.msNumber));
        returns.set(key, {
          ...note, state: verified ? "Matched" : !mars ? "No export" : rows.length ? "Conflicting evidence" : "Missing from export",
          ...(verified && { status: r.returnStatus, reason: r.reasonCode }),
        });
      }
      const check = returns.get(key)!;
      d.returnChecks ??= [];
      if (!d.returnChecks.includes(check)) d.returnChecks.push(check);
    }
    for (const check of returns.values()) {
      const originals = units.filter(({ l }) => l.model === check.model && l.serial === check.serial);
      for (const { l } of originals) (l.returnChecks ??= []).push(check);
      if (check.state !== "Matched" || !originals.length) continue;
      const first = originals.filter(({ d }) => d.outcome.startsWith("Delivered"))
        .sort((a, b) => b.d.day.localeCompare(a.d.day))[0];
      if (!first || !first.l.msn || originals.some(({ l, d }) =>
        l.msn !== first.l.msn || d.conflict || isCancelled(d, l) || l.quantity !== 1)) continue;
      // With several identical units, neither a shared MSN nor note placement
      // can tell us which serial replaced which. Only suggest a one-to-one pair.
      const same = units.filter(({ l }) => l.model === check.model);
      if (same.some(({ l }) => !l.serial || !l.msn || l.quantity !== 1)) continue;
      const other = same.filter(({ l }) => l.serial !== check.serial);
      if (!other.length || other.some(({ l, d }) => originals.some(o => o.d.day >= d.day) || d.conflict ||
        isCancelled(d, l) || l.msn === first.l.msn || l.msn !== other[0].l.msn ||
        l.serial !== other[0].l.serial || (d.originalMsn && d.originalMsn !== first.l.msn))) continue;
      if ([...returns.values()].filter(r => r.model === check.model).length !== 1) continue;
      if (!other.some(({ d }) => d.originalMsn === first.l.msn) &&
          !history.some(d => d.reviewSignals?.includes("replacement or exchange"))) continue;
      const target = other.slice().sort((a,b) => a.d.day.localeCompare(b.d.day))[0];
      const unit = ({ d, l }: Unit, kind: UnitLink["kind"]) =>
        ({ kind, delivery: d.id, serial: l.serial, msn: l.msn, request: check.request });
      for (const { l } of originals) l.relatedUnit = unit(target, "Possible replacement");
      for (const { l } of other) l.relatedUnit = unit(first, "Original");
    }
  }
  return result;
}
