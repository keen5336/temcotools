"use client";

import { warehouseCalendarDay } from "@/lib/pick-waves-manifest-core";
import { useEffect, useRef, useState } from "react";
import type { DailyCycle } from "@/lib/daily-cycle";

export default function FinishDay({
  data,
  onClosed,
  historical,
}: { data: DailyCycle } & (
  { historical: true; onClosed?: never } | { historical?: false; onClosed: (cycle: DailyCycle) => void }
)) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");
  // Keep the exact count the admin reviewed, even if polling loads another scan.
  const [review, setReview] = useState<DailyCycle>();
  const [finish, setFinish] = useState(false);
  const [explanation, setExplanation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const displayed = review ?? data;
  const pending = displayed.phases.filter((p) => p.steps.some((s) => !s.done));
  const open = displayed.openCount;
  const explain = finish && open?.count === 0;
  const early = pending.length > 0;
  async function close(confirmedEarly: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/daily-cycle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          day: displayed.day,
          revision: displayed.revision,
          confirmedEarly,
          historical,
          openCount: open
            ? { id: open.id, count: open.count, finish, explanation: explain ? explanation.trim() : "" }
            : undefined,
          reason: confirmedEarly ? reason.trim() : "",
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.closure)
        throw Error(result.error || "Refresh Daily Progress to check the closing status.");
      dialog.current?.close();
      if (historical) window.location.replace("/tools/daily-progress?day=" + displayed.day);
      else onClosed(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refresh to check whether the day closed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className={"btn btn-sm " + (early ? "btn-outline" : "btn-primary")}
        disabled={busy}
        onClick={() => {
          setError("");
          if (historical || early || open) {
            setReview(data);
            dialog.current?.showModal();
          } else void close(false);
        }}
      >
        {busy ? "Closing…" : "Finish day"}
      </button>
      {error && !review && (
        <p role="alert" className="text-sm text-error w-full">
          {error}
        </p>
      )}
      <dialog
        ref={dialog}
        className="modal"
        aria-labelledby="day-close-title"
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        onClose={() => {
          setReview(undefined);
          setFinish(false);
          setExplanation("");
          setError("");
          setReason("");
        }}
      >
        <form
          className="modal-box space-y-4 text-sm text-left"
          onSubmit={(e) => {
            e.preventDefault();
            void close(true);
          }}
        >
          <h2 id="day-close-title" tabIndex={-1} className="text-xl font-bold">
            {historical ? "Close " + displayed.day + "?" : "Close the day early?"}
          </h2>
          <p>
            {displayed.day} · {displayed.percent}% complete · {displayed.done} of {displayed.total} steps
            recorded
          </p>
          {open && (
            <div className="rounded-xl bg-warning/15 p-3">
              <label className="flex gap-2 items-start font-semibold">
                <input
                  type="checkbox"
                  className="checkbox checkbox-sm"
                  checked={finish}
                  onChange={(e) => setFinish(e.target.checked)}
                />
                Also finish the audit count
              </label>
              <p className="mt-2">
                {open.day} · {open.count} {open.count === 1 ? "scan" : "scans"}
              </p>
              <p>
                {finish
                  ? "Scans will be saved. Reconciliation stays separate."
                  : "The count will stay open. Finish it before starting another count."}
              </p>
              {explain && (
                <label className="block mt-2 font-medium">
                  Why are there no scans? (required)
                  <textarea
                    required
                    className="textarea textarea-bordered w-full mt-1"
                    value={explanation}
                    onChange={(e) => setExplanation(e.target.value)}
                    maxLength={1000}
                  />
                </label>
              )}
              <a className="link inline-block mt-1" href={displayed.next.href + "&finish=1"}>
                Review count first →
              </a>
            </div>
          )}
          <p>
            {historical
              ? "This saves the recorded progress for this date. Past days can’t be reopened."
              : "Closing saves today’s progress and clears the next step."}
          </p>
          {early && (
            <div className="rounded-xl bg-base-200 p-3 font-medium">
              <p className="text-xs font-normal mb-1">Unfinished stages</p>
              {pending.map((p) => p.name).join(" · ")}
            </div>
          )}
          <label className="block">
            Reason (optional)
            <textarea
              className="textarea textarea-bordered w-full mt-1"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={1000}
              placeholder="For example, the team finished before tracking started."
            />
          </label>
          {error && (
            <p role="alert" className="text-error">
              {error}
            </p>
          )}
          <div className="modal-action">
            <button type="button" className="btn" disabled={busy} onClick={() => dialog.current?.close()}>
              Keep open
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || (explain && !explanation.trim())}
            >
              {busy ? "Closing…" : finish ? "Finish both" : historical ? "Close day" : "Close day early"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

export function ReopenDay({ day, revision }: { day: string; revision: number }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    const check = () => setExpired(day !== warehouseCalendarDay());
    const timer = window.setInterval(check, 30000);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [day]);
  if (expired) return null;
  async function reopen() {
    if (busy || !window.confirm("Reopen today’s progress? Completed counts and scans will stay as recorded."))
      return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/daily-cycle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ day, revision, reopen: true }),
      });
      const result = await response.json();
      if (!response.ok || !result.reopened) throw Error(result.error || "Refresh to check today’s progress.");
      window.location.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refresh to check today’s progress.");
      setBusy(false);
    }
  }
  return (
    <div>
      <button type="button" className="btn btn-sm btn-outline" disabled={busy} onClick={reopen}>
        {busy ? "Reopening…" : "Reopen day"}
      </button>
      {error && (
        <p role="alert" className="text-error text-sm">
          {error}
        </p>
      )}
    </div>
  );
}
