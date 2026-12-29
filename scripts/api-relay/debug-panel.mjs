export function mountDebugPanel(context) {
  const { controls, panel, config, reply } = context;
  function el(tag, text = "", cls = "") {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = cls;
    return node;
  }
  const button = (text, click, cls) => {
    const node = el("button", text, cls);
    node.type = "button";
    node.onclick = click;
    return node;
  };
  const style = el("style", `
    .td-debug {color-scheme:light;box-sizing:border-box;width:min(940px,94vw);max-height:88dvh;
      border:1px solid #cbd5e1;border-radius:16px;padding:20px;background:white;color:#162336;
      font:14px/1.45 system-ui;box-shadow:0 20px 60px #0f172a33;overflow:auto}
    .td-debug::backdrop {background:#0f172a88}
    .td-debug h2 {margin:0;font-size:20px;flex:1}
    .td-debug p {color:#475569;margin:10px 0}
    .td-debug .bar {display:flex;align-items:center;gap:9px;flex-wrap:wrap}
    .td-debug :is(button,input,a) {font:inherit;border:1px solid #cbd5e1;border-radius:7px;
      background:#fff;color:#162336;padding:7px 11px;text-decoration:none}
    .td-debug input[type=text] {flex:1;min-width:10em}
    .td-debug .primary {background:#1d4ed8;border-color:#1d4ed8;color:white}
    .td-debug button {cursor:pointer;font-weight:600}
    .td-debug button:disabled {opacity:.5;cursor:default}
    .td-debug section {max-height:45dvh;overflow:auto;margin:14px 0}
    .td-debug details {border-top:1px solid #e2e8f0;padding:10px 2px}
    .td-debug summary {display:flex;align-items:center;gap:10px;cursor:pointer}
    .td-debug code {flex:1;overflow-wrap:anywhere;font:13px monospace}
    .td-debug pre {white-space:pre-wrap;overflow-wrap:anywhere;padding:12px;background:#f1f5f9;border-radius:8px}
    .td-debug small {color:#64748b}
    .td-debug button:hover {box-shadow:0 0 0 2px #bfdbfe}
    .td-debug .issue {color:#b42318}
  `);
  const dialog = el("dialog", "", "td-debug");
  dialog.setAttribute("aria-label", "Relay debugger");
  const bar = el("div", "", "bar"), footer = el("div", "", "bar");
  const message = el("p");
  message.setAttribute("role", "status");
  const events = el("section"), name = el("input");
  name.type = "text"; name.placeholder = "Recording name · no private details"; name.maxLength = 72;
  name.setAttribute("aria-label", "Recording name");
  const link = el("a", "Saved recordings ↗");
  link.href = new URL("/admin/relay-debug", config.temcoOrigin).href;
  link.target = "_blank"; link.rel = "noopener noreferrer";
  let stop, rows = [], waiting = false, timeout, expiry;
  const selected = new Set();
  const trigger = button("Debug", () => {
    if (stop) finish("Recording stopped.");
    else if (!dialog.open) dialog.showModal();
  });
  function state() {
    const chosen = rows.filter(row => selected.has(row));
    const tooLarge = new TextEncoder().encode(JSON.stringify(chosen)).length > 180000;
    save.textContent = tooLarge ? "Select fewer requests" : "Save selected (" + chosen.length + ")";
    save.disabled = waiting || tooLarge || !chosen.length || !name.value.trim();
    save.hidden = name.hidden = discard.hidden = dedupe.hidden = !rows.length;
    start.hidden = rows.length > 0;
    start.disabled = discard.disabled = waiting;
  }
  const start = button("Start recording", () => {
    waiting = true; state(); message.textContent = "Checking administrator access…";
    reply({ type: "debug-start" });
    watchdog();
  }, "primary");
  function watchdog() {
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      waiting = false;
      message.textContent = "No confirmation. Check Saved recordings before trying again.";
      state();
    }, 9000);
  }
  function reset() {
    clearTimeout(expiry);
    name.value = attendance ? "Attendance and absences" : ""; selected.clear(); rows = []; events.replaceChildren(); trigger.textContent = "Debug";
    message.textContent = "Ready to record this tab."; state();
  }
  const discard = button("Discard", reset);
  const dedupe = button("Exclude repeats", () => {
    const seen = new Set();
    const checks = events.querySelectorAll("input");
    rows.forEach((row, i) => {
      if (!selected.has(row) || row.issue || row.status >= 400) return;
      const signature = JSON.stringify([row.method, row.path, row.status, row.query, row.request, row.response]);
      if (seen.has(signature)) { checks[i].checked = false; selected.delete(row); }
      seen.add(signature);
    });
    state();
  });
  dedupe.title = "Uncheck successful calls with matching masked fields. Review before saving.";
  const save = button("Save selected", () => {
    waiting = true; state();
    message.textContent = "Saving reviewed requests…";
    reply({ type: "debug-save", events: rows.filter(row => selected.has(row)), title: name.value.trim() });
    watchdog();
  }, "primary");
  const attendance = config.relayId === "paycom";
  if (attendance) name.readOnly = true;
  name.oninput = state;
  bar.append(el("h2", "Relay debugger · " + config.name), link, button("Close", () => dialog.close()));
  footer.append(start, name, dedupe, discard, save);
  dialog.append(bar, el("p", attendance
    ? "Open the attendance report first. Start recording, change the date range or refresh the report, then press Stop here. Review and save the selected calls before leaving this page. Only masked field structure and request timing are saved. Limit of 5 minutes or 100 calls."
    : "Start, perform the task, then press Stop in the relay. Review the request fields and sample responses before saving. Values are masked except for selected operational fields. Files are excluded. Limit of 5 minutes or 100 calls."), events, message, footer);
  panel.append(style, dialog);
  controls.append(trigger);
  reset();
  function finish(reason) {
    if (!stop) return;
    rows = stop(); stop = undefined;
    trigger.textContent = rows.length ? "Review (" + rows.length + ")" : "Debug";
    trigger.style.cssText = "";
    message.textContent = reason + (rows.length ? " Uncheck any requests to exclude. Unsaved data clears after 10 minutes." : " No matching API calls seen.");
    for (const row of rows) {
      selected.add(row);
      const item = el("details"), summary = el("summary"), check = el("input");
      check.type = "checkbox"; check.checked = true;
      check.setAttribute("aria-label", "Include " + row.path);
      check.onchange = () => { if (check.checked) selected.add(row); else selected.delete(row); state(); };
      summary.append(check, el("small", new Date(row.at).toLocaleTimeString()), el("strong", row.method),
        el("code", row.path), el("span", [row.status || "", row.issue].join(" "), row.issue || row.status >= 400 ? "issue" : ""),
        el("small", row.ms + " ms"), el("span", "⌄"));
      item.append(summary, el("pre", JSON.stringify(row, null, 2))); events.append(item);
    }
    state();
    if (rows.length) expiry = setTimeout(() => { reset(); message.textContent = "Review expired."; }, 600000);
    if (!dialog.open) dialog.showModal();
  }
  return {
    result({ start: starting, ok }) {
      if (!waiting) return;
      clearTimeout(timeout); waiting = false;
      if (!ok) {
        message.textContent = starting ? "Administrator access could not be confirmed. Reconnect and try again." :
          "Save not confirmed. Check Saved recordings and the name. Reconnect if access expired.";
        state(); return;
      }
      reset();
      if (!starting) {
        trigger.textContent = "Debug";
        message.textContent = "Saved. Open Saved recordings to review it in TemcoTools.";
        return;
      }
      if (!dialog.open) return;
      try {
        stop = beginRelayRecording(context, list => { trigger.textContent = "● Stop (" + list.length + ")"; },
          () => finish("Recording limit reached."));
        trigger.style.cssText = "background:#b42318;color:white;border:0;border-radius:5px;padding:5px 10px";
        trigger.textContent = "● Stop (0)";
        dialog.close();
      } catch { message.textContent = "Recording is unavailable in this tab."; }
    },
    destroy() {
      stop?.(); stop = undefined;
      clearTimeout(timeout); clearTimeout(expiry);
      trigger.remove(); dialog.remove(); style.remove(); selected.clear(); rows = [];
    },
  };
}
