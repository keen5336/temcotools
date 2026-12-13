// The site-specific handlers live in the managed relay definitions. Keep their
// original closures, decisions and confirmation buttons. Unknown drawers stay intact.
export function mountTemcoWorkflow(ui, config, css, getConnectionId) {
  const planner = config.relayId === "routeplanner";
  const drawer = ui.actions.firstElementChild;
  const toggle = ui.controls.lastElementChild;
  if (!drawer || !toggle?.textContent.startsWith("Actions") || !window.HTMLDialogElement) return;
  const buttons = [...drawer.querySelectorAll("button")];
  const find = label => buttons.find(button => button.textContent === label);
  const load = find("Load Manifest to Temco");
  const checkout = find("Check Out Ready Drivers");
  const blockers = find("Scan Blockers");
  const sync = find("Sync");
  const boardDate = drawer.querySelector("input");
  const output = drawer.lastElementChild;
  if (!output || (planner ? !load || buttons.length !== 1 :
    !checkout || !blockers || !sync || !boardDate || !find("Set Staging Lanes") || buttons.length !== 4)) return;
  const autoOpen = planner && drawer.style.display !== "none";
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
  dialog.setAttribute("aria-label", planner ? "Route Planner actions" : "WMS actions");
  const shell = make("div", "tf-shell");
  const nav = make("nav", "tf-sidebar");
  const name = planner ? "Route Planner" : "WMS";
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
    sync.click();
    date.value = boardDate.value.replaceAll("/", "-");
    output.replaceChildren();
  };
  const today = new Intl.DateTimeFormat("en-CA", { timeZone:"America/Chicago" }).format(new Date());
  const tomorrow = new Date(Date.parse(today + "T00:00:00Z") + 86400000).toISOString().slice(0,10);
  const setDate = value => {
    date.value = value;
    output.replaceChildren();
    update();
  };
  const todayButton = button("Today", () => setDate(today));
  const tomorrowButton = button("Tomorrow", () => setDate(tomorrow));
  const boardButton = button("Use WMS board date", board);
  dates.append(date, todayButton, tomorrowButton, boardButton);
  dates.hidden = planner;
  const controls = make("div", "tf-row");
  const note = make("p", "tf-muted");
  note.setAttribute("role", "status");
  const confirm = button("", run, "tf-primary");
  controls.append(confirm);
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
  ui.actions.hidden = true;
  ui.box.style.width = "300px";
  toggle.textContent = "Actions ↗";
  toggle.onclick = () => { if (!dialog.open) dialog.showModal(); };

  let active, popup, nonce;
  const entries = planner ? { manifest: "Route Manifest" } : {
    staging: "Set Staging Lanes", checkout: "Check Out Ready Drivers", blockers: "Scan Blockers",
  };
  const menu = Object.entries(entries).map(([id, label]) => {
    const item = button(label, () => select(id));
    nav.append(item);
    return [id, item];
  });
  nav.append(make("div", "tf-foot", "Shakopee, MN · Central time"));
  const titles = {
    staging: ["Dispatch date", "Manifest", "Review lanes", "WMS result"],
    checkout: ["Dispatch date", "Scan board", "Confirm drivers", "Result"],
    blockers: ["Dispatch date", "Scan board", "Inspect blockers", "Recheck"],
    manifest: ["Route manifest", "Load to Temco", "Result"],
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
  function select(id) {
    if (active === id) return;
    active = id;
    for (const [key, item] of menu) {
      if (key === id) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    }
    heading.textContent = planner ? "Load Manifest to Temco" : entries[id];
    const staging = id === "staging";
    question.textContent = planner ? "Check the date and selected drivers" :
      staging ? "What date are you setting lanes for?" : "Which dispatch board should we scan?";
    help.textContent = {
      staging: "We’ll check for a manifest loaded today in Shakopee. Review the proposed lanes before approving any changes.",
      checkout: "Scan for drivers who are loading and have no blockers. Review the ready routes before confirming check-out.",
      blockers: "Scan the board, choose a blocked route and review its items. Confirm each removal or unschedule separately, then scan again.",
      manifest: "Use the printed Route Manifest for all selected drivers. Load it once, then check the saved date, revision and route count below.",
    }[id];
    note.textContent = "";
    todayButton.hidden = tomorrowButton.hidden = !staging;
    boardButton.hidden = staging;
    if (!planner) {
      output.replaceChildren();
      if (staging) date.value = tomorrow;
      else board();
    }
    update();
    body.scrollTop = 0;
  }
  function update() {
    const text = output.textContent;
    const busy = planner ? load.disabled : checkout.disabled;
    const staging = active === "staging";
    for (const [, item] of menu) item.disabled = busy;
    date.disabled = boardButton.disabled = confirm.disabled = busy;
    results.hidden = !text;
    if (staging) {
      const connected = Boolean(getConnectionId());
      const pairing = ui.controls.firstElementChild.disabled && !connected;
      note.textContent = connected ? "Connected to WMS. Keep this tab open." :
        pairing || ui.status.textContent !== "Connect this signed-in tab to your Temco account."
          ? ui.status.textContent : "Connect this WMS tab to Temco before checking the plan.";
      confirm.textContent = connected ? "Check manifest →" : "Connect WMS";
      confirm.disabled = pairing;
      progress(text.startsWith("Verified ") ? 4 : 0);
    } else if (planner) {
      const saved = Boolean(output.querySelector("a"));
      confirm.textContent = busy ? "Loading…" : "Load Manifest to Temco";
      progress(saved ? 3 : autoOpen ? 1 : 0);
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
  function run() {
    if (planner) return load.click();
    if (!date.reportValidity()) return;
    if (active !== "staging") {
      boardDate.value = date.value;
      (active === "checkout" ? checkout : blockers).click();
      return;
    }
    const connectionId = getConnectionId();
    if (!connectionId) return ui.controls.firstElementChild.click();
    if (popup && !popup.closed) {
      popup.focus();
      note.textContent = "A staging plan is already open. Change the date in that window.";
      return;
    }
    // Temco's sign-in cookie requires a top-level window. Never put it in an external iframe.
    nonce = crypto.randomUUID();
    const url = new URL("/tools/staging-lanes/apply", config.temcoOrigin);
    url.search = new URLSearchParams({ date: date.value, origin: location.origin, nonce, connectionId, check: "1" });
    const width = Math.round(screen.availWidth * .94);
    const height = Math.round(screen.availHeight * .92);
    popup = window.open(url.href, "_blank", "popup=yes,resizable=yes,scrollbars=yes,width=" + width + ",height=" + height);
    note.textContent = popup ? "Continue in the TemcoTools window for " + date.value + "." : "Allow Temco popups and check the manifest again.";
    if (popup) progress(1);
  }
  date.oninput = () => setDate(date.value);
  function onSwitch(event) {
    if (!popup || event.source !== popup || event.origin !== config.temcoOrigin || event.data?.nonce !== nonce) return;
    if (event.data.type === "temco-staging-lanes-applied" && active === "staging" && event.data.date) {
      date.value = event.data.date;
    }
    if (event.data.type === "temco-workflow-switch" && ["checkout","blockers"].includes(event.data.action)) {
      select(event.data.action);
      window.focus();
    }
  }
  if (!planner) window.addEventListener("message", onSwitch);
  select(planner ? "manifest" : "staging");
  const observer = new MutationObserver(update);
  observer.observe(output, { childList:true, subtree:true, characterData:true });
  observer.observe(planner ? load : checkout, { attributes:true, attributeFilter:["disabled"] });
  observer.observe(ui.status, { childList:true });
  observer.observe(ui.controls.firstElementChild, { attributes:true, attributeFilter:["disabled"] });
  if (autoOpen) dialog.showModal();
  return () => {
    observer.disconnect();
    window.removeEventListener("message", onSwitch);
    dialog.close();
  };
}
