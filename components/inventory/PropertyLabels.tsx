"use client";

import { useEffect, useRef, useState } from "react";
import JsBarcode from "jsbarcode";
import { useLabelConfiguration, type OperatorPrinter } from "@/components/labels/useLabelConfiguration";
import { sendLabel } from "@/lib/label-printing";
import {
  drawing,
  labelNames,
  selectedData,
  type LabelKind,
  type LabelPreview,
  type PrintSelection,
} from "@/lib/property-label";

const key = "temco.audit.auto-print";
async function api<T>(body: object): Promise<T> {
  const res = await fetch("/api/property-labels", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error || "Check the printer and refresh.");
  return data;
}
type Ticket = { message: string; id?: string; printer: OperatorPrinter; zpl: string };
async function deliver(body: object, relay: boolean) {
  const ticket = await api<Ticket>(body);
  if (!ticket.id) return ticket.message;
  try {
    await sendLabel(ticket.printer, ticket.zpl + "\x04", relay);
  } catch (e) {
    await api({ action: "finish", id: ticket.id, status: "uncertain" }).catch(() => {});
    throw e;
  }
  try {
    await api({ action: "finish", id: ticket.id, status: "sent" });
  } catch {
    throw Error("Sent, but history is unconfirmed. Check printer before reprinting.");
  }
  return ticket.message + " sent to " + ticket.printer.name;
}
function Preview({ preview, selection }: { preview: LabelPreview; selection: PrintSelection }) {
  const data = selectedData(preview.data, selection);
  const { texts, boxes, barcode: b } = drawing(data, selection.kind, selection.test);
  const barcode = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (barcode.current)
      JsBarcode(barcode.current, data.lpn, {
        format: "CODE128B",
        margin: 0,
        width: b.moduleSize,
        height: b.height,
        displayValue: false,
      });
  }, [data.lpn, b.moduleSize, b.height]);
  return (
    <svg
      role="img"
      aria-label={"Label preview for " + data.lpn}
      viewBox="0 0 812 1218"
      className="mx-auto block bg-white text-black rounded-md shadow-sm w-auto max-w-full h-[43dvh] sm:h-[60dvh]"
    >
      {boxes.map((box, i) => (
        <rect key={i} {...box} fill="black" />
      ))}
      {texts.map((t, i) => (
        <text
          key={i}
          fill={t.inverse ? "white" : "black"}
          fontFamily="Arial, sans-serif"
          fontWeight="bold"
          x={t.center ? t.x + t.width / 2 : t.x}
          y={t.y + t.height * 0.86}
          textAnchor={t.center ? "middle" : "start"}
          fontSize={t.height * 1.12}
          textLength={Math.min(t.width, t.value.length * t.height * 0.54)}
          lengthAdjust="spacingAndGlyphs"
        >
          {t.value}
        </text>
      ))}
      <g transform={`translate(${b.x},${b.y})`}>
        <svg ref={barcode} />
      </g>
    </svg>
  );
}
export function usePropertyLabels(auditId?: string) {
  const config = useLabelConfiguration("property");
  const [auto, setAuto] = useState(true);
  useEffect(() => {
    try {
      setAuto(localStorage.getItem(key) !== "false");
    } catch {
      /* optional device setting */
    }
  }, []);
  const [lpn, setLpn] = useState("");
  const [preview, setPreview] = useState<LabelPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");
  const [choice, setChoice] = useState<PrintSelection>({ kind: "standard", test: false, date: "", lane: "" });
  const [last, setLast] = useState("");
  const [notice, setNotice] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (lpn && !dialog.current?.open) dialog.current?.showModal();
  }, [lpn]);
  async function open(value: string) {
    if (lock.current) return;
    setLpn(value);
    setSent("");
    setError("");
    setPreview(null);
    lock.current = true;
    setBusy(true);
    try {
      const plan = await api<LabelPreview>({ action: "preview", lpn: value, auditId });
      setPreview(plan);
      setChoice({ kind: plan.operational, test: plan.hold, date: plan.data.deliveryDate, lane: plan.data.lane });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function print() {
    if (!preview || lock.current || !config.printer) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const msg = await deliver(
        {
          action: "print",
          lpn,
          auditId,
          selection: choice,
          printerId: config.printerId,
          revision: preview.revision,
        },
        config.relayEnabled,
      );
      setSent(msg);
      if (lpn === last) setNotice(msg);
    } catch (e) {
      setError((e as Error).message);
      setPreview(null);
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  async function afterScan(
    value: string,
    observationId: string,
    duplicate: boolean,
    kind: string,
    reason: string,
    date: string,
  ) {
    setLast(value);
    setNotice("");
    if (!value) return;
    if (duplicate) {
      setNotice("Repeat · no automatic print");
      return;
    }
    if (kind === "hold") {
      setNotice(reason);
      return;
    }
    if (!kind && !date) {
      setNotice("No label needed");
      return;
    }
    if (!auto || !config.printer) {
      setNotice((reason ? reason + " · " : "") + (!auto ? "Auto-print off" : "Choose a printer to print"));
      return;
    }
    setNotice("Checking label…");
    try {
      setNotice(
        await deliver(
          { action: "auto", auditId, lpn: value, observationId, printerId: config.printerId },
          config.relayEnabled,
        ),
      );
    } catch (e) {
      setNotice("Scan saved · " + (e as Error).message);
    }
  }
  const button = (value: string, title = "Print label") => (
    <button type="button" className="btn btn-sm btn-outline min-h-9" disabled={busy} onClick={() => open(value)}>
      {title}
    </button>
  );
  const settings = (
    <div className="flex items-center flex-wrap gap-2 text-sm">
      <select
        className="select select-sm min-w-0 flex-1"
        aria-label="Label printer"
        value={config.printerId}
        disabled={busy}
        onChange={(e) => config.setPrinterId(e.target.value)}
      >
        <option value="">
          {config.loading ? "Loading…" : config.printers.length ? "Choose printer" : "No active printers"}
        </option>
        {config.printers.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <label className="inline-flex items-center gap-2">
        <input
          className="checkbox checkbox-sm"
          type="checkbox"
          checked={config.relayEnabled}
          disabled={busy}
          onChange={(e) => config.setRelayEnabled(e.target.checked)}
        />
        Use relay
      </label>
      {config.error && <p role="alert">{config.error}</p>}
    </div>
  );
  const toggle = (
    <label className="flex gap-2 items-center text-sm font-semibold">
      <input
        type="checkbox"
        className="toggle toggle-success toggle-sm"
        checked={auto}
        onChange={(e) => {
          setAuto(e.target.checked);
          try {
            localStorage.setItem(key, String(e.target.checked));
          } catch {
            /* optional */
          }
        }}
      />
      Auto-print
    </label>
  );
  const testRequired = !!preview && (preview.hold || choice.kind !== preview.operational);
  const invalid = choice.kind === "pick" && (!choice.date || !/^STG-\d{1,2}-[A-E]$/.test(choice.lane));
  return {
    afterScan,
    button,
    opened: !!lpn,
    settings,
    toggle,
    controls: (
      <div className="flex justify-between gap-2 items-center">
        {toggle}
        {last && button(last, "View label")}
      </div>
    ),
    status: notice ? (
      <p className="text-sm font-semibold break-words" role="status">
        {notice}
      </p>
    ) : null,
    dialog: lpn ? (
      <dialog
        className="modal"
        ref={dialog}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        onClose={() => setLpn("")}
        aria-label="Print label"
      >
        <div className="modal-box w-[96vw] max-w-2xl max-h-[96dvh] p-4 space-y-3">
          <div className="flex justify-between items-center gap-2">
            <div>
              <h2 className="font-bold text-lg">Print label</h2>
              <p className="text-sm font-mono">{lpn}</p>
            </div>
            <button className="btn btn-sm" disabled={busy} onClick={() => dialog.current?.close()}>
              Close
            </button>
          </div>
          {error && (
            <p className="alert alert-warning" role="alert">
              {error}
            </p>
          )}
          {busy && !preview && <p>Loading label…</p>}
          {preview && (
            <div className="grid sm:grid-cols-2 items-center gap-4">
              <div className="rounded-lg bg-base-200 p-2">
                <Preview preview={preview} selection={choice} />
              </div>
              <div className="space-y-3 text-sm">
                <p className="font-medium">4 × 6 in · 203 dpi</p>
                {preview.reason && <p>{preview.reason}</p>}
                {preview.history && <p className="text-xs opacity-80">{preview.history}</p>}
                {sent ? (
                  <p role="status" className="alert alert-success">
                    {sent}
                  </p>
                ) : (
                  <>
                    <label className="block">
                      Label style
                      <select
                        aria-label="Label style"
                        className="select w-full"
                        value={choice.kind}
                        disabled={busy}
                        onChange={(e) => {
                          const kind = e.target.value as LabelKind;
                          setChoice({
                            ...choice,
                            kind,
                            test: choice.test || preview.hold || kind !== preview.operational,
                          });
                        }}
                      >
                        {Object.entries(labelNames).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex gap-2 items-center">
                      <input
                        className="checkbox checkbox-sm"
                        type="checkbox"
                        checked={choice.test}
                        disabled={testRequired || busy}
                        onChange={(e) =>
                          setChoice({
                            ...choice,
                            test: e.target.checked,
                            date: preview.data.deliveryDate,
                            lane: preview.data.lane,
                          })
                        }
                      />
                      Marked test print
                    </label>
                    {choice.test && <p className="text-xs">Samples do not change audit print decisions.</p>}
                    {choice.test && choice.kind !== "mars" && (
                      <label className="block">
                        Sample delivery date
                        <input
                          type="date"
                          className="input w-full"
                          value={choice.date}
                          disabled={busy}
                          onChange={(e) => setChoice({ ...choice, date: e.target.value })}
                        />
                      </label>
                    )}
                    {choice.test && choice.kind === "pick" && (
                      <label className="block">
                        Sample lane
                        <input
                          className="input w-full"
                          placeholder="STG-10-A"
                          maxLength={12}
                          value={choice.lane}
                          disabled={busy}
                          onChange={(e) => setChoice({ ...choice, lane: e.target.value.toUpperCase() })}
                        />
                      </label>
                    )}
                    {choice.kind === "mars" && (
                      <p>This prints a routing label only. MARS submission stays manual.</p>
                    )}
                    {choice.kind !== "mars" && !choice.date && (
                      <p className="text-warning">No confirmed delivery date.</p>
                    )}
                    {preview.canPrint ? settings : <p>Dev preview only. Printers are disabled.</p>}
                    <button
                      type="button"
                      className="btn btn-primary w-full"
                      disabled={busy || !config.printer || invalid || !preview.canPrint}
                      onClick={print}
                    >
                      {busy
                        ? "Sending…"
                        : choice.test
                          ? "Print test label"
                          : preview.history
                            ? "Reprint label"
                            : "Print label"}
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </dialog>
    ) : null,
  };
}
