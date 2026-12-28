// Reduce the two observed DMP exception formats to identifiers only. The sync report
// keeps note text separately. Reconciliation consumes only these signals.
export type ExceptionEvidence = {
  skus: string[];
  services: string[];
  incomplete: boolean;
  haulAwayDetail: boolean;
};

export function exceptionEvidence(notes: unknown, work: unknown): ExceptionEvidence {
  const skus = new Set<string>();
  const services = new Set<string>();
  let incomplete = !Array.isArray(notes);
  let haulAwayDetail = false;
  if (Array.isArray(work)) {
    for (const line of work) {
      if (typeof line?.skuNbr === "string" && /^\d{4,14}$/.test(line.skuNbr) && /^M\d+$/.test(line.modelNbr))
        services.add(line.skuNbr);
    }
  }
  if (Array.isArray(notes))
    for (const note of notes) {
      if (typeof note?.deliveryNoteText !== "string") {
        incomplete = true;
        continue;
      }
      const text = note.deliveryNoteText.trim();
      const match = /^EXCEPTION-(\d{4,14})-\S/i.exec(text);
      if (match) skus.add(match[1]);
      else if (/^EXCEPTION\b/i.test(text)) incomplete = true;
      if (/"statusCode"\s*:\s*"EXCEPTION"/i.test(text)) {
        try {
          const d = JSON.parse(text.slice(text.indexOf("{")));
          if (d.statusCode !== "EXCEPTION" || typeof d.sku !== "string" || !/^\d{4,14}$/.test(d.sku))
            throw Error();
          skus.add(d.sku);
          if (d.sku === "174602" && /haul away/i.test(d.skuDescription)) haulAwayDetail = true;
        } catch {
          incomplete = true;
        }
      }
    }
  return { skus: [...skus].sort(), services: [...services].sort(), incomplete, haulAwayDetail };
}

// Free text can only add a reason to review. It never proves delivery.
export function reviewSignals(notes: unknown) {
  if (!Array.isArray(notes)) return [];
  const flags = new Set<string>();
  for (const note of notes) {
    const text = note?.deliveryNoteText;
    if (typeof text !== "string") continue;
    if (/\b(exchange|replacement|replaced)\b/i.test(text)) flags.add("replacement or exchange");
    if (/dock (?:search|check)|(?:could not|couldn't|unable to) locate/i.test(text))
      flags.add("location problem");
    if (/manually rescheduled|route planner/i.test(text)) flags.add("manual routing");
    if (/wrong size|\bre-?order(?:ed)?\b/i.test(text)) flags.add("size change or reorder");
    if (/partial delivery|short ship/i.test(text)) flags.add("partial shipment");
    if (/hook[ -]?up/i.test(text)) flags.add("hookup");
  }
  return [...flags].sort();
}
