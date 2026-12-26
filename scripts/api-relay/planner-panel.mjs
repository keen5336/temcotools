// Only the reviewed manifest crosses origins. The signed-in Temco window
// performs the normal authenticated ingest and owns the revision decision.
function savePlannerManifest(config, payload, signal) {
  const nonce = crypto.randomUUID();
  const url = new URL("/tools/manifests/ingest", config.temcoOrigin);
  url.search = new URLSearchParams({ origin: location.origin, pathname: location.pathname, nonce });
  const popup = window.open(url.href, "_blank", "popup,width=540,height=600");
  if (!popup) throw new Error("Allow popups for Route Planner, then try saving again.");
  return new Promise((resolve, reject) => {
    let sent = false;
    const started = Date.now();
    const finish = (error, result) => {
      clearInterval(timer);
      window.removeEventListener("message", receive);
      signal.removeEventListener("abort", cancel);
      if (error) reject(new Error(error));
      else resolve(result);
    };
    const cancel = () => finish(sent ? "Save unconfirmed. Check Manifest Manager before retrying." :
      "No manifest sent. Check your Temco sign-in and try again.");
    function receive(event) {
      const data = event.data;
      if (event.source !== popup || event.origin !== config.temcoOrigin || data?.nonce !== nonce) return;
      if (!sent && data.type === "temco-manifest-ingest-ready") {
        sent = true;
        popup.postMessage({ type: "temco-manifest-ingest-payload", nonce, payload }, config.temcoOrigin);
      } else if (sent && data.type === "temco-manifest-ingest-result") {
        if (data.ok && data.result?.snapshot) finish(null, data.result);
        else finish(data.error || "Check Manifest Manager to confirm the result.");
      }
    }
    const timer = setInterval(() => { if (popup.closed || Date.now() - started > 60000) cancel(); }, 500);
    window.addEventListener("message", receive);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export function mountPlannerPanel({ config, dialog, nav, heading, steps, question, help, dates, date, todayButton,
  tomorrowButton, confirm, backup, note, results, output, make, button, controls, today, tomorrow }) {
  const page = plannerPage();
  const print = page.kind === "print";
  const controller = new AbortController();
  const item = button(print ? "Printed manifest" : "Sync manifest", () => confirm.focus());
  item.setAttribute("aria-current", "page");
  nav.append(item, make("div", "tf-foot", "Shakopee, MN · Central time"));
  heading.textContent = print ? "Load printed manifest" : "Sync route manifest";
  controls.replaceChildren(confirm, backup);
  dates.replaceChildren(date, todayButton, tomorrowButton);
  dates.hidden = page.kind !== "dashboard";
  date.min = today;
  date.value = page.schedule === plannerSchedule && page.date > today ? page.date : tomorrow;
  const tabs = new Map([[item, heading.parentElement]]);
  function selectTab(target) {
    if (item.disabled || target.disabled || target.hasAttribute("aria-current")) return;
    if (item.hasAttribute("aria-current")) reset(date.value);
    for (const [control, section] of tabs) {
      section.hidden = control !== target;
      if (section.hidden) control.removeAttribute("aria-current");
      else {
        control.setAttribute("aria-current", "page");
        section.parentElement.scrollTop = 0;
      }
    }
  }
  function addTab(label, section, open) {
    const launch = button(label, () => {
      if (item.disabled || launch.disabled) return;
      selectTab(launch);
      open?.();
    });
    section.hidden = true;
    tabs.set(launch, section);
    heading.parentElement.parentElement.append(section);
    nav.insertBefore(launch, nav.lastElementChild);
    return launch;
  }
  if (page.kind === "dashboard") {
    item.onclick = () => selectTab(item);
    const options = { page, item, make, button, signal: controller.signal, addTab };
    mountDispatchSummary(options);
    mountArchiveSync({ ...options, config, today });
  }
  const status = value => { note.textContent = value; };
  let preview, busy = false, saved = false;
  const progress = index => {
    steps.replaceChildren(...(print ? ["Printed report", "Save to Temco"] : ["Dispatch date", "Review routes", "Save to Temco"]).map((label, i) => {
      const li = make("li", "tf-step");
      li.dataset.state = i < index ? "done" : i === index ? "current" : "next";
      if (i === index) li.setAttribute("aria-current", "step");
      li.append(make("b", "", i < index ? "✓" : String(i + 1)), label);
      return li;
    }));
  };
  function update() {
    for (const tab of tabs.keys()) if (tab !== item) tab.disabled = busy;
    const valid = page.kind === "dashboard" && date.validity.valid;
    const current = valid && plannerPage();
    const schedule = valid && scheduleForDate(date.value, today);
    const target = schedule === dispatchSchedule ? "Dispatch" : "Planning";
    const change = valid && (current.date !== date.value || current.schedule !== schedule);
    progress(saved ? 3 : preview ? 1 : 0);
    date.disabled = todayButton.disabled = tomorrowButton.disabled = backup.disabled = busy;
    confirm.disabled = busy || saved || (print ? !preview : !valid);
    confirm.textContent = busy ? (preview ? "Saving…" : "Reading routes…") : saved ? "Saved ✓" :
      print ? "Load Manifest to Temco" : preview ? "Save manifest to Temco" : "Preview manifest";
    backup.hidden = print || !preview;
    backup.textContent = "Refresh preview";
    results.hidden = !output.childElementCount;
    question.textContent = print ? "Check the printed report" : page.kind === "unknown" ? "Open the Route Planner dashboard" :
      saved ? "Manifest synced" : preview ? "Review all routes for " + date.value : "Which dispatch date are you preparing for?";
    help.textContent = print ? "This imports only the routes in this report. Check the date and selected drivers before saving." :
      page.kind === "unknown" ? "Run Connect Temco on the signed-in dashboard or on a Print Route Manifest report." :
      !valid ? "Choose today for Dispatch or a future date for Planning." :
      saved ? "Return to TemcoTools to continue." :
      preview ? "Check the route count and driver assignments. Saving updates Manifest Manager for this date." :
      change ? "Preview switches your Route Planner session to Shakopee " + target + " for " + date.value +
        ". The dashboard will stay on this date. Your routes won’t be edited." :
      "Shakopee " + target + " · Includes every truck with deliveries, even without a driver. No row selection or printing needed.";
  }
  function show(payload) {
    const stops = payload.routes.flatMap(r => r.stops);
    const lines = stops.reduce((n, stop) => n + stop.items.length, 0);
    output.replaceChildren(make("h2", "", payload.manifestDate + " · " + payload.routes.length + " routes · " +
      stops.length + " stops · " + lines + " item lines"));
    const missing = stops.filter(s => !s.msnNumber).length;
    if (missing) output.append(make("p", "tf-muted", missing + " stops without an MSN. These stops are included."));
    for (const route of payload.routes) {
      const truck = route.resourceKey?.match(/3PLShakopee_(\d+)/i)?.[1];
      const row = make("div", "tf-row tf-planner-route");
      row.append(make("strong", "", truck ? "Truck " + truck : route.resourceKey || route.routeId),
        make("span", "", route.driverName || "Driver unassigned"),
        make("span", "tf-muted", route.stops.length + " stops · " +
          route.stops.reduce((n, stop) => n + stop.items.length, 0) + " lines"));
      output.append(row);
    }
    preview = payload;
  }
  function reset(value) {
    date.value = value;
    preview = null;
    saved = false;
    status("");
    output.replaceChildren();
    update();
  }
  date.oninput = () => reset(date.value);
  todayButton.onclick = () => reset(today);
  tomorrowButton.onclick = () => reset(tomorrow);
  backup.onclick = () => { reset(date.value); confirm.click(); };
  confirm.onclick = async () => {
    if (busy || saved) return;
    if (!print && !date.reportValidity()) return;
    busy = true;
    update();
    try {
      if (!preview) {
        show(await runPlannerRead(page, date.value, scheduleForDate(date.value, today), status, controller.signal));
        status("Preview ready. Nothing saved yet.");
      } else {
        const current = plannerPage();
        if (current.doc !== page.doc || current.kind !== page.kind) throw new Error("The page changed. Run Connect Temco again.");
        if (!print) assertPlannerDate(current, preview.manifestDate, scheduleForDate(preview.manifestDate, today));
        status("Waiting for TemcoTools. Keep both windows open.");
        progress(print ? 1 : 2);
        const { snapshot, unchanged, diffSummary } = await savePlannerManifest(config, preview, controller.signal);
        saved = true;
        status((unchanged ? "Confirmed unchanged" : "Saved") + " · " + snapshot.manifestDate + " · Rev #" + snapshot.revision +
          " · " + snapshot.routeCount + " routes · " + snapshot.stopCount + " stops · " +
          snapshot.physicalCount + " physical · " + snapshot.serviceCount + " service" +
          (unchanged || !diffSummary ? "" : " · " + diffSummary.added + " added, " + diffSummary.removed + " removed, " +
            diffSummary.moved + " moved, " + diffSummary.changed + " changed"));
        const link = make("a", "", "Open Manifest Manager ↗");
        link.href = new URL("/tools/manifests?date=" + encodeURIComponent(snapshot.manifestDate), config.temcoOrigin).href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        output.prepend(link);
      }
    } catch (e) {
      status((e.message || "Unable to load the manifest.") + (!preview ? " You can also use Print Route Manifest and run Connect Temco on the report." : ""));
    } finally { busy = false; update(); }
  };
  if (print) {
    try {
      const report = scrapeRouteManifest(page.doc);
      if (!report.manifestDate || !report.routes.length) throw new Error();
      show(report);
    } catch { status("Could not read this report. Wait for it to finish loading and run Connect Temco again."); }
  }
  update();
  if (print) dialog.showModal();
  return () => { controller.abort(); dialog.close(); };
}
