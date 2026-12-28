"use client";
import { useState, useRef } from "react";
import { approve, investigate } from "@/app/admin/ai/actions";
import type { Advice, Choice } from "@/lib/ai/policy";
import type { ReviewReport, ResultRow } from "@/lib/property-reviews";

type Draft = Advice & { run: string; model: string; selected: boolean };
export default function Investigator({
  report,
  revision,
  disabled,
  refresh,
  inspect,
}: {
  report: ReviewReport;
  revision: string;
  disabled: boolean;
  refresh: () => Promise<void>;
  inspect: (row: ResultRow) => void;
}) {
  const [items, set] = useState<Draft[]>([]),
    [busy, wait] = useState(""),
    [error, warn] = useState(""),
    [status, tell] = useState(""),
    [open, show] = useState(false);
  const stop = useRef(false);
  const rows = new Map(report.rows.filter((r) => r.needsAnswer).map((r) => [r.version, r]));
  const drafts = items.flatMap((i) => {
    const row = rows.get(i.version);
    return row && (row.finding?.at ?? "") === i.findingAt ? [{ ...i, row }] : [];
  });
  const selected = drafts.filter((i) => i.selected);
  const blocked = !!busy || disabled;
  const edit = (version: string, patch: Partial<Draft>) =>
    set((prev) => prev.map((i) => (i.version === version ? { ...i, ...patch } : i)));
  async function load(run: boolean) {
    warn("");
    tell("");
    show(true);
    stop.current = false;
    try {
      let count = 0;
      do {
        wait(run ? "Investigating batch " + ++count + "…" : "Loading…");
        const r = await investigate(report.id, revision, run);
        if (!r.ok) {
          warn(r.error);
          break;
        }
        const { items, remaining } = r.value;
        set((old) =>
          items.map(
            (i) => old.find((d) => d.version === i.version && d.run === i.run) ?? { ...i, selected: false },
          ),
        );
        tell(items.length + " recommendations · " + remaining + " left to investigate");
        if (!run || !remaining || stop.current) break;
      } while (true);
    } catch {
      warn("Connection interrupted. Load saved recommendations to check progress.");
    } finally {
      wait("");
    }
  }
  async function apply(list: typeof drafts) {
    const docks = list.filter((i) => i.choice === "dock").length;
    if (
      !list.length ||
      list.some((i) => i.choice === "review" || !i.explanation.trim()) ||
      !window.confirm(
        "Send " +
          docks +
          " to Worklist for a dock check and resolve " +
          (list.length - docks) +
          "? Your decision and notes will be recorded.",
      )
    )
      return;
    warn("");
    tell("");
    let done = 0;
    try {
      for (const i of list) {
        wait("Saving " + (done + 1) + " of " + list.length + "…");
        const result = await approve(report.id, revision, {
          run: i.run,
          identity: i.row.identity,
          version: i.version,
          choice: i.choice,
          note: i.explanation,
        });
        if (!result.ok) {
          warn(result.error);
          break;
        }
        done++;
      }
    } catch {
      warn("Connection interrupted. Check the refreshed results before continuing.");
    } finally {
      tell(done + " decisions saved.");
      await refresh();
      wait("");
    }
  }
  return (
    <section className="rounded-xl border border-primary/30 bg-base-100 p-4 no-paper space-y-3">
      <div className="flex flex-wrap gap-3 items-center justify-between">
        <div>
          <h2 className="font-bold">Reconciliation Investigator</h2>
          <p className="text-sm">AI reviews saved evidence. You decide what to send to Worklist or resolve.</p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <button
            className="btn btn-sm btn-ghost"
            disabled={blocked}
            onClick={() => (open ? show(false) : load(false))}
          >
            {open ? "Collapse" : "View saved"}
          </button>
          <button className="btn btn-sm btn-primary" disabled={blocked} onClick={() => load(true)}>
            Investigate outstanding items
          </button>
        </div>
      </div>
      {open && (
        <>
          <p className="text-sm opacity-75">
            Uses the audit snapshot and saved delivery checks. Only structured facts and note signals go to
            OpenRouter. Unchanged results are reused.
          </p>
          <div role="status" className="flex flex-wrap gap-2 items-center text-sm">
            {busy || status}
            {busy.startsWith("Investigating") && (
              <button
                className="btn btn-sm"
                onClick={() => {
                  stop.current = true;
                  tell("Stopping after this batch.");
                }}
              >
                Stop after batch
              </button>
            )}
            {selected.length > 0 && (
              <button
                className="btn btn-sm btn-primary ml-auto"
                disabled={blocked || selected.some((i) => !i.explanation.trim())}
                onClick={() => apply(selected)}
              >
                Approve selected ({selected.length})
              </button>
            )}
          </div>
          {error && (
            <p role="alert" className="alert alert-error">
              {error}
            </p>
          )}
          <div className="max-h-[65vh] overflow-auto divide-y divide-base-300">
            {drafts.map((i) => (
              <fieldset key={i.run + i.version} disabled={blocked} className="py-4 grid md:grid-cols-2 gap-3">
                <div className="space-y-2 text-sm break-words">
                  <b>
                    {i.row.orderNumber || "Unknown order"} · {i.row.sku} · {i.row.lpn || "No LPN"}
                  </b>
                  <p>{i.row.issues.find((a) => a.topic === i.topic)?.reason}</p>
                  <p>{i.evidence.join(" · ")}</p>
                  {i.row.finding && <p>{i.row.finding.note}</p>}
                  <button className="link" onClick={() => inspect(i.row)}>
                    Review item in detail
                  </button>
                </div>
                <div className="space-y-2">
                  <div className="text-xs opacity-75">Suggested by {i.model}</div>
                  <select
                    className="select select-sm select-bordered w-full"
                    aria-label="Proposed action"
                    value={i.choice}
                    onChange={(e) => edit(i.version, { choice: e.target.value as Choice, selected: false })}
                  >
                    <option value="review">Leave open for review</option>
                    <option value="dock">Send to Worklist · Dock check</option>
                    {i.mayResolve && <option value="resolve">Resolve after verifying delivery</option>}
                  </select>
                  <textarea
                    className="textarea textarea-bordered w-full"
                    rows={3}
                    aria-label="Review note"
                    value={i.explanation}
                    maxLength={800}
                    onChange={(e) => edit(i.version, { explanation: e.target.value })}
                  />
                  {i.choice !== "review" && (
                    <div className="flex items-center gap-3 justify-between">
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={i.selected}
                          className="checkbox checkbox-sm"
                          onChange={(e) => edit(i.version, { selected: e.target.checked })}
                        />
                        Select
                      </label>
                      <button
                        className="btn btn-sm btn-outline"
                        disabled={!i.explanation.trim()}
                        onClick={() => apply([i])}
                      >
                        Approve this item
                      </button>
                    </div>
                  )}
                </div>
              </fieldset>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
