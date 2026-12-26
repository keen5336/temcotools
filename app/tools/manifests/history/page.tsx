import Link from "next/link";
import { z } from "zod";
import NavBar from "@/components/NavBar";
import RouteHistory from "@/components/manifests/RouteHistory";
import { requireManager } from "@/lib/auth";
import { addDaysIso, getWarehouseTodayIso } from "@/lib/crew-schedule-core";
import { archiveHistory } from "@/lib/route-archive";

export default async function HistoryPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireManager();
  const query = await searchParams;
  const today = getWarehouseTodayIso();
  const range = z.object({ from: z.iso.date(), to: z.iso.date() }).safeParse(query);
  const valid = range.success && range.data.from <= range.data.to && range.data.to <= today;
  const { from, to } = valid ? range.data : { from: addDaysIso(today, -30), to: today };
  const data = await archiveHistory(from, to);
  const latest = data.runs[0];
  return <div className="min-h-screen bg-base-200">
    <NavBar session={session} />
    <main className="max-w-[1450px] mx-auto px-4 py-6 space-y-5">
      <Link href="/tools/manifests" className="link link-hover text-sm">← Manifest Manager</Link>
      <div className="flex flex-wrap justify-between gap-4 items-center">
        <div><h1 className="text-3xl font-bold tracking-tight">Route History</h1>
          <p className="opacity-70 mt-1">Shakopee Archive · Driver assignments and workload</p></div>
        <form className="flex flex-wrap gap-2 items-end" key={from+to}>
          {(["from", "to"] as const).map(field => <label key={field} className="grid gap-1 text-xs font-semibold">
            {field === "from" ? "From" : "Through"}
            <input name={field} type="date" required max={today} defaultValue={field === "from" ? from : to}
              className="input input-sm w-40"/>
          </label>)}
          <button className="btn btn-primary btn-sm">Show routes</button>
        </form>
      </div>
      {!valid && (query.from || query.to) && <p className="alert alert-warning">Invalid date range. Showing the default range.</p>}
      <details className="bg-base-100 rounded-xl border border-base-300 p-4" open={!latest || !latest.finishedAt}>
        <summary className="cursor-pointer font-semibold">{latest ?
          "Last sync · " + latest.fromDay + " to " + latest.toDay + " · " + (latest.finishedAt ? "Complete" : "Incomplete") :
          "Import historical routes"}</summary>
        <p className="mt-3 text-sm">On the Route Planner dashboard, choose <strong>Connect Temco → Actions → Archive Sync</strong>.
          Choose a date range and keep both windows open. To resume an incomplete import, select the same range and add missing stop metrics.
          Reload this page to see new batches.</p>
        {data.runs.map(run => <Link key={run.id} className="flex gap-3 flex-wrap py-2 mt-2 text-sm border-t border-base-300 link-hover"
          href={"?from="+run.fromDay+"&to="+run.toDay}>
          <span>{run.fromDay} – {run.toDay}</span>
          <span>{run.saved} / {run.total} routes · {run.finishedAt ? "Complete" : "Incomplete"}{run.remaining ? " · "+run.remaining+" awaiting metrics" : ""}</span>
          <span className="ml-auto opacity-70">{run.updatedAt.toLocaleString("en-US", { timeZone: "America/Chicago" })} CT ↗</span>
        </Link>)}
      </details>
      <RouteHistory key={from+to} rows={data.rows} crew={data.crew} links={data.links} />
    </main>
  </div>;
}
