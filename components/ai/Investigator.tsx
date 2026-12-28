"use client";
import { useEffect, useState } from "react";
import { approve, investigate } from "@/app/admin/ai/actions";
import type { Advice } from "@/lib/ai/policy";
import type { ResultRow } from "@/lib/property-reviews";

const choices = {
  dock: "Send to Worklist for a dock check",
  resolve: "Resolve after verifying delivery",
  review: "Keep open for review",
};
type Recommendation = Advice & { run: string; at: string; model: string };
export default function Investigator({
  id,
  row,
  revision,
  disabled,
  refresh,
}: {
  id: string;
  row: ResultRow;
  revision: string;
  disabled: boolean;
  refresh: () => Promise<void>;
}) {
  const [item, set] = useState<Recommendation | null>(null);
  const [note, edit] = useState(""),
    [busy, wait] = useState("Checking saved recommendation…"),
    [error, warn] = useState("");
  const { identity, version } = row;
  const findingAt = row.finding?.at ?? "";
  useEffect(() => {
    let active = true;
    investigate(id, revision, { mode: "saved", identity, version, findingAt })
      .then((r) => {
        if (!active) return;
        if (r.ok) {
          set(r.value);
          edit(r.value?.explanation ?? "");
        } else warn(r.error);
      })
      .catch(() => {
        if (active) warn("Could not load saved advice. Reopen the item.");
      })
      .finally(() => {
        if (active) wait("");
      });
    return () => {
      active = false;
    };
  }, [id, revision, identity, version, findingAt]);
  async function run() {
    if (
      item &&
      note !== item.explanation &&
      !window.confirm("Replace your edited note with a new recommendation?")
    )
      return;
    wait("Checking order records and preparing a recommendation…");
    warn("");
    try {
      const r = await investigate(id, revision, {
        mode: "run",
        identity,
        version,
        findingAt,
        replaceRun: item?.run,
      });
      if (!r.ok) {
        warn(r.error);
        return;
      }
      set(r.value);
      edit(r.value?.explanation ?? "");
    } catch {
      warn("Connection interrupted. Reopen this item to check for a saved result.");
    } finally {
      wait("");
    }
  }
  async function apply() {
    if (
      !item ||
      item.choice === "review" ||
      !note.trim() ||
      !window.confirm(
        choices[item.choice] +
          " for " +
          (row.lpn || row.orderNumber || "this item") +
          "? Your decision and note will be recorded.",
      )
    )
      return;
    wait("Recording your decision…");
    warn("");
    try {
      const r = await approve(id, revision, { run: item.run, identity, version, choice: item.choice, note });
      if (!r.ok) {
        warn(r.error);
        return;
      }
      await refresh();
    } catch {
      warn("Connection interrupted. Refresh reconciliation before trying again.");
    } finally {
      wait("");
    }
  }
  return (
    <fieldset
      disabled={disabled || !!busy}
      className="rounded-xl border border-primary/30 bg-base-200 p-4 space-y-3 mb-3 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-bold text-base">AI recommendation</h3>
          <p>
            Check this order in connected WMS and {row.kind === "STH" ? "Ship to Home" : "DMP"} tabs, plus saved
            scans and MARS. No changes until you confirm.
          </p>
        </div>
        <button className="btn btn-primary btn-sm" onClick={run}>
          {item ? "Check again" : "Get recommendation"}
        </button>
      </div>
      {busy && <p role="status">{busy}</p>}
      {error && (
        <p role="alert" className="alert alert-error">
          {error}
        </p>
      )}
      {item && (
        <div className="space-y-2 border-t border-base-300 pt-3">
          <div className="text-xs opacity-70">
            {item.model} · {new Date(item.at).toLocaleString("en-US", { timeZone: "America/Chicago" })} CT
          </div>
          <p className="font-semibold text-base">{choices[item.choice]}</p>
          <p>{item.explanation}</p>
          <ul className="grid gap-1 sm:grid-cols-2">
            {item.evidence.map((v, i) => (
              <li className="break-words" key={i}>
                · {v}
              </li>
            ))}
          </ul>
          {item.choice !== "review" && (
            <>
              <label className="block">
                Decision note
                <textarea
                  value={note}
                  onChange={(e) => edit(e.target.value)}
                  maxLength={800}
                  rows={2}
                  className="textarea textarea-bordered w-full mt-1"
                />
              </label>
              <button className="btn btn-sm btn-outline" disabled={!note.trim() || !!error} onClick={apply}>
                {item.choice === "resolve" ? "Confirm resolution" : "Confirm dock check"}
              </button>
            </>
          )}
          <p className="text-xs opacity-75">Use the regular review options below to choose a different action.</p>
        </div>
      )}
    </fieldset>
  );
}
