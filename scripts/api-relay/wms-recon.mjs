// Local, same-origin Route Recon board. The Copy loader includes only this
// preview and panel. No return operations are published through the broker.
export function createReconBoard(send, origin) {
  const clean = value => String(value ?? "").trim();
  function phase(row) {
    const states = [row.ReconcileStatus, row.RouteStatus].map(value =>
      clean(value).toLowerCase().replace(/[-_\s]+/g, " "));
    const has = pattern => states.some(s => pattern.test(s));
    // A closed delivery route alone does not prove the driver checked out.
    if (has(/^(?:unload )?checked out$/) || states[0] === "closed" ||
        /^20\d\d-\d\d-\d\dT/.test(clean(row.EndUnloadDate))) return "closed";
    if (has(/exception|cancel|refused|partial/)) return "review";
    if (has(/^(?:[1-9]\d* open stops?|open stops?)$/)) return has(/checked in|reconciled/) ? "review" : "open";
    if (has(/^not checked in$/)) return "ready";
    if (/^completed?$/.test(states[0]) || has(/^(?:(?:fully )?reconciled|reconcil(?:e|iation) complete|ready (?:for |to )?check out)$/)) return "reconciled";
    if (has(/^(?:unload )?checked in$|^unloading$|^ready to reconcile$/)) return "unloading";
    if (states[0] === "in progress" && /^20\d\d-\d\d-\d\dT/.test(clean(row.ReturnDate))) return "unloading";
    return "review";
  }
  return async function routes(date, open = true) {
    if (!/^20\d\d-\d\d-\d\d$/.test(date)) throw Error("Check the dispatch date.");
    const url = new URL("/PODWeb/RouteReconcile/GetRoutes", origin);
    url.search = new URLSearchParams({ warehouseUid: "162", open, includeRoutesExpectedAfterToday: false });
    const response = await send(url.href, { method: "GET", mode: "same-origin", credentials: "same-origin",
      cache: "no-store", redirect: "error", headers: { "X-Requested-With": "XMLHttpRequest" } });
    if (!response.ok) throw Error("WMS board unavailable.");
    const data = await response.json();
    if (data?.Success !== true || !Array.isArray(data.Data)) throw Error("Check the WMS session.");
    const rows = [];
    for (const r of data.Data) {
      if (!r?.RouteNumber || r.RouteNumber === "-NO ROUTE-" || r.Equipment === "Totals:") continue;
      const day = clean(r.DispatchDate).replaceAll("/", "-").match(/^(20\d\d-\d\d-\d\d)(?:[T ]|$)/)?.[1];
      if (!day) throw Error("Unrecognized WMS dispatch date.");
      if (day !== date) continue;
      const id = clean(r.Pocd_Uid);
      const driver = clean(r.DriverName);
      const route = clean(r.RouteNumber);
      const status = [...new Set([clean(r.ReconcileStatus), clean(r.RouteStatus)].filter(Boolean))].join(" · ");
      const stage = phase(r);
      const exceptions = ["Missed","Skipped","DeliveryRefused","PickUpRefused","ServiceRefused","ServiceAdditional"].some(k => Number(r[k]) > 0);
      const reason = !/^[1-9]\d{0,11}$/.test(id) || !driver || !route ? "Missing driver or dispatch ID" :
        stage === "closed" ? "Already closed" : stage === "review" ? "Review status in WMS" :
        stage === "open" && exceptions ? "Review stop exceptions in WMS" : "";
      rows.push({ id, date, route, driver, status, stage, reason, balance: r.BalanceToReconcile ?? "—" });
    }
    for (const row of rows) {
      if (rows.some(other => other !== row && other.id === row.id)) row.reason = "Duplicate dispatch ID";
    }
    return rows;
  };
}

export function routeReconPanel({ routes, run, date, output, make, button, state }) {
  let busy = false;
  function line(row) {
    const el = make("label", "tf-driver tf-recon-row");
    const check = make("input");
    check.type = "checkbox";
    check.disabled = !!row.reason || !run;
    const status = make("span", "tf-muted", row.reason || row.status);
    const identity = make("div");
    identity.append(make("strong", "", row.route + " · " + row.driver),
      make("div", "tf-muted", row.status + " · Balance " + row.balance));
    el.append(check, identity, status);
    if (!row.reason) status.textContent = ({
      open: "Accept stop outcomes", ready: "Check in driver", unloading: "Reconcile", reconciled: "Check out driver",
    })[row.stage];
    return { el, check, status, row, identity };
  }
  return async function scan() {
    if (busy) return;
    busy = true;
    const day = date.value;
    const summary = make("strong", "", "Reading open routes…");
    output.replaceChildren(summary);
    state(true, 1);
    let stage = 1;
    try {
      const rows = await routes(day);
      const list = rows.map(line);
      const eligible = list.filter(item => !item.check.disabled);
      summary.textContent = rows.length ? rows.length + " routes · " + day : "No open routes for " + day + ".";
      const actions = make("div", "tf-row tf-driver-actions");
      output.append(actions, ...list.map(item => item.el));
      stage = !run ? 3 : rows.length ? 2 : 4;
      if (!run || !eligible.length) return;
      const chosen = () => eligible.filter(item => item.check.checked);
      const all = button("Select all", () => {
        const select = chosen().length !== eligible.length;
        for (const item of eligible) item.check.checked = select;
        update();
      });
      const start = button("", async () => {
        const selected = chosen();
        if (busy || !start.isConnected || day !== date.value || !selected.length) return;
        busy = true;
        state(true, 3);
        let stopping = false;
        const stop = button("Stop after current requests", () => {
          stopping = true;
          stop.disabled = true;
          stop.textContent = "Stopping…";
        });
        actions.replaceChildren(stop);
        for (const item of list) {
          item.check.disabled = true;
          if (!item.check.checked) item.el.hidden = true;
        }
        const byId = new Map(selected.map(item => [item.row.id, item]));
        const closed = new Set();
        const progress = (row, message, result, live) => {
          const item = byId.get(row.id);
          if (live) item.identity.lastElementChild.textContent = live.status + " · Balance " + live.balance;
          item.status.textContent = message;
          item.el.dataset.result = result || "working";
          if (result === "closed") closed.add(row.id);
          summary.textContent = closed.size + " of " + selected.length + " closed · " + day;
        };
        try {
          await run(day, selected.map(item => item.row), progress, () => stopping);
          summary.textContent += closed.size === selected.length ? " · Complete" :
            " · " + (selected.length - closed.size) + " to review. Check WMS before resuming.";
        } catch {
          summary.textContent = "Interrupted. Check WMS before scanning again.";
        } finally {
          actions.replaceChildren();
          busy = false;
          state(false, closed.size === selected.length ? 5 : 4);
        }
      }, "tf-primary");
      function update() {
        const count = chosen().length;
        all.textContent = count === eligible.length ? "Clear selection" : "Select all";
        start.disabled = !count;
        start.textContent = "Close selected routes (" + count + ")";
      }
      for (const item of eligible) item.check.onchange = update;
      actions.append(all, start);
      update();
    } catch {
      summary.textContent = "Couldn’t load Route Recon. Check your WMS session and dispatch date.";
    } finally {
      busy = false;
      state(false, stage);
    }
  };
}
