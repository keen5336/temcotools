"use client";

import type { DmpLaunch } from "@/lib/dmp-relay";
import DmpSyncPanel from "./DmpSyncPanel";
import { useCallback, useEffect, useState } from "react";
import type { RelayConnection, RelayStatus } from "@/lib/api-relay/types";
import { column, columns, followUp, lookupNames, parseLookup, type Check, type Lookup, type LookupKind, type Summary } from "@/lib/dmp-core";

const kinds = Object.keys(lookupNames) as LookupKind[];
const headings = Object.keys(columns) as (keyof typeof columns)[];
const limit = 30;
function timestamp(value: string) {
  return new Date(value).toLocaleString("en-US", { timeZone: "America/Chicago", month:"short", day:"numeric",
    year:"numeric", hour:"numeric", minute:"2-digit", second:"2-digit", timeZoneName:"short" });
}
function stateLabel(result: Summary) {
  if (result.state === "empty") return "Empty list";
  if (result.state === "unmapped") return "Check format";
  if (result.state === "partial") return "Check coverage";
  return result.rowCount === 1 ? "1 row" : result.rowCount + " rows";
}

export default function DmpManager({history, today, copy, launch, initialDispatch, showSth}: {showSth?: boolean; initialDispatch?: string; launch: DmpLaunch | null; history: Summary[]; today: string; copy: boolean}) {
  const [sync,setSync]=useState(true);
  const [recent, setRecent] = useState(history);
  const [form, setForm] = useState<Lookup>({ kind: "date", query: today });
  const [connections, setConnections] = useState<RelayConnection[]>([]);
  const [chosen, setChosen] = useState("");
  const [status, setStatus] = useState("Checking connection…");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [check, setCheck] = useState<Check>();
  const [saved, setSaved] = useState(false);
  const connected = launch
    ? connections.find(c => c.id === launch.connectionId && c.origin === launch.openerOrigin)
    : connections.find(c => c.id === chosen) ?? (connections.length === 1 ? connections[0] : null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/api-relay/status", { method: "POST", body:"{}", headers: {"Content-Type":"application/json"} });
      if (!res.ok) throw Error();
      const data: RelayStatus = await res.json();
      const tabs = data.connections.filter(c => c.relayId === "dmp" && c.ready && !c.sleeping);
      setConnections(tabs);
      setStatus(data.serviceError || (launch ? "Original DMP tab disconnected" : "DMP disconnected"));
    } catch { setConnections([]); setStatus("Connection unavailable"); }
  }, [launch]);
  useEffect(() => {
    const start = setTimeout(refresh, 0);
    window.addEventListener("focus", refresh);
    return () => { clearTimeout(start); window.removeEventListener("focus", refresh); };
  }, [refresh]);

  async function load(savedId?: string) {
    if (busy) return;
    setError("");
    const lookup = parseLookup(form.kind, form.query);
    if (!savedId && !lookup) { setError("Check the " + lookupNames[form.kind].toLowerCase() + " and try again."); return; }
    setSaved(true);
    setBusy(savedId ? "Opening saved check…" : "Looking up " + form.query + " in DMP…");
    try {
      const res = await fetch("/api/dmp", { method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify(savedId ? {savedId} : { ...lookup, connectionId:connected?.id }) });
      const result: Check & {error?:string} = await res.json();
      if (!res.ok) { setError(result.error || "DMP lookup failed."); return; }
      setCheck(result);
      setForm({kind:result.kind,query:result.query});
      setSaved(Boolean(savedId));
      if (!savedId) {
        const { id, kind, query, state, checkedAt, rowCount } = result;
        setRecent(items => [{ id, kind, query, state, checkedAt, rowCount }, ...items].slice(0,40));
      }
    } catch { setError("Could not load the result. Refresh to check your saved lookups."); }
    finally { setBusy(""); }
  }

  function prepare(next: Lookup) {
    setForm(next);
    setError("");
    requestAnimationFrame(() => document.getElementById("dmp-query")?.focus());
  }
  const bookmark = copy ? "Connect Temco Dev" : "Connect Temco";
  return <div className="space-y-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-2xl font-semibold">{launch ? "DMP delivery sync" : "DMP Manager"}</h1>
        <p className="text-sm text-base-content/70 mt-1">Shakopee · 5288 &nbsp; / &nbsp; Read-only DMP connection</p></div>
      <div className="flex flex-wrap items-center gap-2">
        <span className={"status "+(connected ? "status-success" : "status-warning")} />
        {!launch && connections.length > 1 ? <select aria-label="DMP connection" value={chosen} className="select select-sm w-auto"
          onChange={e=>setChosen(e.target.value)} disabled={!!busy}>
          <option value="">Choose a DMP tab</option>
          {connections.map((c,i)=><option key={c.id} value={c.id}>{c.dmpUser || "DMP"} · Tab {i+1}</option>)}
        </select> : <span role="status" className="text-sm">{connected ? "DMP connected" : status}</span>}
        <button className="btn btn-sm btn-outline" disabled={!!busy} onClick={refresh}>Check connection</button>
        {launch && <button className="btn btn-sm" onClick={() => window.close()}>Close window</button>}
      </div>
    </header>
    {(!launch || !sync) && <div role="group" aria-label="DMP workflow" className="join">
      <button className={"join-item btn "+(sync?"btn-primary":"")} disabled={!!busy} aria-pressed={sync} onClick={()=>setSync(true)}>Delivery sync</button>
      {showSth && !launch && <a className="join-item btn" href="/tools/dmp/sth">Sync STH/MARS</a>}
      <button className={"join-item btn "+(!sync?"btn-primary":"")} aria-pressed={!sync} onClick={()=>setSync(false)}>Individual lookup</button>
    </div>}
    {sync ? <DmpSyncPanel initialDispatch={initialDispatch} launch={launch} today={today} bookmark={bookmark} connectionId={connected?.id} prepare={lookup=>{setSync(false); prepare(lookup);}}/> :
    <div className="grid gap-5 lg:grid-cols-[16rem_minmax(0,1fr)] items-start">
      <section className="min-w-0 space-y-4 lg:col-start-2 lg:row-start-1">
        <div className="card bg-base-100 border border-base-300"><div className="card-body gap-4">
          <h2 className="card-title">Find deliveries</h2>
          {!connections.length && <p className="text-sm">Sign in to <a className="link link-primary" target="_blank" rel="noreferrer" href="https://dmp.extapps.homedepot.com/">DMP</a> and run <a className="link link-primary" href="/configuration#relays">{bookmark}</a> from your bookmarks bar. You can still open saved checks here.</p>}
          <form className="space-y-3" onSubmit={e=>{e.preventDefault(); void load();}}>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 bg-base-200 rounded-xl p-1" role="group" aria-label="Lookup type">
              {kinds.map(kind=><button className={"btn border-0 "+(form.kind===kind ? "bg-base-100 shadow-sm" : "btn-ghost")} type="button"
                aria-pressed={form.kind===kind} key={kind} disabled={!!busy} onClick={()=>{
                  if (form.kind !== kind) prepare({kind, query:kind==="date" ? today : ""});
                }}>{lookupNames[kind]}</button>)}
            </div>
            <div className="flex flex-wrap gap-2">
              <input className="input input-lg grow min-w-0" id="dmp-query" type={form.kind==="date"?"date":"text"}
                aria-label={lookupNames[form.kind]} placeholder={"Enter "+lookupNames[form.kind].toLowerCase()} autoComplete="off"
                value={form.query} disabled={!!busy} onChange={e=>setForm({...form,query:e.target.value})} required />
              <button className="btn btn-primary btn-lg" disabled={!connected || !!busy || !form.query.trim()}>Look up in DMP</button>
            </div>
          </form>
          <p className="text-sm text-base-content/70">One request per lookup. Your saved checks stay separate from warehouse records.</p>
        </div></div>
        {error && <p role="alert" className="alert alert-error">{error}</p>}
        {busy ? <div role="status" className="flex gap-3 p-5 items-center"><span className="loading loading-spinner" />{busy}</div> :
          check ? <Result key={check.id} check={check} saved={saved} prepare={prepare}/> :
          <div className="rounded-2xl border border-dashed border-base-content/25 p-10 text-center">
            <h2 className="font-medium">No check selected</h2>
            <p className="text-sm text-base-content/70 mt-1">Look up one delivery date or identifier, or open a previous result.</p>
          </div>}
      </section>
      <aside className="card bg-base-100 border border-base-300 overflow-hidden lg:row-start-1">
        <div className="p-4"><h2 className="font-semibold">My recent checks</h2>
          <p className="text-xs text-base-content/70 mt-1">Open a result without querying DMP.</p></div>
        <div className="max-h-[62vh] overflow-y-auto">
          {!recent.length && <p className="px-4 pb-5 text-sm">No saved checks yet.</p>}
          {recent.map(item=><button key={item.id} disabled={!!busy} aria-pressed={check?.id===item.id} onClick={()=>load(item.id)}
            className="block w-full text-left px-4 py-3 border-t border-base-300 hover:bg-base-200 aria-pressed:bg-primary/10">
            <span className="flex justify-between text-xs text-base-content/70">{lookupNames[item.kind]}<span>{stateLabel(item)}</span></span>
            <strong className="block my-1 break-all">{item.query}</strong>
            <span className="text-xs text-base-content/70">{timestamp(item.checkedAt)}</span></button>)}
        </div>
      </aside>
    </div>}
  </div>;
}

function Result({check,saved,prepare}:{check:Check;saved:boolean;prepare:(lookup:Lookup)=>void}) {
  const [filter,setFilter] = useState("");
  const [page,setPage] = useState(0);
  const [copyStatus,setCopyStatus] = useState("");
  const { evidence } = check;
  const rows = evidence.rows.filter(row=>Object.values(row.fields).some(v=>v.toUpperCase().includes(filter.trim().toUpperCase())));
  const visible = headings.filter(c=>evidence.rows.some(row=>Object.keys(row.fields).some(k=>column(k)===c)));
  return <article className="bg-base-100 border border-base-300 rounded-2xl overflow-hidden">
    <div className="p-5 space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h2 className="text-lg font-bold break-all">{lookupNames[check.kind]} · {check.query}</h2>
        <span className="badge badge-outline">{saved ? "Saved check" : "Saved just now"}</span>
      </div>
      <p className="text-sm text-base-content/70">{timestamp(check.checkedAt)} · {stateLabel(check)}</p>
      {check.state==="empty" && <p>DMP returned an empty list. This does not establish a cancellation.</p>}
      {check.state==="unmapped" && <p role="alert">No recognized delivery fields. Review the response structure below.</p>}
      {check.state==="partial" && <p className="alert alert-warning">{evidence.limited ? "Preview limit reached." : "DMP included paging information."} Coverage is unverified.</p>}
      {evidence.rows.length>0 && <>
        <p className="text-sm">Each row shows fields found together in DMP. Multiple rows may refer to one delivery. Select an identifier to fill in the next lookup.</p>
        <input className="input w-full" aria-label="Filter returned rows" placeholder="Filter this result" value={filter}
          onChange={e=>{setFilter(e.target.value);setPage(0);}}/>
      </>}
    </div>
    {!!visible.length && <div className="overflow-x-auto"><table className="table table-zebra">
      <thead><tr><th>Source</th>{visible.map(c=><th key={c}>{columns[c]}</th>)}</tr></thead>
      <tbody>{rows.slice(page*limit,(page+1)*limit).map(row=><tr key={row.path}>
        <td className="text-xs max-w-48 break-all font-mono">{row.path}</td>
        {visible.map(c=><td key={c}>{Object.entries(row.fields).filter(([k])=>column(k)===c).map(([k,v])=>{
          const next = followUp(k,v);
          return <div className="break-words" key={k}><small className="block text-base-content/60">{k}</small>
            {next ? <button type="button" className="link link-primary font-semibold" onClick={()=>prepare(next)}>{v}</button> : v}</div>;
        })}</td>)}
      </tr>)}</tbody>
    </table></div>}
    {evidence.rows.length>0 && <div className="flex gap-3 items-center px-5 py-3">
      <span className="grow text-sm">{rows.length} matching rows</span>
      <button className="btn btn-sm" disabled={!page} onClick={()=>setPage(page-1)}>Previous</button>
      <button className="btn btn-sm" disabled={(page+1)*limit>=rows.length} onClick={()=>setPage(page+1)}>Next</button>
    </div>}
    <details className="p-5 border-t border-base-300" open={check.state==="unmapped"}>
      <summary className="cursor-pointer text-sm font-semibold">Response structure</summary>
      <p className="text-sm mt-2">Up to 120 field paths for verifying the DMP format. Only selected delivery fields are saved with values.</p>
      {evidence.shape.length>0 && <div className="flex gap-2 items-center mt-2">
        <button type="button" className="btn btn-sm" onClick={async()=>{
          try {
            await navigator.clipboard.writeText(evidence.shape.join("\n"));
            setCopyStatus("Field paths copied");
          } catch { setCopyStatus("Select and copy the paths below."); }
        }}>Copy field paths</button>
        <span role="status" className="text-sm">{copyStatus}</span>
      </div>}
      <pre className="text-xs mt-3 overflow-auto max-h-60">{evidence.shape.join("\n") || "No named fields"}</pre>
    </details>
  </article>;
}
