// Local WMS board action. Use the same serialized transport as Scan Blockers.
// No check-in operation is exposed to the broker or to dev Copy.
export function createDriverCheckIn(send, origin) {
  const warehouseUid = "162";
  async function request(action, fields) {
    const board = action === "GetDeliveryRoutes";
    const post = board || action === "LoadCheckIn";
    const url = new URL("/PODWeb/" + (board ? "DeliveryPreparation/" : "CheckInOutDriver/") + action, origin);
    const form = new URLSearchParams(fields);
    if (!post) url.search = form;
    const response = await send(url.href, {
      method: post ? "POST" : "GET", credentials: "same-origin", mode: "same-origin",
      cache: "no-store", redirect: "error", headers: { "X-Requested-With": "XMLHttpRequest" },
      ...(post ? { body: form } : {}),
    });
    if (!response.ok) throw new Error("WMS request failed");
    return action === "GetCheckInOutDriver" ? response.text() : response.json();
  }

  async function routes(date) {
    if (!/^20\d\d-\d\d-\d\d$/.test(date)) throw new Error("Invalid dispatch date");
    const result = await request("GetDeliveryRoutes", { warehouseUid, dispatchDate: date.replaceAll("-", "/"), hideCheckOuted: false });
    if (result?.Success !== true || !Array.isArray(result.Data)) throw new Error("Board unavailable");
    return result.Data.filter(r => r?.RouteNumber && r.Equipment !== "Totals:" && r.RouteNumber !== "-NO ROUTE-" &&
      Number.isSafeInteger(Number(r.Pocd_Uid)) && Number(r.Pocd_Uid) > 0).map(r => ({
      id: String(r.Pocd_Uid), route: r.RouteNumber.trim(), driver: r.Driver?.trim() || "", status: r.Status?.trim() || "", date,
    }));
  }

  const flags = id => request("CanDriverCheckInOut", { pocd_Uid: id });
  async function unavailable(row) {
    if (!row.driver || !row.route) return "Assign a driver in WMS first";
    if (!row.status || /^(Route Closed|ML Departed|Not Routed|Checked[- ]Out)$/i.test(row.status)) return row.status || "Unknown status";
    const button = await request("ShowDriverCheckInOutButton", { pocd_Uid: row.id, status: row.status });
    if (button?.Show !== true) return "Check-in unavailable in WMS";
    const state = await flags(row.id);
    if (state?.Success !== true) return "Check status in WMS";
    if (state.HasCheckOutDate === true) return "Already checked out";
    if (state.HasCheckInDate === true) return "Already checked in";
    return state.HasCheckOutDate === false && state.HasCheckInDate === false ? "" : "Unknown check-in status";
  }

  // Read the same fields as WMS without executing or inserting the returned HTML.
  function matchesDialog(html, row) {
    const input = html.match(/textBox\.init\(\s*['"]driverInput['"]\s*,\s*(\{[\s\S]*?\})\s*\)/);
    const dispatch = html.match(/dateInput\.init\(\s*['"]driverDispatchDate['"]\s*,\s*\{[^}]*?"value":\s*new Date\((\d+),\s*(\d+),\s*(\d+),/);
    const [year, month, day] = row.date.split("-").map(Number);
    return dispatch && +dispatch[1] === year && +dispatch[2] === month - 1 && +dispatch[3] === day &&
      html.match(/\bvar\s+pocd_Uid\s*=\s*(\d+);/)?.[1] === row.id &&
      html.match(/\bvar\s+warehouseUid\s*=\s*(\d+);/)?.[1] === warehouseUid &&
      /\bvar\s+hideLoadCheckInOut\s*=\s*false;/.test(html) &&
      /<input\b(?=[^>]*\bid="loadCheckInOutButton")(?=[^>]*\bvalue="Check In Driver")[^>]*>/i.test(html) &&
      input && JSON.parse(input[1]).value.trim() === row.driver;
  }

  async function preview(date, progress) {
    const rows = await routes(date);
    for (const [i, row] of rows.entries()) {
      progress?.(i, rows.length);
      try {
        row.reason = rows.filter(r => r.id === row.id).length === 1 ? await unavailable(row) : "Duplicate route ID";
      } catch {
        row.reason = "Couldn’t verify eligibility in WMS";
      }
    }
    return rows;
  }

  async function submit(row) {
    const reason = await unavailable(row);
    if (reason) return { reason };
    const dialog = await request("GetCheckInOutDriver", { pocd_Uid: row.id });
    if (!matchesDialog(dialog, row)) return { reason: "WMS dialog doesn’t match. Review in WMS." };
    const fields = { pocd_Uid: row.id, pocd_DriverName: row.driver, loadingDockUid: 0 };
    const gate = await request("CanPerformLoadCheckInOut", { ...fields, checkOut: false });
    if (gate?.Success !== true) return { reason: "Check-in blocked by WMS" };
    // A lost acknowledgement can mean a successful write. Never replay a POST.
    let accepted;
    try {
      accepted = (await request("LoadCheckIn", { ...fields, warehouseUid }))?.Success;
    } catch { /* Verify using the read-only status endpoint. */ }
    if (accepted === false) return { reason: "WMS declined check-in" };
    try {
      const state = await flags(row.id);
      if (state?.Success === true && state.HasCheckInDate === true && state.HasCheckOutDate === false) {
        return { verified: true, reason: "Checked in" };
      }
    } catch { /* Leave this driver unconfirmed. */ }
    return { uncertain: true, reason: "Unconfirmed. Check the WMS board before trying again." };
  }

  async function apply(date, selected, progress) {
    const current = await routes(date);
    const results = [];
    let stopped = false;
    for (const row of selected) {
      progress?.(results.length, selected.length, row.route);
      const matches = current.filter(r => r.id === row.id);
      const live = matches[0];
      let outcome;
      if (stopped) outcome = { reason: "Skipped after an unconfirmed check-in" };
      else if (row.reason !== "" || row.date !== date || matches.length !== 1 || results.some(r => r.id === row.id) ||
        live.route !== row.route || live.driver !== row.driver || live.status !== row.status) {
        outcome = { reason: "Selection changed. Scan again." };
      } else {
        try { outcome = await submit(live); }
        catch { outcome = { reason: "Couldn’t recheck WMS. No check-in sent." }; }
        stopped = Boolean(outcome.uncertain);
      }
      results.push({ ...row, ...outcome });
    }
    return results;
  }
  return { preview, apply };
}

export function driverCheckInPanel({ api, date, output, make, button, state }) {
  let busy = false;
  function line(row) {
    return row.route + " · " + (row.driver || "Unassigned") + " — " + row.reason;
  }
  async function run(selected) {
    if (busy) return;
    busy = true;
    const dispatch = date.value;
    const status = make("div");
    output.replaceChildren(status);
    state(true, selected ? 3 : 1);
    let stage = 1;
    try {
      if (selected) {
        status.textContent = "Rechecking the dispatch board…";
        const results = await api.apply(dispatch, selected, (i, count, route) => {
          status.textContent = "Checking in " + route + " (" + (i + 1) + " of " + count + ")…";
        });
        const count = results.filter(r => r.verified).length;
        stage = count === results.length ? 4 : 3;
        status.className = stage === 4 ? "tf-notice tf-good" : "tf-notice";
        status.textContent = count + " of " + results.length + " verified for " + dispatch + ". Refresh the WMS board to see updated statuses.";
        for (const row of results) output.append(make("div", "tf-driver", line(row)));
        return;
      }
      status.textContent = "Reading the dispatch board…";
      const rows = await api.preview(dispatch, (i, count) => {
        status.textContent = "Checking driver " + (i + 1) + " of " + count + "…";
      });
      const eligible = rows.filter(r => !r.reason);
      const skipped = rows.filter(r => r.reason);
      stage = eligible.length ? 2 : 3;
      status.textContent = rows.length ? eligible.length + " of " + rows.length + " drivers available for check-in on " + dispatch + "." : "No routed drivers found for " + dispatch + ".";
      if (eligible.length) {
        const checks = new Map();
        const actions = make("div", "tf-row tf-driver-actions");
        const all = button("Select all", () => {
          const select = [...checks.values()].some(box => !box.checked);
          for (const box of checks.values()) box.checked = select;
          update();
        });
        const selectedRows = () => eligible.filter(row => checks.get(row).checked);
        const submit = button("", () => {
          const chosen = selectedRows();
          if (chosen.length && date.value === dispatch && submit.isConnected) void run(chosen);
        }, "tf-primary");
        function update() {
          const count = selectedRows().length;
          all.textContent = count === eligible.length ? "Clear selection" : "Select all";
          submit.disabled = !count;
          submit.textContent = "Confirm check-in (" + count + ")";
        }
        actions.append(all, submit);
        output.append(make("p", "tf-muted", "Select only drivers who have arrived. Confirming updates WMS."), actions);
        for (const row of eligible) {
          const label = make("label", "tf-driver");
          const box = make("input");
          box.type = "checkbox";
          box.onchange = update;
          checks.set(row, box);
          label.append(box, make("strong", "", row.route), make("span", "", row.driver), make("span", "tf-muted", row.status));
          output.append(label);
        }
        update();
      }
      if (skipped.length) {
        const details = make("details", "tf-skipped");
        details.open = !eligible.length;
        details.append(make("summary", "", "Unavailable (" + skipped.length + ")"));
        for (const row of skipped) details.append(make("div", "tf-driver", line(row)));
        output.append(details);
      }
    } catch {
      status.className = "tf-notice tf-error";
      status.textContent = "Couldn’t read the WMS board. Check your WMS session and dispatch date, then scan again.";
    } finally {
      busy = false;
      state(false, stage);
    }
  }
  return () => run();
}
