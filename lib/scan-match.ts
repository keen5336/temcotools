// The value is the identifier understood by the destination (an LPN or
// MARS request). Alternate identifiers only help find that record.
export type ScanTarget = {
  id: string;
  value: string;
  kind: "LPN" | "Request" | "Row";
  serial?: string | null;
  serialAliases?: string[];
  tracking?: string | null;
  msn?: string[];
  sscc?: string | null;
  order?: string | null;
  sku?: string | null;
  detail?: string | null;
  location?: string | null;
};
export type ScanChoice = ScanTarget & { evidence: string[]; ignoredSerialSuffix?: string };
export type CaptureSource = "scanner" | "manual" | "camera";

export const normalized = (v: string) => v.toUpperCase().replace(/[\s-]/g, "");
// Recognized shipping identifiers must never be shortened into a serial.
export function shippingIdentifier(key: string) {
  if (/^(?:00[A-Z0-9]{13}|D[A-Z]{2}\d{9}|C\d{10})$/.test(key)) return "LPN";
  if (/^A[A-Z]SH[A-Z0-9]{6}$/.test(key)) return "MSN";
  if (/^\d{18}$/.test(key)) return "SSCC";
  return null;
}

export function serialSearchKeys(value: string) {
  const key = normalized(value);
  if (!key || key.length > 128 || shippingIdentifier(key)) return [];
  const keys = [key];
  // Only strip from the right. Match a complete saved serial, never a
  // fragment of it. Keep short and non-alphanumeric IDs exact-only.
  if (/^[A-Z0-9]+$/.test(key)) {
    for (let n = key.length - 1; n >= 6; n--) {
      const prefix = key.slice(0, n);
      if (/\d/.test(prefix)) keys.push(prefix);
    }
  }
  return keys;
}

const heading = /(?:^|[\s|,;])((?:S\s*\/\s*N|SN|SERIAL|SER\.?|LPN|MSN|TRACKING|ORDER|REQUEST|SKU|MODEL)(?:\s+(?:NUMBER|NO\.?))?)(?:\s*[:#=]\s*|\s+|$)/gi;
const serialHeading = /^(?:S\s*\/\s*N|SN|SER)/i;

export function labelTokens(text: string, codes: string[] = [], singleLine = false, targets: ScanTarget[] = []) {
  // Only printed text is heuristic. Preserve exact barcode values, including short ones.
  const serials = new Set<string>(), tagged = new Set<string>(), mixed = new Set<string>(), digits = new Set<string>();
  let knownLetters: Set<string> | undefined;
  function add(value: string, group: Set<string>) {
    const chars = value.replace(/[^a-z0-9]/gi, "");
    if (chars.length < 6 || value.length > 500) return;
    if (!/\d/.test(chars)) {
      // A word and a letters-only code look alike. Require an exact saved ID.
      knownLetters ??= new Set(targets.flatMap(t =>
        [t.serial, ...(t.serialAliases ?? []), t.value, t.sscc, t.tracking, t.order, t.sku, ...(t.msn || [])]
          .filter((v): v is string => !!v).map(normalized)));
      if (!knownLetters.has(normalized(value))) return;
    }
    group.add(value);
  }
  let pending = "";
  for (const line of text.slice(0, 4000).split(/[\r\n]+/)) {
    const clean = line.replace(/[‐‑–—−]/g, "-").replace(/\s*-\s*/g, "-").trim();
    if (!clean) continue;
    // A heading can be on its own line, or next to other fields on one line.
    const parts = clean.split(heading);
    for (let i = 0; i < parts.length; i += 2) {
      const name = i ? parts[i - 1] : pending;
      const rest = parts[i].trim();
      pending = rest ? "" : name;
      if (!rest) continue;
      const tokens: string[] = rest.match(/[A-Za-z0-9]+(?:[-./_][A-Za-z0-9]+)*/g) || [];
      const field = singleLine || serialHeading.test(name) ? serials : name ? tagged : null;
      // Recover spaces inside a code without joining arbitrary product descriptions.
      if (field && tokens.length > 1 && tokens.length <= 4 && tokens.join(" ") === rest &&
          tokens.every(t => /\d/.test(t) || t.length <= 3) &&
          (tokens.every(t => t.length < 6) || (tokens[0].length < 6 && /\d/.test(tokens[tokens.length - 1]))))
        add(tokens.join(""), field);
      for (const [index, token] of tokens.entries())
        add(token, field && !index ? field : /[A-Za-z]/.test(token) ? mixed : digits);
    }
  }
  return [...new Set([...codes.map(v => v.trim()), ...serials, ...mixed, ...tagged, ...digits])]
    .filter(t => t && t.length <= 500).slice(0, 40);
}

export function findScanChoices(targets: ScanTarget[], values: string[], combineLabel = false): ScanChoice[] {
  const hits = new Map<string, Set<string>>();
  function hit(id: string, key: string) {
    if (!combineLabel) return;
    if (!hits.has(key)) hits.set(key, new Set());
    hits.get(key)!.add(id);
  }
  const keys = new Set(values.map(normalized).filter(Boolean));
  const exact = new Set<string>();
  const serials = new Map<string, ScanTarget[]>();
  const matches: { choice: ScanChoice; rank: number }[] = [];
  for (const t of targets) {
    const serialValues = [t.serial, ...(t.serialAliases ?? [])].filter((s): s is string => !!s);
    for (const serial of serialValues) {
      const key = normalized(serial);
      if (!serials.has(key)) serials.set(key, []);
      serials.get(key)!.push(t);
    }
    const fields: [string, string | null | undefined][] = [
      [t.kind, t.value], ["SSCC", t.sscc], ["Tracking", t.tracking],
      ...serialValues.map((s): [string, string] => ["Serial", s]),
      ...(t.msn || []).map((m): [string, string] => ["MSN", m]),
      ["Order", t.order], ["SKU", t.sku],
    ];
    const evidence = new Set<string>();
    let rank = 0;
    for (const [field, value] of fields) {
      if (!value || !keys.has(normalized(value))) continue;
      exact.add(normalized(value));
      hit(t.id, normalized(value));
      evidence.add(field + " " + value);
      rank = Math.max(rank, field === "LPN" || field === "Request" ? 5 :
        field === "SSCC" || field === "Serial" ? 4 : field === "SKU" ? 1 : 2);
    }
    if (rank) matches.push({ choice: { ...t, evidence: [...evidence] }, rank });
  }
  // A photo can contain several IDs. Resolve each independently and show
  // every unit tied at the longest match for that particular reading.
  const byId = new Map(matches.map(m => [m.choice.id, m]));
  for (const key of keys) {
    if (exact.has(key)) continue;
    const prefix = serialSearchKeys(key).find(k => serials.has(k));
    if (!prefix) continue;
    for (const t of serials.get(prefix)!) {
      let match = byId.get(t.id);
      if (!match) {
        match = { choice: { ...t, evidence: [] }, rank: 4 };
        byId.set(t.id, match);
        matches.push(match);
      }
      match.rank = Math.max(match.rank, 4);
      hit(t.id, key);
      match.choice.ignoredSerialSuffix = key.slice(prefix.length);
      const note = "Serial " + prefix + " · ignored suffix " + key.slice(prefix.length);
      if (!match.choice.evidence.includes(note)) match.choice.evidence.push(note);
    }
  }
  let candidates;
  if (combineLabel) {
    // Ignore unreadable tokens. A shared model or order may narrow a serial
    // tie. If two IDs disagree, let the operator choose rather than guessing.
    const inputs = [...hits.values()];
    const common = matches.filter(m => inputs.every(ids => ids.has(m.choice.id)));
    candidates = common.length ? common : matches;
  } else {
    // A model can be on hundreds of cartons. Never assume the next open unit.
    const best = Math.max(0, ...matches.map(m => m.rank));
    candidates = matches.filter(m => m.rank === best || (best >= 4 && m.rank >= 4));
  }
  return candidates
    .sort((a,b) => b.rank - a.rank || b.choice.evidence.length - a.choice.evidence.length)
    .map(m => m.choice);
}

export function directMatch(choices: ScanChoice[], value: string) {
  const [only] = choices;
  return choices.length === 1 && only.kind !== "Row" &&
    only.value.toUpperCase() === value.trim().toUpperCase();
}
