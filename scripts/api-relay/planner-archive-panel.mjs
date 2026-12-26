// Authenticated Temco popup handles one import. No RP cookies, HTML or customer rows cross origins.
function archiveChannel(config, signal) {
  const nonce = crypto.randomUUID();
  const url = new URL("/tools/manifests/ingest", config.temcoOrigin);
  url.search = new URLSearchParams({ origin: location.origin, pathname: location.pathname, nonce, archive: "1" });
  const popup = window.open(url.href, "_blank", "popup,width=540,height=600");
  if (!popup) throw new Error("Allow popups for Route Planner and retry.");
  let sequence = 0;
  async function exchange(payload) {
    signal.throwIfAborted();
    const id = payload ? ++sequence : 0;
    return new Promise((resolve, reject) => {
      const started = Date.now();
      function finish(error, result) {
        clearInterval(timer);
        window.removeEventListener("message", receive);
        signal.removeEventListener("abort", cancel);
        if (error) reject(new Error(error));
        else resolve(result);
      }
      function cancel() { finish("Sync paused."); }
      function receive(event) {
        const data = event.data;
        if (event.source !== popup || event.origin !== config.temcoOrigin || data?.nonce !== nonce ||
            data.type !== "temco-archive-result" || data.id !== id) return;
        finish(data.ok ? null : data.error || "Check your Temco sign-in.", data);
      }
      const timer = setInterval(() => {
        if (popup.closed || Date.now() - started > 60000) finish("TemcoTools stopped responding. Check Route History before retrying.");
      }, 500);
      window.addEventListener("message", receive);
      signal.addEventListener("abort", cancel, { once: true });
      if (payload) popup.postMessage({ type: "temco-archive", nonce, id, payload }, config.temcoOrigin);
    });
  }
  return { exchange, popup, nonce };
}

export function mountArchiveSync({ page, item, make, button, signal, addTab, config, today }) {
  const section = make("section", "tf-inner tf-day");
  addTab("Archive Sync", section);
  const card = make("section", "tf-card");
  const fields = make("div", "tf-row");
  function dayField(label) {
    const wrapper = make("label", "", label + " ");
    const input = make("input");
    input.type = "date";
    input.required = true;
    input.max = today;
    wrapper.append(input);
    fields.append(wrapper);
    return input;
  }
  const from = dayField("From");
  const to = dayField("Through");
  to.oninput = () => { from.max = to.value || today; };
  function preset(days) {
    to.value = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
    from.max = to.value;
    from.value = new Date(Date.parse(today) - days * 86400000).toISOString().slice(0, 10);
  }
  preset(7);
  if (page.schedule === archiveSchedule) {
    const [start, end] = page.frame.cookies.GolbalDTFilterRange.split("|");
    from.value = start.slice(0, 10);
    to.value = end.slice(0, 10);
  }
  fields.append(button("Last 7 days", () => preset(7)), button("Last 30 days", () => preset(30)));
  const choices = make("div", "tf-row");
  for (const [value, label] of [["routes", "Routes only"], ["missing", "Add missing stop metrics"], ["refresh", "Refresh all stop metrics"]]) {
    const wrapper = make("label");
    const input = make("input");
    input.type = "radio";
    input.name = "archiveMode";
    input.value = value;
    input.checked = value === "routes";
    wrapper.append(input, " " + label);
    choices.append(wrapper);
  }
  const actions = make("div", "tf-row");
  const status = make("p", "tf-muted");
  status.setAttribute("role", "status");
  const link = make("a", "tf-link", "Open Route History ↗");
  link.href = new URL("/tools/manifests/history", config.temcoOrigin).href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  let controller;
  const start = button("Sync Archive", run, "tf-primary");
  const pause = button("Pause", () => controller?.abort());
  pause.hidden = true;
  actions.append(start, pause, link);
  card.append(make("h2", "", "Shakopee · Date range"), fields,
    make("p", "tf-muted", "Switches this dashboard to Archive and leaves it on the selected dates. Keep both windows open."),
    make("h2", "", "What to save"), choices,
    make("p", "tf-muted", "Routes include driver assignments, customer counts, distance and projected hours. Optional metrics include misses, exceptions, late arrivals and service time. Customer records stay in Route Planner."),
    actions, status);
  section.append(make("h1", "", "Archive Sync"), card,
    make("p", "tf-muted", "Managers and administrators · Saves to Manifest Manager → Route History. Live manifests and crew attendance stay unchanged. To resume, sync the same range and select Add missing stop metrics."));
  async function run() {
    from.max = to.value || today;
    if (controller || !to.reportValidity() || !from.reportValidity()) return;
    const options = { fromDay: from.value, toDay: to.value, mode: choices.querySelector(":checked").value };
    controller = new AbortController();
    const active = AbortSignal.any([controller.signal, signal]);
    const controls = [item, start, ...fields.querySelectorAll("button,input"), ...choices.querySelectorAll("input")];
    controls.forEach(el => { el.disabled = true; });
    pause.hidden = false;
    const progress = message => { status.textContent = message; };
    let channel;
    try {
      progress("Checking your TemcoTools session…");
      channel = archiveChannel(config, active);
      await channel.exchange();
      const result = await runPlannerRead(page, options.fromDay, archiveSchedule, progress, active,
        (_, request) => syncArchive(options, request, channel.exchange, progress, active), true, options.toDay);
      link.href = new URL("/tools/manifests/history?from=" + options.fromDay + "&to=" + options.toDay, config.temcoOrigin).href;
      progress("Complete · " + result.saved + " routes checked · " + result.changed + " new or revised assignments and route summaries.");
    } catch (e) {
      progress((active.aborted ? "Sync paused." : e.message) + " Saved batches are retained. Run again to resume.");
      if (channel && !channel.popup.closed) channel.popup.postMessage({ type: "temco-archive-pause", nonce: channel.nonce }, config.temcoOrigin);
    } finally {
      controls.forEach(el => { el.disabled = false; });
      pause.hidden = true;
      controller = null;
    }
  }
}
