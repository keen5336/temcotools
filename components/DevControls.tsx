"use client";

import { useEffect, useState } from "react";
import { devControl } from "@/app/configuration/dev-actions";

const actions = {
  sync: ["Refresh test copy", "REPLACE COPY", "Replace all test data with a fresh snapshot of production. This discards test edits. Nothing is sent back to production."],
  live: ["Switch to Live", "USE LIVE", "Everyone on dev will read and change real production warehouse records. Relay actions can affect WMS and printers. Returning to the copy will not undo live changes."],
  copy: ["Return to test copy", "USE COPY", "Reconnect everyone to the saved test copy and limit relays to inventory and DMP reads. Live changes stay in production."],
  restart: ["Restart dev services", "RESTART DEV", "Briefly disconnect dev users and restart the dev application and any running dev relays. Both databases and production services stay up."],
} as const;
type Action = keyof typeof actions;
type Status = NonNullable<Awaited<ReturnType<typeof devControl>>["status"]>;

export default function DevControls({ mode }: { mode: "copy" | "live" }) {
  const [state, setState] = useState<Status>();
  const [choice, choose] = useState<Action>();
  const [confirmation, confirm] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (pending || (state && !state.busy)) return;
    let active = true;
    const timer = setTimeout(() => {
      devControl().then(result => {
        if (!active) return;
        if (result.status) setState(result.status);
        else setError(result.error);
      }).catch(() => { if (active) setError("Dev services are reconnecting. Reload to check progress or sign in again."); });
    }, state ? 3000 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [pending, state]);

  async function submit() {
    if (!choice || !state || pending) return;
    setPending(true);
    try {
      const response = await devControl({ action: choice, revision: state.revision, confirmation });
      if (response.status) {
        setState(response.status);
        choose(undefined);
        confirm("");
      } else setError(response.error);
    } catch { setError("Request status unknown. Reload to check before trying again."); }
    finally { setPending(false); }
  }
  const available: Action[] = mode === "copy" ? ["sync", "live", "restart"] : ["copy", "restart"];
  return <section id="development" className="scroll-mt-16 rounded-2xl border border-base-300 bg-base-100 p-5 space-y-4">
    <div className="flex items-center justify-between gap-2 flex-wrap">
      <h2 className="text-xl font-semibold">Development environment</h2>
      <span className={mode === "live" ? "badge badge-error" : "badge badge-info"}>{mode === "live" ? "Live warehouse" : "Test copy"}</span>
    </div>
    <p className="text-sm">{mode === "copy" ? "Changes stay in dev. Only WMS inventory and DMP reads are enabled. Printing is offline." : "Everyone using dev can change real warehouse records according to their permissions."} Use your existing warehouse password. Refresh the copy to pick up account changes. Dev MCP needs its own approval.</p>
    {state && <div className="text-sm bg-base-200 rounded-xl p-3">
      <div>Last copy · {state.synced ? new Date(state.synced).toLocaleString() : "None"}</div>
      <div className="text-xs opacity-70 break-all">Build · {state.build}</div>
      <div role="status" className="mt-2 font-medium">{state.busy && <span className="loading loading-spinner loading-xs mr-2" />}{state.message}</div>
    </div>}
    {error || (state && state.mode !== mode) ? <div className="alert alert-warning">{error || "Database changed. Reload before continuing."} <a href="/configuration#development" onClick={e => { e.preventDefault(); location.reload(); }} className="link">Reload</a></div>
    : !state ? <span className="loading loading-spinner" aria-label="Checking dev services" />
    : state.busy ? <p className="text-sm">Dev may briefly disconnect. Reload when it comes back.</p>
    : choice ? <div className="space-y-3">
      <h3 className="font-semibold">{actions[choice][0]}</h3>
      <p className={choice === "live" ? "alert alert-error" : "alert alert-warning"}>{actions[choice][2]}</p>
      {choice !== "restart" && <p className="text-sm">All dev users will need to sign in again and reconnect dev MCP.</p>}
      <label className="block text-sm">Type <strong>{actions[choice][1]}</strong> to confirm
        <input className="input input-bordered block mt-2" autoComplete="off" value={confirmation} onChange={e => confirm(e.target.value)} />
      </label>
      <div className="flex gap-2">
        <button className="btn btn-ghost" disabled={pending} onClick={() => { choose(undefined); confirm(""); }}>Cancel</button>
        <button className={choice === "live" ? "btn btn-error" : "btn btn-primary"} disabled={pending || confirmation !== actions[choice][1]} onClick={submit}>{actions[choice][0]}</button>
      </div>
    </div> : <div className="flex flex-wrap gap-2">{available.map(key =>
      <button key={key} className={key === "live" ? "btn btn-outline btn-error" : "btn btn-outline"} onClick={() => choose(key)}>{actions[key][0]}</button>
    )}</div>}
  </section>;
}
