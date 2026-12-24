"use client";

import { ManifestCheck } from "./ManifestCheck";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { WorkflowFrame } from "@/components/workflow/Workflow";
import type { FinalsBoardData } from "@/lib/finals-board-data";
import { computePercent, UNASSIGNED_LANE } from "@/lib/finals-core";
import { centralTime, UpdateInventory, useFinalsInventory } from "./FinalsInventory";
import { RecoverLabels } from "./RecoverLabels";
import { BulkRecoverLabels } from "./BulkRecoverLabels";
import "./finals-board.css";

type Route = FinalsBoardData["routes"][number];
const filters = ["All routes", "Remaining", "Missing LPNs", "Review", "Complete"];

function routeMatches(route: Route, search: string) {
  const needle = search.toLowerCase().trim();
  return !needle || [route.route, route.driver, ...route.lanes, ...route.lines.flatMap(line =>
    [line.order, line.manifestSku, line.item?.sku, line.description, line.item?.lpn, line.status, ...line.newMatches.flatMap(m => [m.lpn, m.status])],
  )].some(value => value?.toLowerCase().includes(needle));
}

function ProgressBar({ percent }: { percent: number }) {
  return <span className="fb-track" aria-hidden="true"><span style={{ width: percent + "%" }}/></span>;
}

function RouteList({ route, href, board, stock, saved, gapsOnly }: {
  route: Route; href: string; board: FinalsBoardData; stock: ReturnType<typeof useFinalsInventory>; saved: (message: string) => void; gapsOnly: boolean;
}) {
  const [remaining, setRemaining] = useState(false);
  const lines = route.lines.filter(line => gapsOnly ? !line.item && !line.check?.finalizedAt : !remaining || !(line.item ?? line.check)?.finalizedAt);
  return <section className="fb-detail" aria-label={route.route + " items"}>
    <div className="tf-row sl-between">
      <div>
        <h3>{route.route} · {route.done - route.manual} scanned · {route.manual} manual</h3>
        <p className="tf-muted">{route.remaining} {route.remaining === 1 ? "check" : "checks"} remaining{route.missing > 0 && " · " + route.missing + (route.missing === 1 ? " line to verify" : " lines to verify")}</p>
      </div>
      <div className="tf-row">
        {!gapsOnly && <label className="tf-row"><input type="checkbox" checked={remaining} onChange={e => setRemaining(e.target.checked)}/>Remaining only</label>}
        {route.lanes.map(lane => <Link key={lane} className="tf-link tf-primary tf-small" href={href + "/lanes/" + encodeURIComponent(lane)}>Open {lane} →</Link>)}
      </div>
    </div>
    {!!route.missing && !board.archived && !stock.connection && <p className="tf-notice">
      <a className="tf-text-link" target="_blank" rel="noopener noreferrer" href="/configuration">Connect WMS ↗</a> to look up missing LPNs by order.
    </p>}
    {lines.some(line => line.newMatches.length) && <p className="tf-notice">
      New inventory matches are outside this Final. <Link className="tf-text-link" href={href}>Open the full report</Link> to check for amendments.
    </p>}
    <div className="sl-scroll" role="region" aria-label="Manifest and WMS comparison" tabIndex={0}>
      <table className="sl-table">
        <thead><tr><th>Stop</th><th>Order</th><th>SKU / item</th><th>LPN</th><th>WMS at Final</th><th>Latest WMS status</th><th>Finalization</th></tr></thead>
        <tbody>{lines.map(line => {
          const { item, stop, order, manifestSku, description, status, newMatches } = line;
          return (
            <tr key={item?.id ?? line.manifestItemId}>
              <td>{stop}</td><td>{order || "—"}</td>
              <td className="fb-product"><strong>{manifestSku}</strong>
                {item && item.sku !== manifestSku && <span> · WMS {item.sku}</span>}
                <div className="tf-muted">{description}</div>
              </td>
              <td>{item ? <><strong>{item.lpn}</strong><div className="tf-muted">{item.lane}</div></> : <>
                <div>Qty {line.check?.manifestCheck?.qty} · {line.check?.manifestCheck?.matched} LPNs</div>
                {!board.archived && !line.check?.finalizedAt && line.manifestItemId && <RecoverLabels id={board.id} line={line} connectionId={stock.connection?.id}
                  disabled={stock.syncing} saved={saved}/>}
              </>}</td>
              <td>{item?.inventoryStatus || "—"}</td>
              <td>{newMatches.length ? newMatches.map(m => <div key={m.lpn}>New · {m.lpn} · {m.status}</div>) : status || (item ? "No matching record" : "—")}
                {line.reportPending && <div className="fb-warning">Order Inquiry · Awaiting report</div>}
              </td>
              <td>{line.check ? <ManifestCheck key={line.check.manifestCheck?.version} item={line.check} id={board.id} compact archived={board.archived} disabled={stock.syncing} saved={saved}/> : !item ? "Needs LPN" : !item.finalizedAt ? "Remaining" : <>
                <strong>{item.finalizedMethod === "manual_ui" ? "Manual (UI)" : item.finalizedMethod === "camera" ? "Camera OCR" : "Scanned"}</strong>
                <div className="tf-muted">{centralTime(item.finalizedAt)}</div>
              </>}</td>
            </tr>
          );
        })}</tbody>
      </table>
    </div>
    {!lines.length && <p className="tf-muted">No remaining items on this route.</p>}
  </section>;
}

export default function FinalsBoard({ initial }: { initial: FinalsBoardData }) {
  const router = useRouter();
  const [board, setBoard] = useState(initial);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState(filters[0]);
  const [error, setError] = useState("");
  const [recovered, setRecovered] = useState("");
  const [checking, setChecking] = useState(false);
  const request = useRef<AbortController | null>(null);
  const stock = useFinalsInventory();
  const href = "/tools/finals/" + encodeURIComponent(initial.id);

  const refresh = useCallback(async (background = false) => {
    if (background && (document.hidden || request.current)) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setChecking(true);
    try {
      const res = await fetch("/api/finals/" + encodeURIComponent(initial.id) + "?view=board", {
        cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      });
      const data = await res.json();
      if (!res.ok || !data.ok || data.board?.id !== initial.id) throw new Error();
      if (controller.signal.aborted) return;
      setBoard(data.board);
      setError("");
    } catch {
      if (!controller.signal.aborted) setError("Could not refresh this board. Showing the last successful check.");
    } finally {
      if (request.current === controller) {
        request.current = null;
        setChecking(false);
      }
    }
  }, [initial.id]);

  useEffect(() => {
    if (stock.syncing) return;
    const check = () => void refresh(true);
    const timer = window.setInterval(check, 20000);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
      document.removeEventListener("visibilitychange", check);
      request.current?.abort();
      request.current = null;
    };
  }, [refresh, stock.syncing]);

  const routes = board.routes;
  const total = routes.reduce((n, r) => n + r.total, 0);
  const done = routes.reduce((n, r) => n + r.done, 0);
  const manual = routes.reduce((n, r) => n + r.manual, 0);
  const missing = routes.reduce((n, r) => n + r.missing, 0);
  const percent = computePercent(done, total);
  const counts = [
    routes.length, routes.filter(r => r.remaining || r.missing).length, routes.filter(r => r.missing).length,
    routes.filter(r => r.state === "Review").length, routes.filter(r => r.state === "Complete").length,
  ];
  const visible = routes.filter(route => routeMatches(route, search) &&
    (filter === "All routes" || (filter === "Remaining" && (route.remaining || route.missing)) ||
      (filter === "Missing LPNs" && route.missing) || route.state === filter));

  return <WorkflowFrame action="board" busy={stock.syncing} navigation={{
    board: () => { setSearch(""); setFilter(filters[0]); setExpanded(null); },
    report: () => router.push(href), final: () => router.push("/tools/finals/create"), finals: () => router.push("/tools/finals"),
  }} header={<div className="tf-row">
    <span className="tf-muted">Checked {new Date(board.checkedAt).toLocaleTimeString("en-US", { timeZone: "America/Chicago" })} CT</span>
    <button disabled={checking || stock.syncing} onClick={() => void refresh()}>Refresh board</button>
  </div>}>
    <div className="tf-row sl-between">
      <div>
        <h1>Finals Board</h1>
        <p className="tf-muted">{board.title} · Dispatch {board.dispatchDate} · Rev {board.revision}
          {board.amendments > 0 && " · Amendment " + board.amendments}{board.archived && " · Archived"}</p>
      </div>
      <div className="fb-inventory">
        <span className="tf-muted">Inventory synced {centralTime(board.inventoryAt)}</span>
        <UpdateInventory stock={stock} after={() => refresh()} disabled={checking}/>
      </div>
    </div>
    {stock.notice}
    {recovered && <div role="status" className="tf-notice tf-good tf-row sl-between">{recovered}<button onClick={() => setRecovered("")}>Dismiss</button></div>}
    {error && <p role="alert" className="tf-notice tf-error">{error}</p>}
    {board.latestRevision > board.revision && !board.archived && <div className="tf-notice">
      Manifest revision {board.latestRevision} is available. <Link className="tf-text-link" href={href}>Review amendments in the full report →</Link>
    </div>}
    <section className="fb-summary" aria-label="Finals progress">
      <div className="fb-overall"><div className="tf-row sl-between"><b>{percent}%</b><span>{done} / {total} checks complete</span></div>
        <ProgressBar percent={percent}/>
      </div>
      <div><b>{total - done}</b>Remaining</div>
      <div><b>{done - manual}</b>Scanned</div>
      <div><b>{manual}</b>Manual (UI)</div>
      <div><b>{counts[3]} / {routes.length}</b>Routes complete</div>
    </section>
    {missing > 0 && <div className="tf-notice tf-row sl-between">
      <span><strong>{missing} manifest {missing === 1 ? "line needs" : "lines need"} review.</strong> Recover labels or verify each line in lane.</span>
      <div className="tf-row">
        <button className="tf-small" onClick={() => { setFilter("Missing LPNs"); setSearch(""); }}>Show missing lines</button>
        {!board.archived && <BulkRecoverLabels board={board} connectionId={stock.connection?.id}
          disabled={stock.syncing} saved={message => { setRecovered(message); void refresh(); }}/>}
      </div>
    </div>}
    <section className="fb-panel">
      <div className="tf-row sl-between fb-tools">
        <div className="tf-row sl-switch">{filters.map((label, i) =>
          <button key={label} aria-pressed={filter === label} onClick={() => setFilter(label)}>{label} · {counts[i]}</button>)}
        </div>
        <input type="search" value={search} aria-label="Search routes and items" onChange={e => setSearch(e.target.value)} placeholder="Route, driver, lane, order, SKU or LPN"/>
      </div>
      <div className="fb-columns fb-head" aria-hidden="true">
        <span>Route / driver</span><span>Lane</span><span>Stops</span><span>WMS inventory</span><span>Done / checks</span><span>Remaining</span><span>Route status</span>
      </div>
      {visible.map(route => {
        const open = expanded === route.route;
        return <div className="fb-entry" key={route.route}>
          <button className="fb-columns fb-route" aria-expanded={open} onClick={() => setExpanded(open ? null : route.route)}>
            <span className="fb-driver"><strong>{open ? "▾" : "▸"} {route.route || "No route"}</strong><span>{route.driver || "No driver"}</span></span>
            <span className="fb-lane">{route.lanes.join(", ") || "—"}</span>
            <span><span className="fb-mobile">Stops </span>{route.stops}</span>
            <span className="fb-statuses">
              {route.statuses.map(([status, count]) => <span key={status}>{count} {status}</span>)}
              {!!route.missing && <span className="fb-warning">{route.missing} {route.missing === 1 ? "line" : "lines"} to verify</span>}
              {!!route.unknown && <span className="fb-warning">{route.unknown} unverified</span>}
              {route.lanes.includes(UNASSIGNED_LANE) && <span className="fb-warning">Check lane</span>}
            </span>
            <span className="fb-count">{route.done} / {route.total} · {route.percent}%<ProgressBar percent={route.percent}/></span>
            <span><span className="fb-mobile">Left </span>{route.remaining}</span>
            <span className="fb-pill" data-state={route.state}>{route.state}</span>
          </button>
          {open && <RouteList route={route} href={href} board={board} stock={stock} gapsOnly={filter === "Missing LPNs"} saved={message => { setRecovered(message); void refresh(); }}/>}
        </div>;
      })}
      {!visible.length && <div className="fb-tools">No routes match this view.</div>}
      <div className="tf-muted fb-tools">
        Select a route to see orders and open its lane. The manifest determines which items appear.
        The board checks TemcoTools every 20 seconds. Status shows the last known value in Inventory Manager. Update Inventory pulls a new WMS report and leaves the Final unchanged.
      </div>
    </section>
  </WorkflowFrame>;
}
