"use client";

import { useState } from "react";
import type { ArchiveRow, archiveHistory } from "@/lib/route-archive";

type History = Omit<Awaited<ReturnType<typeof archiveHistory>>, "runs">;
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
function mean(rows: ArchiveRow[], field: "customers" | "meters" | "work" | "elapsed", divisor = 1) {
  const values = rows.map(row => row[field]).filter(v => v !== null);
  return values.length ? number.format(values.reduce((sum, value) => sum + value, 0) / values.length / divisor) : "—";
}
function duration(seconds: number | null) {
  if (seconds === null) return "—";
  const minutes = Math.round(seconds / 60);
  return Math.floor(minutes / 60) + "h " + minutes % 60 + "m";
}

function CrewLink({ row, crew, linked, onLink }: {
  row: ArchiveRow; crew: History["crew"]; linked: string; onLink: (id: string) => void;
}) {
  const [value, setValue] = useState(linked);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/manifests/archive", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "link", driverId: row.driverId, rowId: value || null }) });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error);
      onLink(value);
    } catch { setError("Could not update this link. Refresh and retry."); }
    finally { setBusy(false); }
  }
  return <div className="flex gap-2 items-center flex-wrap text-sm">
    <span>Driver ID {row.driverId} · Crew Schedule</span>
    <select className="select select-sm max-w-60" aria-label="Crew member" disabled={busy} value={value} onChange={e => setValue(e.target.value)}>
      <option value="">Unlinked</option>
      {crew.map(c => <option value={c.id} key={c.id}>{c.name}{c.isArchived ? " (archived)" : ""}</option>)}
    </select>
    <button className="btn btn-sm" onClick={save} disabled={value === linked || busy}>{busy ? "Saving…" : value ? "Save link" : "Remove link"}</button>
    {error && <span className="text-error" role="alert">{error}</span>}
  </div>;
}

export default function RouteHistory({ rows, crew, links }: History) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [mapped, setMapped] = useState<Record<string, string>>(() => Object.fromEntries(links.map(l => [l.driverId, l.rowId])));
  const names = new Map(crew.map(c => [c.id, c.name]));
  const groups = new Map<string, ArchiveRow[]>();
  const filtered = rows.filter(row => {
    const label = names.get(mapped[row.driverId || ""]);
    if (filter === "unlinked" && label || filter === "review" && row.start && row.driverId ||
        filter === "metrics" && row.metrics) return false;
    return [row.driver, row.driverId, row.driverKey, row.routeId, row.truck, label, row.day]
      .join(" ").toLowerCase().includes(query.trim().toLowerCase());
  });
  for (const row of filtered) {
    const key = row.driverId || "unknown";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  const sorted = [...groups.entries()].sort(([, a], [, b]) => b.length - a.length || (a[0].driver || "").localeCompare(b[0].driver || ""));
  const measured = filtered.filter(row => row.metrics);
  return <>
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
      {[[filtered.length, "Route assignments"], [groups.size - Number(groups.has("unknown")), "Driver IDs"],
        [filtered.filter(r => !r.start).length, "Without a recorded start"], [measured.length, "With stop metrics"]].map(([n, label]) =>
        <div key={label} className="rounded-xl bg-base-100 border border-base-300 p-4">
          <strong className="text-2xl tabular-nums">{n}</strong><p className="text-sm opacity-70">{label}</p>
        </div>)}
    </div>
    <section className="bg-base-100 border border-base-300 rounded-xl">
      <div className="p-4 flex gap-3 flex-wrap items-center">
        <h2 className="font-semibold mr-auto">Drivers · averages per route</h2>
        <input className="input input-sm w-60" aria-label="Find driver, truck or route" placeholder="Find driver, truck or route…" value={query} onChange={e => setQuery(e.target.value)}/>
        <select className="select select-sm w-56" aria-label="Filter routes" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="all">All assignments</option><option value="review">Missing start or driver ID</option>
          <option value="unlinked">Unlinked crew</option><option value="metrics">No stop metrics</option>
        </select>
      </div>
      <p className="px-4 pb-4 text-sm opacity-70">Distance and hours are projections. Expand a driver for individual routes and crew linking. Linking never changes attendance.</p>
      {!sorted.length && <p className="p-8 text-center">{rows.length ? "No matching routes." : "No routes saved for these dates. Choose another range or run Archive Sync."}</p>}
      {sorted.map(([key, group]) => {
        const first = group[0];
        const name = names.get(mapped[key]);
        const detailed = group.flatMap(row => row.metrics ? [row.metrics] : []);
        const incidents = (k: "missed" | "exception" | "short" | "late") => detailed.reduce((sum, m) => sum + m[k], 0);
        return <details key={key} className="border-t border-base-300 group">
          <summary className="cursor-pointer hover:bg-base-200 p-4 grid gap-3 grid-cols-3 lg:grid-cols-[minmax(250px,3fr)_repeat(5,1fr)] items-center tabular-nums">
            <span className="flex gap-2 items-center col-span-3 lg:col-span-1">
              <span className="group-open:rotate-90" aria-hidden>▸</span>
              <span><strong>{key === "unknown" ? "Missing driver ID" : first.driver || first.driverId}</strong>
                <span className="block text-xs opacity-65">{name || "Unlinked"} · {detailed.length} with metrics</span></span>
            </span>
            {[[group.length,"Routes"], [mean(group,"customers"),"Customers"], [mean(group,"meters",1609.344),"Miles"],
              [mean(group,"work",3600),"Work hours"], [mean(group,"elapsed",3600),"Total hours"]].map(([value,label]) =>
              <span key={label}><b>{value}</b><span className="block text-xs opacity-65">{label}</span></span>)}
          </summary>
          <div className="p-4 bg-base-200/60 space-y-3">
            {first.driverId && <CrewLink row={first} crew={crew} linked={mapped[key] || ""} onLink={id => setMapped({ ...mapped, [key]: id })}/>}
            {!!detailed.length && <p className="text-sm">Across {detailed.length} detailed routes · {incidents("missed")} missed · {incidents("exception")} exceptions · {incidents("late")} late · {incidents("short")} under 5 minutes</p>}
            <div className="overflow-x-auto">
              <table className="table table-sm bg-base-100 whitespace-nowrap">
                <thead><tr>{["Date","Route / truck","Start","Customers","Miles","Work / elapsed","Customer service · planned / actual","Missed / exceptions","Late / under 5m"].map(label => <th key={label}>{label}</th>)}</tr></thead>
                <tbody>{group.map(r => {
                  const m = r.metrics;
                  return <tr key={r.routeId}>
                    <td>{r.day}</td><td>{r.routeId} · {r.truck || "—"}{r.revision > 1 && " · v"+r.revision}
                      <div className="text-xs opacity-70">{r.driver}</div></td>
                    <td>{r.start?.slice(11,16) || <span className="badge badge-warning badge-sm">Unconfirmed</span>}</td>
                    <td>{r.customers ?? "—"}</td><td>{mean([r],"meters",1609.344)}</td><td>{duration(r.work)} / {duration(r.elapsed)}</td>
                    <td>{m ? <>{duration(m.planned ? m.plannedSeconds : null)} / {duration(m.timed ? m.actualSeconds : null)}
                      <div className="text-xs opacity-70">{m.planned} planned · {m.timed} timed of {m.total} visits</div></> : "—"}</td>
                    <td>{m ? m.missed+" / "+m.exception : "—"}</td><td>{m ? (m.windowed ? m.late : "—")+" / "+(m.timed ? m.short : "—") : "—"}</td>
                  </tr>;
                })}</tbody>
              </table>
            </div>
          </div>
        </details>;
      })}
    </section>
  </>;
}
