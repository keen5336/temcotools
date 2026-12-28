// The site-specific handlers live in the managed relay definitions. Keep their
// original closures, decisions and confirmation buttons. Unknown drawers stay intact.
export function mountTemcoWorkflow(ui, config, css, getConnectionId) {
  if (!window.HTMLDialogElement) return;
  const sth = config.relayId === "dmp-sth";
  const dmp = sth || config.relayId === "dmp";
  const planner = config.relayId === "routeplanner";
  const drawer = ui.actions.firstElementChild;
  const preview = config.relayId === "wms" && config.stagingPreview;
  const standalone = preview || dmp || (planner && !drawer);
  const toggle = standalone ? document.createElement("button") : ui.controls.lastElementChild;
  if (!standalone && (!drawer || !toggle?.textContent.startsWith("Actions"))) return;
  const buttons = drawer ? [...drawer.querySelectorAll("button")] : [];
  const find = label => buttons.find(button => button.textContent === label);
  const checkout = find("Check Out Ready Drivers");
  const blockers = find("Scan Blockers");
  const sync = find("Sync");
  const boardDate = drawer?.querySelector("input");
  const output = preview || dmp || planner ? document.createElement("div") : drawer.lastElementChild;
  if (!output || !standalone && !planner && (
    !checkout || !blockers || !sync || !boardDate || !find("Set Staging Lanes") || buttons.length !== 4)) return;
  const make = (tag, cls = "", text = "") => {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    return el;
  };
  const button = (label, handler, cls = "") => {
    const el = make("button", cls, label);
    el.type = "button";
    el.onclick = handler;
    return el;
  };
  const dialog = make("dialog", "temco-flow");
  const name = sth ? "Ship to Home" : dmp ? "DMP" : planner ? "Route Planner" : "WMS";
  dialog.setAttribute("aria-label", name + " actions");
  const shell = make("div", "tf-shell");
  const nav = make("nav", "tf-sidebar");
  nav.append(make("div", "tf-logo", "TemcoTools"), make("div", "tf-caption", name + " actions"));
  const body = make("div", "tf-body");
  const top = make("header", "tf-top");
  const close = button("Close ×", () => dialog.close());
  top.append(make("span", "tf-caption", name + " relay"), close);
  const main = make("div", "tf-inner");
  const heading = make("h1");
  const steps = make("ol", "tf-steps");
  steps.setAttribute("aria-label", "Progress");
  const card = make("section", "tf-card");
  const question = make("h2");
  const help = make("p", "tf-muted");
  const dates = make("div", "tf-row");
  const date = make("input");
  date.type = "date";
  date.required = true;
  date.setAttribute("aria-label", "Dispatch date");
  const board = () => {
    checkInStage = 0;
    sync.click();
    date.value = boardDate.value.replaceAll("/", "-");
    output.replaceChildren();
  };
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const today = ["year", "month", "day"].map(type => parts.find(p => p.type === type).value).join("-");
  const next = new Date(today + "T00:00:00Z");
  const saturday = next.getUTCDay() === 6;
  next.setUTCDate(next.getUTCDate() + (saturday ? 2 : 1));
  const tomorrow = next.toISOString().slice(0,10);
  const setDate = value => {
    syncStage = 1;
    checkInStage = 0;
    date.value = value;
    output.replaceChildren();
    update();
  };
  const todayButton = button("Today", () => setDate(today));
  const tomorrowButton = button(saturday ? "Monday" : "Tomorrow", () => setDate(tomorrow));
  const boardButton = button("Use WMS board date", board);
  dates.append(date, todayButton, tomorrowButton, boardButton);
  const controls = make("div", "tf-row");
  const note = make("p", "tf-muted");
  note.setAttribute("role", "status");
  const confirm = button("", () => run(), "tf-primary");
  const backup = button("Spreadsheet backup", () => run(true));
  const nextBoard = button("", () => select(active === "checkin" ? "blockers" : "checkout"));
  const toCheckIn = button("Go to check-in", () => select("checkin"));
  controls.append(toCheckIn, confirm, backup, nextBoard);
  card.append(question, help, dates, controls, note);
  const results = make("section", "tf-card");
  results.setAttribute("aria-live", "polite");
  output.style.cssText = "";
  output.className = "tf-output";
  results.append(output);
  main.append(heading, steps, card, results);
  body.append(top, main);
  shell.append(nav, body);
  dialog.append(shell);
  const style = make("style", "", css);
  ui.panel.append(style, dialog);
  if (standalone) {
    toggle.type = "button";
    toggle.style.marginLeft = "auto";
    ui.controls.append(toggle);
  } else ui.actions.hidden = true;
  ui.box.style.width = "300px";
  toggle.textContent = "Actions ↗";
  toggle.onclick = () => { if (!dialog.open) dialog.showModal(); };

  if (planner) return mountPlannerPanel({
    config, dialog, nav, heading, steps, question, help, dates, date, todayButton, tomorrowButton,
    confirm, backup, note, results, output, make, button, controls, today, tomorrow,
  });

  let active, popup, nonce, watch, syncStage = 1;
  let checkInBusy = false, checkInStage = 0;
  const scanDrivers = config.relayId === "wms" && typeof driverCheckInPanel === "function" && typeof nativeFetch === "function"
    ? driverCheckInPanel({
      api: createDriverCheckIn(nativeFetch, location.origin), date, output, make, button,
      state(busy, stage) {
        checkInBusy = busy;
        checkInStage = stage;
        // The managed blocker panel also owns close.disabled.
        close.hidden = busy && stage === 3;
        update();
      },
    }) : null;
  const reconRoutes = config.relayId === "wms" && typeof nativeFetch === "function" && typeof createReconBoard === "function"
    ? createReconBoard(nativeFetch, location.origin) : null;
  const scanRecon = reconRoutes && routeReconPanel({
    routes: reconRoutes, date, output, make, button,
    run: preview ? null : async (...args) => {
      boardPending++;
      try {
        await createReconRun(nativeFetch, location.origin, reconRoutes, window.sessionStorage,
          ms => pause(ms, boardLifetime.signal))(...args);
      } finally { boardPending--; }
    },
    state(busy, stage) {
      checkInBusy = busy;
      checkInStage = stage;
      close.hidden = busy && stage === 3;
      update();
    },
  });
  const reconEntry = scanRecon ? { recon: "Close Route Recon" } : {};
  dialog.oncancel = event => { if (close.hidden) event.preventDefault(); };
  const entries = preview ? { staging: "Set Staging Lanes", ...reconEntry } : dmp ? { morning: sth ? "Sync STH/MARS" : "Morning sync", date: sth ? "One date · STH/MARS" : "Sync one date", ...(sth ? {mars: "Sync MARS only", order: "Look up customer order"} : {}) } : {
    staging: "Set Staging Lanes", inventory: "Update WMS Inventory", wave: "Create Pick Wave",
    ...(scanDrivers ? { checkin: "Check In Drivers" } : {}),
    blockers: "Scan Blockers", checkout: "Check Out Ready Drivers", ...reconEntry,
  };
  const menu = Object.entries(entries).map(([id, label]) => {
    const item = button(label, () => select(id));
    nav.append(item);
    return [id, item];
  });
  nav.append(make("div", "tf-foot", "Shakopee, MN · Central time"));
  const syncSteps = ["DMP connection", "Review plan", "Sync deliveries", "Result"];
  const titles = {
    morning: syncSteps, date: syncSteps, order: syncSteps,
    mars: ["DMP connection", "Review plan", "Sync returns", "Result"],
    staging: preview ? ["Dispatch date", "Preview lanes"] : ["Dispatch date", "Arrange lanes", "Save to WMS"],
    inventory: ["WMS connection", "Update inventory", "Result"],
    wave: ["Dispatch date", "Manifest & inventory", "Review & create", "Result"],
    recon: preview ? ["Dispatch date", "Scan open routes", "Preview"] :
      ["Dispatch date", "Scan open routes", "Select returns", "Close routes", "Results"],
    checkin: ["Dispatch date", "Check eligibility", "Confirm drivers", "Result"],
    checkout: ["Dispatch date", "Scan board", "Confirm drivers", "Result"],
    blockers: ["Dispatch date", "Scan board", "Inspect blockers", "Recheck"],
  };
  function progress(index) {
    steps.replaceChildren(...titles[active].map((label, i) => {
      const li = make("li", "tf-step");
      li.dataset.state = i < index ? "done" : i === index ? "current" : "next";
      if (i === index) li.setAttribute("aria-current", "step");
      li.append(make("b", "", i < index ? "✓" : String(i + 1)), label);
      return li;
    }));
  }
  const usesTemco = id => dmp || ["staging", "inventory", "wave"].includes(id);
  function select(id) {
    if (active === id || checkInBusy) return;
    const keepBoardDate = active !== "recon" && active && !usesTemco(active) && !usesTemco(id);
    checkInStage = 0;
    syncStage = 1;
    active = id;
    for (const [key, item] of menu) {
      if (key === id) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    }
    heading.textContent = entries[id];
    const staging = id === "staging";
    dates.hidden = id === "inventory" || id === "order" || id === "mars";
    question.textContent = id === "mars" ? "Refresh all Shakopee returns" : id === "order" ? "Find a Shakopee order across dates" : dmp ? (id === "morning" ? "Which dispatch date are you preparing for?" : "Which delivery date should we check?") :
      id === "recon" ? "Which dispatch date are you closing?" :
      staging ? "What date are you setting lanes for?" :
      id === "wave" ? "What date is this pick wave for?" :
      id === "inventory" ? "Refresh the Shakopee LPN report" : "Which dispatch board should we scan?";
    help.textContent = {
      mars: "Download all MARS requests for Shakopee 5288 and refresh the audit worklist. This skips STH schedules and order checks.",
      order: "Enter the customer order number in TemcoTools to see work orders, delivery windows and item details.",
      morning: sth ? "Read the Shakopee schedules, then check missing work orders from the manifest, physical inventory and incoming stock by customer order. Finish with all Shakopee MARS returns." : "Refresh inventory and load the manifest first. Review the dates and follow-up checks in TemcoTools before starting. An unfinished sync opens where you left off.",
      date: sth ? "Get the Shakopee Ship to Home schedule and item details for one day, plus all Shakopee MARS returns. Only TemcoTools saves results." : "Check deliveries for one day and review any follow-ups. This saves delivery history in TemcoTools without changing DMP or inventory.",
      staging: preview ? "Preview WMS lanes in Dev Copy. Saving is disabled." : "Open the current WMS lanes. Drag routes by hand or use Auto-arrange with a fresh manifest, then select Save to WMS.",
      inventory: "Review the WMS connection in TemcoTools, then choose Update Inventory. Keep both windows open while WMS prepares the report.",
      wave: "Use the latest manifest for this dispatch date and today’s inventory. Review the sources before creating the wave.",
      recon: preview ? "Dev Copy · Read-only preview of the Shakopee return board." :
        "Select only drivers who have returned. Closing accepts outstanding outcomes, waits for Not Checked-In, then checks in, reconciles and checks out. Balance is informational.",
      checkin: "Check in drivers who have arrived, then scan for blockers. Clearing blockers and checking out are separate actions.",
      checkout: "Scan for drivers who are loading and have no blockers. Review the ready routes before confirming check-out.",
      blockers: "Scan the board, choose a blocked route and review its items. Confirm each removal or unschedule separately, then scan again.",
    }[id];
    note.textContent = "";
    todayButton.hidden = id !== "recon" && !usesTemco(id);
    tomorrowButton.hidden = !usesTemco(id);
    boardButton.hidden = usesTemco(id) || id === "recon";
    output.replaceChildren();
    if (staging || id === "morning") date.value = tomorrow;
    else if (usesTemco(id) || id === "recon") date.value = today;
    else if (!keepBoardDate) board();
    update();
    body.scrollTop = 0;
  }
  function update() {
    const text = output.textContent;
    const busy = dmp ? Boolean(popup && !popup.closed) : !!checkout?.disabled || checkInBusy;
    nextBoard.hidden = !scanDrivers || !["checkin", "blockers"].includes(active);
    toCheckIn.hidden = !scanDrivers || active !== "blockers";
    toCheckIn.disabled = nextBoard.disabled = busy;
    nextBoard.textContent = active === "checkin" ? "Go to blockers →" : "Go to checkout →";
    const inventory = active === "inventory";
    for (const [, item] of menu) item.disabled = busy;
    date.disabled = boardButton.disabled = confirm.disabled = busy;
    results.hidden = !text;
    backup.hidden = active !== "wave";
    backup.disabled = busy;
    if (dmp) {
      const connected = Boolean(getConnectionId());
      todayButton.disabled = tomorrowButton.disabled = busy;
      confirm.disabled = !busy && !connected && ui.controls.firstElementChild.disabled;
      confirm.textContent = busy ? "Return to sync →" : connected ? active === "order" ? "Enter order →" : "Preview sync →" : "Connect DMP";
      note.textContent = busy ? "Keep this tab open. Continue in the TemcoTools window." :
        connected && active === "mars" ? "Review the return sync in TemcoTools." : connected ? "This DMP tab is connected. You’ll confirm the plan before any delivery checks." : ui.status.textContent;
      progress(!connected ? 0 : syncStage);
    } else if (usesTemco(active)) {
      const connected = Boolean(getConnectionId());
      const pairing = ui.controls.firstElementChild.disabled && !connected;
      note.textContent = connected ? (/^Session /.test(ui.status.textContent) ? ui.status.textContent : "Connected to WMS. Keep this tab open.") :
        pairing || ui.status.textContent !== "Connect this signed-in tab to your Temco account."
          ? ui.status.textContent : "Connect this WMS tab to Temco to continue.";
      confirm.textContent = !connected ? "Connect WMS" : inventory ? "Review inventory update →" :
        active === "wave" ? "Check manifest & inventory →" : "Open lanes →";
      confirm.disabled = pairing;
      const done = /^(Verified |Inventory updated|Pick wave created)/.test(text);
      progress(done ? titles[active].length : inventory && connected ? 1 : 0);
    } else if (active === "recon") {
      todayButton.disabled = busy;
      confirm.textContent = busy ? "Working…" : text ? "Scan again" : "Scan open routes";
      progress(checkInStage);
    } else if (active === "checkin") {
      confirm.textContent = busy ? "Working…" : text ? "Scan again" : "Scan for drivers";
      progress(checkInStage);
    } else if (active === "checkout") {
      const done = text.match(/^Done: checked out (\d+)\/(\d+)/);
      confirm.textContent = busy ? "Working…" : text ? "Scan again" : "Scan for ready drivers";
      progress(done ? (done[1] === done[2] ? 4 : 3) : text.startsWith("Checking out") ? 3 :
        output.querySelector("button") ? 2 : text.includes("No clean Loading") ? 4 : text ? 1 : 0);
    } else {
      confirm.textContent = busy ? "Working…" : text ? "Scan again" : "Scan blockers";
      progress(text.startsWith("All routed rows") ? 4 : text.includes("Line removed.") || text.includes("Stop unscheduled.") ? 3 :
        output.querySelector("button") ? 2 : text ? 1 : 0);
    }
  }
  function run(spreadsheet = false) {
    if (dmp && popup && !popup.closed) return popup.focus();
    if (!spreadsheet && active !== "inventory" && !date.reportValidity()) return;
    if (active === "recon") return scanRecon();
    if (active === "checkin") return scanDrivers();
    if (!usesTemco(active)) {
      boardDate.value = date.value;
      (active === "checkout" ? checkout : blockers).click();
      return;
    }
    const connectionId = getConnectionId();
    if (!connectionId && !spreadsheet) return ui.controls.firstElementChild.click();
    if (popup && !popup.closed) {
      popup.focus();
      note.textContent = "A workflow is already open. Continue there or close that window first.";
      return;
    }
    // Temco's sign-in cookie requires a top-level window. Never put it in an external iframe.
    nonce = crypto.randomUUID();
    const url = new URL(sth ? "/tools/dmp/sth" : dmp ? "/tools/dmp" : active === "staging" ? "/tools/staging-lanes/apply" : "/tools/pick-waves/create", config.temcoOrigin);
    url.search = new URLSearchParams({ origin: location.origin, nonce, connectionId: connectionId || "", action: active,
      ...(spreadsheet ? { backup: "1" } : active === "inventory" ? {} : { date: date.value, check: "1" }) });
    const width = Math.round(screen.availWidth * .94);
    const height = Math.round(screen.availHeight * .92);
    popup = window.open(url.href, "_blank", "popup=yes,resizable=yes,scrollbars=yes,width=" + width + ",height=" + height);
    if (dmp) {
      syncStage = 1;
      output.textContent = popup ? "Checking saved progress…" : "Allow popups for this DMP tab and try again.";
      clearInterval(watch);
      if (popup) watch = setInterval(() => {
        if (!popup.closed) return;
        clearInterval(watch);
        popup = null;
        if (syncStage < 3) output.textContent = "If the sync window is still open, continue there. Otherwise preview again to check saved progress or resume.";
        update();
      }, 600);
      return update();
    }
    if (output.childNodes.length) output.replaceChildren();
    note.textContent = popup ? "Continue in the TemcoTools window." : "Allow Temco popups and try again.";
    if (popup) progress(spreadsheet ? 0 : 1);
  }
  date.oninput = () => setDate(date.value);
  function onSwitch(event) {
    if (!popup || event.source !== popup || event.origin !== config.temcoOrigin || event.data?.nonce !== nonce) return;
    if (dmp) {
      const { type, state, completed, total, dispatch } = event.data;
      if (type !== "temco-dmp-progress" || !Number.isSafeInteger(completed) || !Number.isSafeInteger(total) ||
          completed < 0 || total < completed || !/^20\d\d-\d\d-\d\d$/.test(dispatch)) return;
      const states = {
        preview: [1, "Review the plan in TemcoTools."], running: [2, active === "mars" ? "Syncing MARS returns…" : sth && active !== "order" ? "Syncing STH and MARS…" : "Syncing deliveries…"],
        paused: [2, "Sync paused. Resume in TemcoTools."], review: [2, "Review remaining checks in TemcoTools."],
        complete: [4, active === "mars" ? "MARS returns synced." : sth && active !== "order" ? "STH and MARS synced." : "Sync complete."], limited: [3, "Partial report saved."], cancelled: [1, "Sync cancelled."],
        error: [1, "Check the TemcoTools window for details."],
      };
      if (!Object.hasOwn(states, state)) return;
      syncStage = states[state][0];
      output.textContent = (active === "mars" ? "Shakopee" : active === "order" ? "Order lookup" : dispatch) + " · " + states[state][1] + (total ? " " + completed + " of " + total + " checks saved." : "");
      return;
    }
    if (event.data.type === "temco-staging-lanes-applied" && active === "staging" && event.data.date) {
      date.value = event.data.date;
      if (event.data.ok && typeof event.data.summary === "string") output.textContent = event.data.summary;
    }
    if (event.data.type === "temco-workflow-complete" && ["wave","inventory"].includes(event.data.action) && usesTemco(active)) {
      select(event.data.action);
      output.textContent = active === "wave" ? "Pick wave created in TemcoTools." : "Inventory updated in TemcoTools.";
    }
    if (event.data.type === "temco-workflow-switch" && Object.hasOwn(entries, event.data.action)) {
      select(event.data.action);
      window.focus();
    }
  }
  window.addEventListener("message", onSwitch);
  select(dmp ? "morning" : "staging");
  const observer = new MutationObserver(update);
  observer.observe(output, { childList:true, subtree:true, characterData:true });
  if (checkout) observer.observe(checkout, { attributes:true, attributeFilter:["disabled"] });
  observer.observe(ui.status, { childList:true });
  observer.observe(ui.controls.firstElementChild, { attributes:true, attributeFilter:["disabled"] });
  return () => {
    clearInterval(watch);
    observer.disconnect();
    window.removeEventListener("message", onSwitch);
    dialog.close();
  };
}
