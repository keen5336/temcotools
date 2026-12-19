// This function is embedded in the managed WMS program. Keep it self-contained.
export function createBlockerActions({ nativeFetch, warehouseUid, isRealRoute, routeBlockers, isCurrent }) {
  const base = "/PODWeb/DeliveryPreparation/";
  const uid = value => {
    if (typeof value !== "number" && typeof value !== "string") return "";
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? String(n) : "";
  };
  async function request(path, fields, write = false) {
    if (!isCurrent()) throw new Error("The dispatch date or relay changed. Scan again.");
    const response = await nativeFetch(new URL(path, location.origin).href, {
      method: "POST", mode: "same-origin", credentials: "same-origin", redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "X-Requested-With": "XMLHttpRequest" },
      body: new URLSearchParams(fields).toString(),
    });
    if ([401, 403, 408, 429].includes(response.status)) throw new Error("WMS returned HTTP " + response.status + ". Check the board before continuing.");
    if (write && [400, 409, 422].includes(response.status)) {
      const error = await response.json().catch(() => null);
      return { ok: false, message: String(error?.Message || error?.message || "WMS rejected the request (HTTP " + response.status + ").") };
    }
    const data = await response.json();
    const message = String(data?.Message || data?.message || "WMS rejected the change.");
    // Only a definitive refusal can widen a line operation to the whole stop.
    // Lost replies, sign-in pages and transport failures leave the outcome unknown.
    if (data?.Success === false || data?.success === false || data === false) {
      if (write) return { ok: false, message };
      throw new Error(message);
    }
    if (!response.ok) throw new Error("WMS returned HTTP " + response.status + ".");
    if (write) {
      if (data !== true && data?.Success !== true && data?.success !== true) throw new Error("WMS did not confirm the change.");
      return { ok: true };
    }
    if (!Array.isArray(data?.Data)) throw new Error("WMS did not return the expected list.");
    return data.Data;
  }

  async function scan(dispatchDate) {
    const rows = await request(base + "GetDeliveryRoutes", { warehouseUid, dispatchDate });
    const routes = rows.filter(isRealRoute);
    if (!routes.length) throw new Error("No delivery routes returned for " + dispatchDate + ".");
    return routes.map(row => ({
      route: String(row.RouteNumber), id: String(row.Pocd_Uid), columns: routeBlockers(row),
    })).filter(row => row.columns.length);
  }

  async function inspect(dispatchDate, routes, onRoute = () => {}) {
    const byLine = new Map();
    const stopRoutes = new Map();
    const warnings = [];
    for (const [index, route] of routes.entries()) {
      onRoute(route.route, index + 1, routes.length);
      // Fetch only positive blocker columns, once each, one request at a time.
      for (const column of route.columns) {
        const tree = await request(base + "GetDeliveryRouteDetailsTree", {
          warehouseUid, dispatchDate, routeNumber: route.route, columnName: column.key,
        });
        const leaves = tree.filter(node => node.PartNumber);
        if (!leaves.length) warnings.push(route.route + " · " + column.label + " returned no item details.");
        for (const node of leaves) {
          const stop = uid(node.Pocds_Uid);
          const line = uid(node.Pocdsi_Uid);
          const part = String(node.PartNumber);
          const order = String(node.Order || node.PickNumber || "");
          if (!stop && !line) {
            warnings.push([route.route, part, order, "No WMS identifiers. Check this item in PODWeb."].filter(Boolean).join(" · "));
            continue;
          }
          if (stop && stopRoutes.has(stop) && stopRoutes.get(stop) !== route.id) {
            throw new Error("WMS assigned a stop to multiple routes. Scan again.");
          }
          if (stop) stopRoutes.set(stop, route.id);
          const key = line ? "line-" + line : "stop-" + stop;
          const existing = byLine.get(key);
          if (existing) {
            if (existing.routeId !== route.id || existing.route !== route.route || existing.stop !== stop) {
              throw new Error("WMS returned conflicting assignments for " + part + ". Scan again.");
            }
            if (!existing.labels.includes(column.label)) existing.labels.push(column.label);
            if (!existing.parts.includes(part)) existing.parts.push(part);
            continue;
          }
          byLine.set(key, {
            key, route: route.route, routeId: route.id, stop, line, order, parts: [part], labels: [column.label],
            description: String(node.Stop || "").split("@")[0].trim() || String(node.CdnText || node.CDN || ""),
          });
        }
      }
    }
    // Stop-only actions come last so any available line IDs are always tried first.
    const items = [...byLine.values()].sort((a,b) => Number(!a.line) - Number(!b.line));
    return { items, warnings };
  }

  async function clear(dispatchDate, selection, progress = () => {}) {
    const results = [];
    const seen = new Set();
    const attemptedStops = new Set();
    const selectionRoutes = new Set(selection.map(item => item.routeId));
    const routes = (await scan(dispatchDate)).filter(route => selectionRoutes.has(route.id));
    const current = await inspect(dispatchDate, routes, route => progress("Rechecking " + route + "…"));
    const fresh = new Map(current.items.map(item => [item.key, item]));
    for (const [index, item] of selection.entries()) {
      if (seen.has(item.key)) continue;
      seen.add(item.key);
      const record = (outcome, detail) => results.push({ item, outcome, detail });
      if (item.stop && attemptedStops.has(item.stop)) {
        record("skipped", "Stop already handled. No further request sent.");
        continue;
      }
      const match = fresh.get(item.key);
      if (!match || JSON.stringify(match) !== JSON.stringify(item)) {
        record("skipped", "Blocker changed or cleared since review. Scan again.");
        continue;
      }
      progress(item.route + " · " + (index + 1) + " of " + selection.length);
      let reason = "No line ID";
      let action = "Unschedule stop";
      try {
        if (item.line) {
          action = "Remove line";
          const removal = await request(base + "DeleteLineFromStop", { pocdsi_Uid: item.line }, true);
          if (removal.ok) {
            record("removed", "Line removed.");
            continue;
          }
          reason = removal.message;
        }
        if (!item.stop) {
          record("failed", reason + " No stop ID for fallback.");
          continue;
        }
        attemptedStops.add(item.stop);
        action = "Unschedule stop";
        const fallback = await request("/PODWeb/CdnScheduling/SimplifiedScheduling", {
          pocds_Uid: item.stop, actionType: "Unschedule", appointmentDate: "",
        }, true);
        if (fallback.ok) record("unscheduled", "Stop unscheduled. " + reason);
        else record("failed", reason + " · Stop rejected. " + fallback.message);
      } catch (error) {
        record("unknown", action + " unconfirmed. " + error.message);
        break;
      }
    }
    return results;
  }
  return { scan, inspect, clear };
}

// Bind to the existing relay's controls, busy state and dispatch-date parser.
export function createBlockerScan({
  ui, nativeFetch, warehouseUid, isRealRoute, routeBlockers, busy, setBusy,
  dateInput, getDateOrError, output, mk, tryRefreshBoard,
}) {
  const relay = window.__temcoApiRelay;
  const relayBusy = relay.busy;
  let working = false;
  relay.busy = () => working || relayBusy();
  // The shared dialog mounts after the managed program and also hosts staging and checkout.
  // Keep this site's guidance and progress local to its blocker panel.
  queueMicrotask(() => {
    const dialog = ui.panel.querySelector("dialog.temco-flow");
    if (!dialog) return;
    const heading = dialog.querySelector(".tf-inner h1");
    const steps = dialog.querySelector(".tf-steps");
    const help = dialog.querySelector(".tf-card .tf-muted");
    const close = dialog.querySelector(".tf-top button");
    if (!heading || !steps || !help || !close) return;
    const syncPanel = () => {
      const active = heading.textContent === "Scan Blockers";
      const step = active && output.firstElementChild?.dataset.blockerStep;
      close.disabled = working && step === "3";
      if (!active) return;
      help.textContent = "Scan the board, then review all blockers or choose one route. Check the proposed actions before confirming.";
      if (!step) return;
      for (const [index, element] of Array.from(steps.children).entries()) {
        const done = index < Number(step);
        element.dataset.state = done ? "done" : index === Number(step) ? "current" : "next";
        if (element.dataset.state === "current") element.setAttribute("aria-current", "step");
        else element.removeAttribute("aria-current");
        const marker = element.querySelector("b");
        if (marker) marker.textContent = done ? "✓" : String(index + 1);
      }
    };
    new MutationObserver(syncPanel).observe(steps, { childList: true });
    dialog.addEventListener("cancel", event => { if (close.disabled) event.preventDefault(); });
  });
  const quantity = (n, noun) => n + " " + noun + (n === 1 ? "" : "s");
  const group = () => mk("div", "display:grid;gap:12px");
  const row = () => mk("div", "display:flex;flex-wrap:wrap;gap:10px;align-items:center");
  const note = (message, kind = "") => {
    const el = mk("div", "", message);
    el.className = "tf-notice " + kind;
    return el;
  };
  const button = (label, run, primary = false) => {
    const el = mk("button", "cursor:pointer;text-align:left", label);
    el.type = "button";
    if (primary) el.className = "tf-primary";
    el.onclick = () => { if (!busy() && !working && output.contains(el)) void run(); };
    return el;
  };
  const show = (step, ...nodes) => {
    nodes[0].dataset.blockerStep = String(step);
    output.replaceChildren(...nodes);
  };
  const describe = item => [
    item.route, item.description || (item.stop && "Stop " + item.stop), item.order, item.parts.join(", "), item.labels.join(" / "),
  ].filter(Boolean).join(" · ");

  async function task(fn) {
    if (busy() || working) return;
    working = true;
    dateInput.disabled = true;
    setBusy(true);
    try {
      await fn();
    } catch (error) {
      show(1, note(error.message + " Scan again before continuing.", "tf-error"));
    } finally {
      working = false;
      dateInput.disabled = false;
      setBusy(false);
    }
  }

  function showRoutes(actions, date, routes, receipt) {
    const wrap = group();
    if (receipt) wrap.append(receipt);
    if (routes.length === 0) {
      wrap.prepend(note("All routed rows on " + date + " are clean!", "tf-good"));
      show(4, wrap);
      return;
    }
    const bar = row();
    bar.append(mk("strong", "", quantity(routes.length, "blocked route") + " · " + date),
      button("Clear all blockers", () => preview(actions, date, routes), true));
    wrap.append(bar, mk("p", "", "Review all routes together or select one below. Nothing changes until you confirm."));
    for (const route of routes) {
      const counts = route.columns.map(c => c.count + " " + c.label).join(" · ");
      wrap.append(button(route.route + "   ·   " + counts, () => preview(actions, date, [route])));
    }
    show(2, wrap);
  }

  function preview(actions, date, routes) {
    return task(async () => {
      const status = mk("p", "", "Reading WMS details…");
      show(2, status);
      const plan = await actions.inspect(date, routes, (route, i, total) => {
        status.textContent = "Reading " + route + " · route " + i + " of " + total;
      });
      review(actions, date, plan.items, plan.warnings);
    });
  }

  function review(actions, date, items, warnings) {
    const wrap = group();
    const lines = items.filter(item => item.line).length;
    const stops = new Set(items.map(item => item.stop).filter(Boolean)).size;
    const heading = row();
    heading.append(button("← All routes", scan), mk("strong", "", "Review blockers · " + date));
    wrap.append(heading);
    for (const warning of warnings) wrap.append(note(warning));
    if (items.length) {
      wrap.append(mk("strong", "", quantity(lines, "line") + " · " + quantity(stops, "known stop") + " · " + quantity(items.length - lines, "stop-only action")));
      wrap.append(note("We’ll try removing each line first. If WMS rejects it or gives only a stop ID, we’ll try to unschedule the entire stop, including unblocked items. A lost reply pauses the batch."));
      const list = group();
      list.style.maxHeight = "40dvh";
      list.style.overflowY = "auto";
      list.style.padding = "4px";
      list.tabIndex = 0;
      list.setAttribute("aria-label", "Blockers in this review");
      for (const item of items) {
        const card = row();
        card.style.cssText += ";border:1px solid #dae3ed;border-radius:8px;padding:12px";
        const details = group();
        details.style.flex = "1 1 280px";
        details.append(mk("strong", "", describe(item)), mk("span", "color:#53667b",
          !item.line ? "Stop only · no line ID" : item.stop ? "Remove line first · whole stop if rejected" : "Line only · no stop ID"));
        card.append(details);
        if (items.length > 1) card.append(button("Review only this", () => review(actions, date, [item], [])));
        list.append(card);
      }
      wrap.append(list);
      const buttons = row();
      const label = items.length > 1 ? "Confirm & clear " + items.length + " blockers" :
        items[0].line ? "Confirm & clear blocker" : "Confirm unschedule stop";
      buttons.append(button(label, () => apply(actions, date, items), true), button("Cancel", scan));
      wrap.append(buttons);
    } else {
      wrap.append(note("No actionable blockers found. Scan again or check PODWeb."));
    }
    show(2, wrap);
    wrap.scrollIntoView({ block: "nearest" });
  }

  function apply(actions, date, items) {
    return task(async () => {
      const status = mk("p", "", "Rechecking the dispatch board…");
      show(3, status);
      const results = await actions.clear(date, items, message => { status.textContent = message; });
      const receipt = group();
      const count = kind => results.filter(result => result.outcome === kind).length;
      receipt.append(mk("strong", "", [
        quantity(count("removed"), "line") + " removed", quantity(count("unscheduled"), "stop") + " unscheduled",
        count("failed") + " failed", count("skipped") + " skipped", count("unknown") + " unconfirmed",
        (items.length - results.length) + " not attempted",
      ].join(" · ")));
      const details = mk("details");
      details.append(mk("summary", "cursor:pointer", "View results for " + date));
      for (const result of results) {
        const problem = ["unknown", "failed"].includes(result.outcome);
        if (problem) details.open = true;
        details.append(mk("p", "padding:6px 0" + (problem ? ";color:#982c27" : ""), describe(result.item) + " — " + result.detail));
      }
      receipt.append(details);
      if (count("unknown")) {
        receipt.append(note("Stopped after an unconfirmed change. Check the affected stop in WMS before retrying.", "tf-error"));
      }
      show(3, receipt);
      try {
        const remaining = await actions.scan(date);
        if (count("unknown")) {
          receipt.append(mk("p", "", "Board recheck found " + remaining.length + " blocked routes."));
        } else {
          showRoutes(actions, date, remaining, receipt);
        }
      } catch {
        receipt.append(note("Could not recheck the board. Scan again to verify remaining blockers.", "tf-error"));
      }
      if (count("removed") || count("unscheduled")) tryRefreshBoard();
      receipt.scrollIntoView({ block: "nearest" });
    });
  }

  function scan() {
    const date = getDateOrError();
    if (!date) return;
    const actions = createBlockerActions({
      nativeFetch, warehouseUid, isRealRoute, routeBlockers,
      isCurrent: () => window.__temcoApiRelay === relay && ui.host.isConnected && dateInput.value === date,
    });
    return task(async () => {
      show(1, mk("p", "", "Scanning blockers on " + date + "…"));
      showRoutes(actions, date, await actions.scan(date));
    });
  }
  return scan;
}
