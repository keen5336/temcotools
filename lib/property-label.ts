export const labelNames = { standard: "Standard", pick: "Pick / stage", mars: "Send to MARS" };
export type LabelKind = keyof typeof labelNames;
export type LabelData = {
  lpn: string;
  orderNumber: string;
  trackingNumber: string;
  sku: string;
  serialNumber: string;
  customerName: string;
  description: string;
  deliveryDate: string;
  lane: string;
  route: string;
};
export type LabelPreview = {
  data: LabelData;
  activeAuditId?: string;
  suggested: LabelKind | null;
  reason: string;
  history: string;
  canPrint: boolean;
  revision: string;
  hold: boolean;
  operational: LabelKind;
};
export type LabelRequest = { lpn: string; auditId?: string; observationId?: string };
export type PrintSelection = { kind: LabelKind; test: boolean; date: string; lane: string };
export function selectedData(data: LabelData, selection: PrintSelection) {
  const { kind, test, date, lane } = selection;
  return {
    ...data,
    deliveryDate: kind === "mars" ? "" : test ? date : data.deliveryDate,
    lane: kind === "pick" ? (test ? lane : data.lane) : "",
    route: kind === "pick" && (!test || lane === data.lane) ? data.route : "",
  };
}
type Text = {
  x: number;
  y: number;
  width: number;
  height: number;
  value: string;
  center: boolean;
  inverse: boolean;
};
type Box = { x: number; y: number; width: number; height: number };
const clean = (s: string) =>
  s
    .replace(/[\x00-\x1f\x7f^~\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
function description(s: string) {
  const lines: string[] = [];
  let remaining = clean(s).toUpperCase();
  while (remaining && lines.length < 3) {
    const split = remaining.length <= 37 ? remaining.length : remaining.lastIndexOf(" ", 37);
    const n = split > 0 ? split : 37;
    lines.push(remaining.slice(0, n));
    remaining = remaining.slice(n).trim();
  }
  if (remaining) lines[2] = lines[2].slice(0, 34) + "...";
  return lines;
}
// The on-device preview and printer use the same 812 x 1218 dot drawing.
export function drawing(d: LabelData, kind: LabelKind, test: boolean) {
  if (!/^[a-zA-Z0-9._-]{1,29}$/.test(d.lpn)) throw Error("Check the LPN before printing a Code 128 label.");
  const texts: Text[] = [],
    boxes: Box[] = [];
  function text(
    x: number,
    y: number,
    width: number,
    height: number,
    value: string,
    center = false,
    inverse = false,
  ) {
    const safe = clean(value);
    if (safe) texts.push({ x, y, width, height, value: safe, center, inverse });
  }
  const band = (y: number, height: number) => boxes.push({ x: 14, y, width: 784, height });
  const date = d.deliveryDate
    ? d.deliveryDate.slice(5, 7) + "/" + d.deliveryDate.slice(8, 10) + "/" + d.deliveryDate.slice(2, 4)
    : "";
  text(20, 12, 420, 26, "ORDER NUMBER");
  text(20, 43, 420, 83, d.orderNumber);
  text(20, 137, 420, 26, "TRACKING NUMBER");
  text(20, 171, 420, 65, d.trackingNumber);
  text(452, 15, 338, 43, kind === "mars" ? "DESTINATION" : "DELIVERY", true);
  text(445, 80, 350, 145, kind === "mars" ? "MARS" : date || "UNDATED", true);
  band(253, 3);
  if (kind === "mars") {
    band(266, 284);
    text(32, 291, 748, 90, "MARS ITEM", true, true);
    text(32, 405, 748, 122, "SEND TO MARS", true, true);
  } else {
    text(20, 269, 772, 280, d.trackingNumber.slice(-4) || "----", true);
  }
  band(558, 3);
  text(20, 579, 62, 24, "SKU");
  text(82, 574, 503, 61, d.sku);
  text(20, 651, 62, 24, "S/N");
  text(82, 644, 503, 59, d.serialNumber);
  const type = /^00-/i.test(d.lpn) ? "THD" : /^D[A-Z]{2}\d+$/i.test(d.lpn) ? "STH" : "";
  text(600, 573, 181, 126, type, true);
  description(d.description).forEach((line, i) => text(20, 715 + i * 43, 772, 40, line));
  band(852, 3);
  text(20, 864, 770, 48, d.customerName);
  if (kind === "pick") band(920, 100);
  text(24, 930, 558, 82, kind === "mars" ? "DO NOT STAGE" : d.lane || "Not Routed", false, kind === "pick");
  text(599, 939, 180, 66, d.route || "N/A", true, kind === "pick");
  if (test) {
    band(0, 40);
    // Replace both headings so a sample cannot be mistaken for operational instructions.
    for (const t of texts) if (t.y < 40) t.value = "";
    text(20, 3, 772, 34, "TEST PRINT - DO NOT APPLY", true, true);
  }
  // Force Code 128 subset B so every character, including each hyphen, is preserved.
  const modules = 11 * (d.lpn.length + 2) + 13;
  const moduleSize = Math.min(3, Math.floor(780 / (modules + 20)));
  const barcode = {
    x: Math.floor((812 - modules * moduleSize) / 2),
    y: 1038,
    width: modules * moduleSize,
    height: 113,
    moduleSize,
  };
  text(20, 1161, 772, 40, d.lpn, true);
  return { texts: texts.filter((t) => t.value), boxes, barcode };
}
export function renderPropertyLabel(d: LabelData, kind: LabelKind, test = false) {
  const { texts, boxes, barcode: b } = drawing(d, kind, test);
  const fields = boxes.map(
    (box) => "^FO" + box.x + "," + box.y + "^GB" + box.width + "," + box.height + "," + box.height + "^FS",
  );
  for (const t of texts) {
    const w = Math.max(1, Math.floor(Math.min(t.height * 0.84, t.width / (t.value.length * 0.8))));
    // Encode field bytes so arbitrary names and descriptions cannot introduce ZPL commands.
    const hex = Array.from(new TextEncoder().encode(t.value), (n) => "_" + n.toString(16).padStart(2, "0")).join(
      "",
    );
    fields.push(
      "^FO" +
        t.x +
        "," +
        t.y +
        "^A0N," +
        t.height +
        "," +
        w +
        (t.inverse ? "^FR" : "") +
        (t.center ? "^FB" + t.width + ",1,0,C,0" : "") +
        "^FH^FD" +
        hex +
        "^FS",
    );
  }
  fields.push(
    "^FO" + b.x + "," + b.y + "^BY" + b.moduleSize + "^BCN," + b.height + ",N,N,N,N^FD>:" + d.lpn + "^FS",
  );
  return ["^XA^CI28^PW812^LL1218^LH0,0^LS0", ...fields, "^PQ1^XZ"].join("\n");
}
