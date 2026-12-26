"use client";

import { useEffect, useState } from "react";

type Recording = { id: string; title: string; count: number; relayId: string; revision: number; origin: string; createdAt: string };
type Call = { path: string; method: string; ms: number; at: number; status: number; format: string; source: string;
  issue: string; bytes: number | null; query: unknown; request: unknown; response: unknown };
const endpoint = "/api/admin/relay-debug";
const failed = (e: Call) => e.status >= 400 || !e.status;
const template = (e: Call) => e.method + " " + e.path;

function Timeline({ events }: { events: Call[] }) {
  const [query, search] = useState("");
  const [errors, onlyErrors] = useState(false);
  const [group, collapse] = useState(false);
  const seen = new Set<string>();
  const matches = events.filter(e => {
    if (errors && !failed(e)) return false;
    if (!template(e).toLowerCase().includes(query.trim().toLowerCase())) return false;
    const key = JSON.stringify([template(e), e.status, e.query, e.request, e.response, e.issue]);
    if (group && !failed(e) && seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return <>
    <div className="flex flex-wrap gap-4 items-center text-sm my-5">
      <input type="search" className="input input-sm flex-1 min-w-40" placeholder="Filter method or path" aria-label="Filter method or path" value={query} onChange={e => search(e.target.value)} />
      <label className="flex items-center gap-2"><input className="checkbox checkbox-sm" type="checkbox" checked={errors} onChange={e => onlyErrors(e.target.checked)} />Errors only</label>
      <label className="flex items-center gap-2"><input className="checkbox checkbox-sm" type="checkbox" checked={group} onChange={e => collapse(e.target.checked)} />Hide repeats</label>
    </div>
    <p className="mb-2 text-xs text-base-content/70">{matches.length} of {events.length} calls · {events.filter(failed).length} errors · Times shown on this device</p>
    {matches.map(e => <details key={events.indexOf(e)} className="group border-t border-base-300">
      <summary className="flex cursor-pointer flex-wrap items-center gap-2 py-3 text-xs hover:bg-base-200 md:gap-4">
        <span className="tabular-nums text-base-content/60">{new Date(e.at).toLocaleTimeString()}</span>
        <b className="w-12">{e.method}</b>
        <code className="flex-1 min-w-32 break-all text-sm">{e.path}</code>
        <span className={failed(e) ? "badge badge-sm badge-error" : "badge badge-sm badge-soft badge-success"}>{e.status || "—"} {e.issue}</span>
        <span className="w-16 text-right tabular-nums">{e.ms} ms</span><span className="group-open:rotate-180">⌄</span>
      </summary>
      <div className="rounded-lg bg-base-200 p-4 mb-3">
        <div className="text-xs uppercase tracking-wide">{e.source} · {e.format} {e.bytes !== null && "· " + e.bytes.toLocaleString() + " bytes"}</div>
        {Object.entries({Query: e.query, Request: e.request, Response: e.response}).map(([label, value]) =>
          value != null && <div key={label}><h3 className="font-semibold mt-3 mb-1 text-sm">{label}</h3>
            <pre className="bg-base-100 p-3 rounded-lg text-xs whitespace-pre-wrap break-all">{JSON.stringify(value, null, 2)}</pre></div>)}
      </div>
    </details>)}
  </>;
}

export default function RelayDebugger() {
  const [list, setList] = useState<Recording[]>([]);
  const [id, select] = useState("");
  const [detail, setDetail] = useState<Recording & { events: Call[] }>();
  const [refresh, reload] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    const options = { cache: "no-store" as const, signal: controller.signal };
    async function load() {
      setBusy(true); setError(""); setDetail(undefined);
      const index = await fetch(endpoint, options);
      if (!index.ok) throw Error();
      const { recordings } = await index.json() as { recordings: Recording[] };
      if (controller.signal.aborted) return;
      setList(recordings);
      const current = recordings.find(r => r.id === id) || recordings[0];
      if (!current) return;
      const res = await fetch(endpoint + "/" + current.id, options);
      if (!res.ok) throw Error();
      const data = await res.json();
      if (!controller.signal.aborted) setDetail(data);
    }
    load().catch(() => { if (!controller.signal.aborted) { setList([]); setError("Could not load recordings. Check your administrator session."); } })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [refresh, id]);
  async function remove() {
    if (!detail || !confirm("Delete this recording permanently?")) return;
    try {
      const res = await fetch(endpoint + "/" + detail.id, { method: "DELETE" });
      if (!res.ok) throw Error();
      select(""); reload(v => v + 1);
    } catch { setError("Deletion not confirmed. Refresh before trying again."); }
  }
  return <>
    <div className="flex justify-between items-center gap-2"><h1 className="text-2xl font-bold tracking-tight">Relay Debugger</h1>
      <button className="btn btn-sm" disabled={busy} onClick={() => reload(v => v + 1)}>Refresh</button></div>
    <p className="text-sm my-3 text-base-content/70">Your latest 100 saved recordings from the past 30 days. Values are masked and arrays show one sample. File contents are excluded.</p>
    {error && <div role="alert" className="alert alert-error">{error}</div>}
    <div className="grid gap-5 md:grid-cols-[17rem_minmax(0,1fr)]">
      <aside className="max-h-[55vh] overflow-auto space-y-1">
        {list.map(r => <button key={r.id} onClick={() => select(r.id)} aria-pressed={detail?.id === r.id}
          className="block w-full cursor-pointer rounded-xl border border-transparent text-left bg-base-100 px-4 py-3 hover:border-base-content/20 aria-pressed:border-primary">
          <span className="text-xs uppercase text-primary font-semibold">{r.relayId} · {r.count} calls</span>
          <span className="block font-medium break-words">{r.title}</span>
          <span className="text-xs text-base-content/60">{new Date(r.createdAt).toLocaleString()}</span></button>)}
      </aside>
      <section className="bg-base-100 min-w-0 rounded-xl p-5">
        {busy ? <span role="status">Loading recordings…</span> : detail ? <>
          <div className="flex justify-between items-start gap-2"><div className="min-w-0">
            <h2 className="font-semibold text-xl break-words">{detail.title}</h2>
            <p className="text-sm text-base-content/60 break-all">{detail.origin} · Revision {detail.revision}</p></div>
            <button onClick={remove} className="btn btn-ghost btn-sm text-error">Delete</button></div>
          <Timeline key={detail.id} events={detail.events} />
        </> : !error && <><h2 className="text-lg font-semibold">Record a workflow</h2>
          <ol className="list-decimal pl-5 space-y-2 mt-3 text-sm">
            <li>Run Connect Temco on a supported site and pair as an administrator.</li>
            <li>Choose <b>Debug</b> and <b>Start recording</b>. Perform the task in that tab.</li>
            <li>Press <b>Stop</b>, review the calls, name your recording and save it. Refresh here to see it.</li>
          </ol></>}
      </section>
    </div>
  </>;
}
