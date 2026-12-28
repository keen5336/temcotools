// This module is omitted entirely from the Copy bookmarklet. Only the operator
// can submit a selection, and nativeFetch queues each HTTP request with WMS.
export function createReconRun(send, origin, routes, storage, wait, now = Date.now) {
  const warehouseUid = "162";
  const key = row => "temco.recon." + row.date + "." + row.id;
  const same = (a, b) => a.id === b.id && a.date === b.date && a.driver === b.driver && a.route === b.route;

  // The confirmation page is data only. Never mount or execute its scripts.
  function field(html, name) {
    const values = new Set();
    const pattern = new RegExp('\\b' + name + '["\']?\\s*[:=]\\s*["\']?([\\w.-]+)["\']?\\s*(?=[,;}\\r\\n<])', 'gi');
    for (const match of html.matchAll(pattern)) values.add(match[1]);
    for (const [input] of html.matchAll(/<input\b[^>]*>/gi)) {
      if (new RegExp('\\b(?:name|id)=["\']' + name + '["\']', 'i').test(input)) {
        const value = input.match(/\bvalue=["']([\w.-]+)["']/i)?.[1];
        if (value) values.add(value);
      }
    }
    return values.size === 1 ? [...values][0] : "";
  }

  return async function run(date, selected, progress, stopped) {
    const stages = ["open","ready","unloading","reconciled"];
    const tasks = selected.map(row => ({ row, since: now(), done: false }));
    const show = (task, message) => progress(task.row, message, null, task.live);
    function end(task, message, closed = false) {
      task.done = true;
      if (closed) storage.removeItem(key(task.row));
      progress(task.row, message, closed ? "closed" : "review", task.live);
    }
    const fail = message => { throw Error(message); };
    async function request(path, args, html = false, post = false, json = false) {
      if (stopped()) fail("Stopped. Refresh WMS to resume.");
      const url = new URL("/PODWeb/" + path, origin);
      const headers = { "X-Requested-With": "XMLHttpRequest" };
      const options = { method: post ? "POST" : "GET", headers, credentials:"same-origin", mode:"same-origin", redirect:"error", cache:"no-store" };
      if (!post) url.search = new URLSearchParams(args);
      else if (json) {
        headers["Content-Type"] = "application/json; charset=utf-8";
        options.body = JSON.stringify(args);
      } else options.body = new URLSearchParams(args);
      const response = await send(url.href, options);
      if (!response.ok) fail("WMS request failed.");
      if (html) {
        const text = await response.text();
        if (!text || /type=["']password|auth\.gln\.com/i.test(text)) fail("Check your WMS login.");
        return text;
      }
      return response.json();
    }

    async function write(task, path, args, step) {
      if (stopped()) fail("Stopped. Refresh WMS to resume.");
      // Write ahead of the request. If its reply is lost we can still check
      // the board on a new scan without ever repeating that POST automatically.
      storage.setItem(key(task.row), step);
      task.pending = step;
      task.since = now();
      const reply = await request(path, args, false, true, step === "open");
      if (reply?.Success === false) {
        storage.removeItem(key(task.row));
        task.pending = null;
        fail("WMS declined " + path.split("/")[1] + ". Review in WMS.");
      }
      if (reply?.Success !== true) fail("Unconfirmed response. Verify in WMS.");
      task.since = now();
    }

    async function advance(task, live) {
      const { row } = task;
      const id = { pocd_Uid: row.id };
      const driver = "CheckInOutDriver/";
      const reconcile = "RouteReconcile/";
      const confirm = "ConfirmStopOutcomes/";
      if (live.stage === "closed") return end(task, "Closed in WMS", true);
      if (live.reason) return end(task, live.reason + " · " + live.status);
      const pending = storage.getItem(key(row));
      if (pending) {
        if (stages.indexOf(live.stage) <= stages.indexOf(pending)) {
          const elapsed = Math.floor((now() - task.since) / 1000);
          if (elapsed >= 180) return end(task, "Still waiting. Verify in WMS and scan again.");
          show(task, "Waiting for WMS · " + (pending === "open" ? "Not Checked-In" : "status update") + " · " + elapsed + "s");
          return;
        }
        storage.removeItem(key(row));
        task.pending = null;
      }
      if (task.last && stages.indexOf(live.stage) < stages.indexOf(task.last))
        return end(task, "Route status went backwards. Verify in WMS.");
      task.last = live.stage;
      if (live.stage === "open") {
        show(task, "Checking stop outcomes…");
        const page = await request(confirm + "ConfirmStopOutcomesMainPage", id, true);
        const client = field(page, "Client_?Po_?Uid");
        const warehouseCode = field(page, "warehouseCode");
        if (!/^\d{1,12}$/.test(client) || !/^[a-z0-9_-]{1,32}$/i.test(warehouseCode) ||
            /^(null|undefined|true|false|warehouseCode)$/i.test(warehouseCode) ||
            field(page, "pocd_?Uid") !== row.id) {
          return end(task, "Confirm outcomes in WMS. Couldn’t verify the stop form.");
        }
        if (/(?:missedStopItems|refusedStopItems|StopExceptions|additionalServices)["']?\s*[:=]\s*\[\s*[^\s\]]/i.test(page))
          return end(task, "Review stop exceptions in WMS.");
        show(task, "Accepting outcomes…");
        await write(task, confirm + "AcceptOutcomes", { pocd_Uid:Number(row.id), Client_Po_Uid:Number(client),
          warehouseCode, StopExceptions:[], missedStopItems:[], refusedStopItems:[], additionalServices:[] }, "open");
        show(task, "Waiting for WMS · Not Checked-In");
        return;
      }
      if (live.stage === "unloading") {
        show(task, "Completing reconciliation…");
        const page = await request(reconcile + "GetReconcileWindow", id, true);
        if (!/reconcile/i.test(page) || field(page, "pocd_?Uid") !== row.id)
          return end(task, "Couldn’t verify the reconcile window. Review in WMS.");
        // BalanceToReconcile is informational only.
        await write(task, reconcile + "ReconcileComplete", id, "unloading");
        show(task, "Checking reconciliation…");
        return;
      }
      const checkOut = live.stage === "reconciled";
      if (!checkOut && live.stage !== "ready") return end(task, "Check driver status in WMS.");
      if (checkOut) {
        show(task, "Checking route exceptions…");
        const exceptions = await request(reconcile + "HasRouteExceptions", id);
        if (exceptions?.Success !== true || exceptions.Data !== false)
          return end(task, "Review route exceptions in WMS.");
      }
      show(task, checkOut ? "Checking out driver…" : "Checking in returning driver…");
      const dialog = await request(driver + "GetCheckInOutDriver", { ...id, isRouteReconcile:true }, true);
      const driverInput = dialog.match(/textBox\.init\(\s*['"]driverInput['"]\s*,\s*(\{[\s\S]*?\})\s*\)/);
      if (driverInput && JSON.parse(driverInput[1]).value?.trim() !== row.driver)
        return end(task, "Driver changed. Scan again.");
      if (field(dialog, "pocd_?Uid") !== row.id || field(dialog, "warehouseUid") !== warehouseUid)
        return end(task, "Driver dialog changed. Review in WMS.");
      const fields = { ...id, loadingDockUid:0, pocd_DriverName:row.driver };
      const gate = await request(driver + "CanPerformUnloadCheckInOut", { ...fields, checkOut });
      if (gate?.Success !== true || gate.Data === false) return end(task, "Unload action unavailable in WMS.");
      await write(task, driver + (checkOut ? "UnloadCheckOut" : "UnloadCheckIn"), { ...fields, warehouseUid }, live.stage);
      show(task, checkOut ? "Verifying checkout…" : "Verifying check-in…");
    }

    for (const task of tasks) {
      if (task.row.date !== date || task.row.reason || tasks.some(t => t !== task && t.row.id === task.row.id))
        end(task, "Invalid selection. Scan again.");
      else show(task, "Rechecking WMS…");
    }
    let cursor = 0;
    while (tasks.some(t => !t.done) && !stopped()) {
      const board = await routes(date);
      const remaining = [...tasks.slice(cursor), ...tasks.slice(0, cursor)].filter(t => !t.done);
      const refreshed = now();
      // A disappearing row alone is not evidence of successful checkout.
      const missing = remaining.filter(t => !board.some(r => r.id === t.row.id));
      let closed = [];
      if (missing.length) {
        try { closed = await routes(date, false); } catch { /* Report as unverified. */ }
      }
      async function processRow(task) {
        const row = task.row;
        const live = board.find(r => r.id === row.id);
        if (!live) {
          const verified = closed.some(r => same(r, row) && r.stage === "closed");
          return end(task, verified ? "Closed in WMS" : "No longer on open board. Verify closure in WMS.", verified);
        }
        if (!same(live, row) || (!task.live && live.stage !== row.stage) || live.reason === "Duplicate dispatch ID")
          return end(task, "Route changed. Scan again.");
        try {
          task.live = live;
          await advance(task, live);
        } catch (error) {
          end(task, task.pending ? "Unconfirmed update. Check WMS before resuming." :
            error?.message?.startsWith("WMS declined") ? error.message : "Couldn’t verify WMS. Scan again.");
        }
      }
      // Native WMS requests are serialized and their timeout includes queue
      // time. Limit pending work, refreshing one shared snapshot between
      // groups on slow boards. Start with the next driver after a refresh.
      for (let i = 0; i < remaining.length && !stopped(); i += 3) {
        const group = remaining.slice(i, i + 3);
        await Promise.all(group.map(processRow));
        cursor = (tasks.indexOf(group.at(-1)) + 1) % tasks.length;
        if (now() - refreshed >= 3000) break;
      }
      if (tasks.some(t => !t.done) && !stopped()) await wait(Math.max(0, 3000 - (now() - refreshed)));
    }
    for (const task of tasks) if (!task.done) end(task, "Stopped. Scan again to resume.");
  };
}
