// Runs only in the operator's signed-in Paycom tab. The socket checks
// access. It never receives employee identifiers, date filters or report data.
class PointsError extends Error {}

export function pointsRoster(data, leave) {
  const entries = Object.entries(data?.labelList || {});
  if (!entries.length || entries.length > 3000 || entries.length !== Object.keys(data.resultList || {}).length ||
      data.pageHTML?.trim()) throw new PointsError("Incomplete Paycom employee list. Check your employee filters.");
  const employees = [];
  let terminated = 0, onLeave = 0;
  for (const [key, label] of entries) {
    const code = /^exceptionProfileEmployees\[([a-zA-Z0-9_-]{1,24})\]$/.exec(key)?.[1];
    const parts = typeof label === "string" && /^(.+) \(([^()]+)\) - (Active|On Leave|Terminated)$/.exec(label.trim());
    if (!code || !parts || code !== parts[2] || data.resultList[key] !== code)
      throw new PointsError("Employee codes or statuses changed. Check the Paycom employee list.");
    const status = parts[3];
    if (status === "Terminated") { terminated++; continue; }
    if (status === "On Leave") { onLeave++; if (!leave) continue; }
    employees.push({ code, name: parts[1].trim(), status, points: null });
  }
  return { employees, terminated, onLeave };
}

export function pointsRange(start, end) {
  const valid = d => /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0, 10) === d;
  if (!valid(start) || !valid(end) || start > end) return false;
  const anniversary = new Date(end);
  anniversary.setUTCFullYear(anniversary.getUTCFullYear() - 1);
  return new Date(start) >= anniversary;
}

function pointsYearStart(end) {
  const d = new Date(end);
  const month = d.getUTCMonth();
  d.setUTCFullYear(d.getUTCFullYear() - 1);
  // Feb 29 already rolled forward to March 1.
  if (month === d.getUTCMonth()) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// Paycom enforces its six-month limit separately on each report.
export function pointsWindows(start, end) {
  if (!pointsRange(start, end)) throw new PointsError("Choose a valid range of up to one year.");
  const windows = [];
  while (start <= end) {
    const next = new Date(start);
    const month = (next.getUTCMonth() + 6) % 12;
    next.setUTCMonth(next.getUTCMonth() + 6);
    if (next.getUTCMonth() !== month) next.setUTCDate(1);
    const last = new Date(+next - 86400000).toISOString().slice(0, 10);
    windows.push({start, end: last < end ? last : end});
    start = next.toISOString().slice(0, 10);
  }
  return windows;
}

export function pointDetails(rows) {
  return rows.flatMap(employee => employee.events.map(event => ({
    name: employee.name, date: event.date, kind: event.kind,
    points: event.value === null ? null : (event.value / 100).toFixed(2),
    overridden: event.overridden,
  }))).sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
}

export function pointsCSV(rows, start, end, details = false) {
  const cell = text => '"' + (/^\s*[=+@-]/.test(text) ? "'" : "") + text.replaceAll('"', '""') + '"';
  if (details) return ["Employee,Exception date,Exception,Points,Overridden", ...pointDetails(rows).map(e =>
    [cell(e.name), e.date, cell(e.kind), e.points ?? "", e.overridden ? "Yes" : "No"].join(",")
  )].join("\r\n");
  return ["Employee,Status,Points,Result,From,Through", ...rows.map(r =>
    [cell(r.name), cell(r.status), r.points ?? "", r.points === null ? "No total" : "Reported", start, end].join(",")
  )].join("\r\n");
}

// Fragment parsing inside a template leaves scripts, forms and image loads
// inert. Never attach any part of the returned HTML to the live page.
function pointsFragment(text) {
  const template = document.createElement("template");
  template.innerHTML = text;
  return template.content;
}

// Only retain dated exception facts. Paycom comments, punches, times and
// names of supervisors must never travel to the TemcoTools lookup.
function pointEvent(row, code, start, end) {
  const cell = key => row.querySelector("td[data-column-name='" + key + "']");
  const text = key => cell(key)?.textContent.trim();
  const meta = [...row.querySelectorAll("script")].map(script =>
    /ajaxParameters\s*:\s*(\{[^{}]+\})/.exec(script.textContent)?.[1]).filter(Boolean);
  const fail = () => { throw new PointsError("Unrecognized Paycom exception. No report was saved."); };
  if (meta.length !== 1) fail();
  const { excpdate:date, excpcode, cust_excpid, punchid, eecode } = JSON.parse(meta[0]);
  const kind = text("Exception"), overridden = text("Overridden");
  const amount = cell("Points")?.querySelector("input")?.value ?? text("Points");
  const expiry = text("Expiration Date");
  if (code !== eecode || !pointsRange(date,date) || date < start || date > end ||
      text("Date") !== date.slice(5,7)+"/"+date.slice(8)+"/"+date.slice(0,4) ||
      !/^[A-Z0-9_-]{1,24}$/i.test(excpcode || "") || !Number.isSafeInteger(cust_excpid) ||
      !Number.isSafeInteger(punchid) || !kind || kind.length > 100 ||
      !["Yes","No"].includes(overridden) || !(expiry === "(n/a)" || pointsRange(expiry,expiry)) ||
      !(overridden === "Yes" && amount === "(n/a)" || /^-?\d{1,6}(?:\.\d{1,2})?$/.test(amount))) fail();
  return { key: JSON.stringify([code,date,excpcode,cust_excpid,punchid]), date, kind,
    value: amount === "(n/a)" ? null : Math.round(Number(amount)*100),
    expires: expiry === "(n/a)" ? null : expiry, overridden: overridden === "Yes" };
}

export function readPointsTables(text, employees, range) {
  const fragment = pointsFragment(text);
  const tables = fragment.querySelectorAll("table.exception-table");
  if (text.trim() && !tables.length && !/^No Exceptions Found$/i.test(fragment.textContent.trim()))
    throw new PointsError("No recognizable Points report. Check your Paycom session and report access.");
  const found = new Map();
  for (const table of tables) {
    // Paycom embeds the employee code in each row's comment metadata.
    // Read the code as text. Never execute scripts or request comments.
    const codes = new Set();
    for (const script of table.querySelectorAll("script")) {
      for (const match of script.textContent.matchAll(/"eecode"\s*:\s*"([^"]+)"/g)) codes.add(match[1]);
    }
    for (const input of table.querySelectorAll("input[name]")) {
      const match = /^points\[([^\]]+)\]/.exec(input.name);
      if (match) codes.add(match[1]);
    }
    const [code] = codes;
    const cells = table.querySelectorAll("tr.totalRow td.totalColumn[data-column-name='Points']");
    const value = cells[0]?.textContent.trim() || "";
    if (codes.size !== 1 || !employees.some(row => row.code === code) || found.has(code) ||
        cells.length !== 1 || !/^-?\d{1,7}(?:\.\d{1,2})?$/.test(value))
      throw new PointsError("Paycom returned an unexpected employee or total. Check the report before using it.");
    if (range) {
      const events = [...table.querySelectorAll("tr[data-row-id]")].map(row =>
        pointEvent(row, code, range.start, range.end));
      if (events.length !== table.querySelectorAll("td[data-column-name='Date']").length ||
          new Set(events.map(e=>e.key)).size !== events.length ||
          events.reduce((sum,e)=>sum+(e.value ?? 0),0) !== Math.round(Number(value)*100))
        throw new PointsError("Exception rows do not match Paycom totals. Check the Paycom report.");
      employees.find(e=>e.code === code).events.push(...events);
    }
    found.set(code, Number(value).toFixed(2));
  }
  return found;
}

async function paycomEmployees({leave, signal, actualPage, progress}) {
  async function read(file, body, ajax = false) {
    actualPage();
    signal.throwIfAborted();
    const site = "https://www.paycomonline.net";
    if (location.origin !== site) throw new PointsError("Open your Paycom tab and reconnect.");
    const headers = ajax ? { "X-Requested-With": "XMLHttpRequest" } : {};
    const response = await fetch(site + "/v4/cl/" + file, {
      method: body ? "POST" : "GET", body, headers, cache: "no-store", credentials: "same-origin",
      mode: "same-origin", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    });
    if (response.status !== 200) throw new PointsError("Paycom returned HTTP " + response.status + ". Check your session and try again.");
    const text = await response.text();
    if (text.length > 8000000) throw new PointsError("Report too large. Choose a shorter date range.");
    return text;
  }
  progress("Opening the Paycom exception report…");
  const setup = pointsFragment(await read("ta-schrpt-exception.php"));
  if (!setup.querySelector("form[name='frmexceptionrpt'][action='ta-schrpt-exceptionproc.php']"))
    throw new PointsError("Paycom did not open the exception report. Check your sign-in and report permissions.");
  progress("Reading employee statuses…");
  const list = await read("LaborAllocationPaginatedFilter.php", new URLSearchParams({
    key: "exceptionProfileEmployees", pageNumber: "1", searchString: "", ignoreDefaultValues: "false",
    showSelectedOnly: "false", isLASelectAll: "1", selectAll: "1", isSelectAllAction: "true",
  }), true);
  const roster = pointsRoster(JSON.parse(list), leave);
  return { read, roster };
}

export async function loadPaycomPoints({ start, end, leave, signal, actualPage, progress }) {
  const windows = pointsWindows(start, end);
  const { read, roster } = await paycomEmployees({leave, signal, actualPage, progress});
  const { employees } = roster;
  if (!employees.length) throw new PointsError("No employees matched the selected statuses.");
  for (const employee of employees) employee.events = [];
  for (const window of windows) {
    await readPointsWindow(read, employees, window, message => progress(window.start+" – "+window.end+" · "+message));
  }
  for (const employee of employees) {
    for (const event of employee.events) {
      const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(event.key));
      event.key = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,"0")).join("");
    }
  }
  return roster;
}

async function readPointsWindow(read, employees, {start,end}, progress) {
  const us = d => d.slice(5, 7) + "/" + d.slice(8) + "/" + d.slice(0, 4);
  const parameters = new URLSearchParams({
    start: us(start), end: us(end), comparison: "0", minpoints: "", outputtype: "1", selectcheck: "on",
  });
  for (const { code } of employees) parameters.append("exceptionProfileEmployees[" + code + "]", code);
  const report = pointsFragment(await read("ta-schrpt-exceptionproc.php", parameters));
  const selected = [...report.querySelectorAll("input.employee-exception-ajax-placeholder")].map(e => e.value);
  const ids = new Set(selected);
  if (selected.length !== employees.length || employees.some(e => !ids.has(e.code)))
    throw new PointsError("Paycom changed the employee selection. No results were used.");
  const fields = { startDate: start, endDate: end, excpfilter: "bnVsbA==", custexcpfilter: "bnVsbA==",
    minpoints: "", comparison: "0", onlyShowEmployeesWithNoExceptions: "", noExpiredExceptions: "" };
  for (const [key, expected] of Object.entries(fields)) {
    const id = key === "startDate" || key === "endDate" ? key.toLowerCase() : key;
    if (report.querySelector("input#" + id)?.value !== expected)
      throw new PointsError("Paycom returned a different date range or filter. Check the report settings.");
  }
  // Small sequential chunks keep response sizes down. Publish only after
  // every chunk completes. Paycom may omit an employee without exceptions.
  for (let offset = 0; offset < employees.length; offset += 6) {
    progress("Reading Points · " + offset + " of " + employees.length + " employees checked");
    const batch = employees.slice(offset, offset + 6);
    const request = new URLSearchParams(fields);
    for (const { code } of batch) request.append("employees[]", code);
    const totals = readPointsTables(await read("ta-schrpt-exceptionproc-ajax.php", request, true), batch, {start,end});
    for (const employee of batch) {
      if (totals.has(employee.code))
        employee.points = (Number(employee.points) + Number(totals.get(employee.code))).toFixed(2);
    }
  }
}

export function mountPaycomPoints({ config, panel, actions, actualPage, reply }) {
  const make = (tag, text = "") => {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  };
  const button = (text, click) => {
    const node = make("button", text);
    node.type = "button"; node.onclick = click;
    return node;
  };
  const dialog = make("dialog");
  dialog.setAttribute("aria-label", "Attendance points");
  dialog.className = "pc-points";
  const style = make("style", [
    ".pc-points{box-sizing:border-box;width:min(760px,96vw);max-height:92dvh;border:1px solid #ccd5e3;border-radius:16px;color:#152945;background:white;padding:20px;font:14px/1.45 system-ui;color-scheme:light}",
    ".pc-points::backdrop{background:#0f172a88}.pc-points header,.pc-points section{display:flex;gap:12px;align-items:center;flex-wrap:wrap}",
    ".pc-points h2{margin:0;flex:1;font-size:20px}.pc-points p{color:#485e76;margin:12px 0}",
    ".pc-points :is(button,input,select){padding:8px 10px;background:white;color:#162336;font:inherit;border:1px solid #bac8db;border-radius:7px}",
    ".pc-points .tabs{margin-bottom:10px;gap:6px}.pc-points button[aria-pressed=true]{background:#e7efff;color:#123da6;border-color:#164bc8}",
    ".pc-points button{font-weight:600;cursor:pointer}.pc-points button.run{background:#164bc8;color:white;border-color:#164bc8}",
    ".pc-points label{display:flex;align-items:center;gap:5px}.pc-points input[type=search]{flex:1;min-width:130px}",
    ".pc-points article{max-height:44dvh;overflow:auto;margin-top:12px}.pc-points table{border-collapse:collapse;font:inherit;width:100%;text-align:left}",
    ".pc-points td,.pc-points th{padding:8px;border-bottom:1px solid #dae1eb}.pc-points th{position:sticky;top:0;background:#eef3fc}",
    ".pc-points tr :last-child{text-align:right;font-weight:600;font-variant-numeric:tabular-nums}.pc-points .missing{color:#8f4a09}",
  ].join("\n"));
  let current, rows = [], requestId = 0, pending;
  const heading = make("header"), filters = make("section"), message = make("p");
  message.setAttribute("role", "status");
  heading.append(make("h2", "Attendance points"), button("Close", () => dialog.close()));
  const from = make("input"), to = make("input"), leave = make("input");
  from.type = to.type = "date"; leave.type = "checkbox";
  const currentDay = () => new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Chicago"}).format(new Date());
  let today = currentDay();
  to.value = today;
  from.value = pointsYearStart(today);
  let observedAt, child;
  const review = button("Review in Employee Warnings", () => {
    actualPage();
    child = window.open(config.temcoOrigin + "/admin/employee-warnings#points", "_blank");
    if (!child) message.textContent = "Allow the Employee Warnings window and try again.";
  });
  function transfer(event) {
    if (!child || event.source !== child || event.origin !== config.temcoOrigin ||
        event.data?.type !== "temco-points-ready" || !event.ports[0] || !rows.length) return;
    const port = event.ports[0];
    child = undefined;
    port.postMessage({start:from.value, end:to.value, observedAt,
      rows: rows.map(({code,name,points,events})=>({code,name,total:points === null ? null : Math.round(Number(points)*100),events}))});
    port.close();
  }
  window.addEventListener("message",transfer);
  const label = (text, input) => {
    const node = make("label", text);
    node.append(input);
    return node;
  };
  const run = button("Get points", () => current ? cancel() : void load());
  run.className = "run";
  const year = button("Past year", () => {
    clear();
    today = currentDay();
    to.value = today;
    from.value = pointsYearStart(today);
  });
  filters.append(year, label("From", from), label("Through", to), label("Include on leave", leave), run);
  const result = make("div"), tools = make("section"), search = make("input"), sort = make("select");
  result.hidden = true;
  search.type = "search"; search.placeholder = "Find employee"; search.setAttribute("aria-label", "Find employee");
  sort.setAttribute("aria-label","Sort employees");
  for (const item of ["Name A–Z", "Highest points", "Missing totals first"]) sort.append(make("option",item));
  let details = false;
  const views = make("section"), totals = button("Employee totals", () => show(false));
  const exceptions = button("Exceptions", () => show(true));
  views.className = "tabs";
  views.append(totals, exceptions);
  const csv = button("Export CSV", () => {
    const data = pointsCSV(rows, from.value, to.value, details);
    const link = make("a");
    link.href = URL.createObjectURL(new Blob(["\ufeff", data], {type:"text/csv;charset=utf-8"}));
    link.download = (details ? "paycom-exceptions-" : "paycom-points-") + from.value + "-to-" + to.value + ".csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
  csv.title = "Export all employees in this report";
  tools.append(search, sort, csv, review);
  const table = make("table"), scroll = make("article"), head = table.createTHead().insertRow(), body = table.createTBody();
  function show(showExceptions) {
    details = showExceptions;
    totals.setAttribute("aria-pressed", String(!details));
    exceptions.setAttribute("aria-pressed", String(details));
    exceptions.textContent = "Exceptions (" + rows.reduce((n, r) => n + r.events.length, 0) + ")";
    sort.hidden = details;
    search.placeholder = "Employee, exception or date";
    search.setAttribute("aria-label", search.placeholder);
    csv.textContent = details ? "Export exceptions CSV" : "Export CSV";
    csv.title = details ? "Export all exceptions, including zero points" : "Export all employees in this report";
    head.replaceChildren();
    const columns = details ? ["Exception date", "Employee", "Exception", "Points"] : ["Employee","Status","Points"];
    for (const text of columns) head.append(make("th",text));
    render();
  }
  scroll.append(table);
  result.append(views, tools, scroll, make("p","Exceptions include zero points. No total means Paycom returned no table. To save, use Past year, then Review in Employee Warnings → Save points history."));
  dialog.append(heading, make("p","Active employees only unless you include leave. Terminated employees are excluded. Includes expired exceptions. Choose up to one year. Results stay here unless exported or sent to TemcoTools for review."), filters, message, result);
  const trigger = button("Points", () => {
    actualPage();
    if (!dialog.open) {
      if (today !== currentDay()) year.click();
      dialog.showModal();
    }
  });
  trigger.style.cssText = "margin-top:10px;width:100%;padding:8px;background:#164bc8;color:white;border:0;border-radius:7px;cursor:pointer;font:bold 14px system-ui";
  panel.append(style, dialog); actions.append(trigger);
  function render() {
    const query = search.value.toLowerCase().trim();
    const compare = (a,b) => {
      if (sort.selectedIndex === 1 && a.points !== b.points)
        return a.points === null ? 1 : b.points === null ? -1 : Number(b.points) - Number(a.points);
      if (sort.selectedIndex === 2 && (a.points === null) !== (b.points === null)) return a.points === null ? -1 : 1;
      return a.name.localeCompare(b.name);
    };
    body.replaceChildren();
    if (details) {
      for (const event of pointDetails(rows)) {
        if (![event.name,event.date,event.kind].some(value => value.toLowerCase().includes(query))) continue;
        const row = body.insertRow();
        row.insertCell().textContent = event.date;
        row.insertCell().textContent = event.name;
        row.insertCell().textContent = event.kind + (event.overridden ? " · Overridden" : "");
        row.insertCell().textContent = event.points ?? "Unavailable";
      }
    } else {
      const matches = rows.filter(e => e.name.toLowerCase().includes(query) ||
        e.events.some(event => event.date.includes(query) || event.kind.toLowerCase().includes(query)));
      for (const item of matches.sort(compare)) {
        const row = body.insertRow();
        row.insertCell().textContent = item.name;
        row.insertCell().textContent = item.status;
        const points = row.insertCell();
        points.textContent = item.points ?? "No total";
        if (item.points === null) points.className = "missing";
      }
    }
    if (!body.rows.length) {
      const empty = body.insertRow().insertCell();
      empty.colSpan = head.cells.length;
      empty.textContent = details && !query ? "No exceptions reported" : "No matches";
    }
    scroll.scrollTop = 0;
  }
  search.oninput = sort.onchange = render;
  function clear() {
    child = undefined;
    rows = []; body.replaceChildren(); message.textContent = search.value = ""; result.hidden = true;
  }
  from.oninput = to.oninput = leave.onchange = clear;
  function busy(controller) {
    current = controller;
    year.disabled = from.disabled = to.disabled = leave.disabled = !!current;
    run.textContent = current ? "Cancel" : "Get points";
  }
  function cancel() {
    current?.abort();
    pending?.finish(false);
    busy(null); clear();
  }
  dialog.onclose = cancel;
  async function load() {
    clear();
    if (!pointsRange(from.value, to.value)) {
      message.textContent = "Choose a valid range of up to one year."; return;
    }
    const controller = new AbortController();
    busy(controller);
    try {
      message.textContent = "Checking import access…";
      const allowed = await new Promise(resolve => {
        const id = ++requestId;
        const timeout = setTimeout(() => finish(false), 10000);
        function finish(ok) { clearTimeout(timeout); pending = undefined; resolve(ok); }
        pending = { id, finish };
        reply({ type:"points-check", id });
      });
      if (current !== controller) return;
      if (!allowed) throw new PointsError("Paycom import access could not be verified. Reconnect using Connect Temco.");
      observedAt = new Date().toISOString();
      const report = await loadPaycomPoints({ start: from.value, end: to.value, leave: leave.checked,
        signal: controller.signal, actualPage, progress: text => { message.textContent = text; } });
      if (current !== controller) return;
      rows = report.employees;
      review.hidden = from.value !== pointsYearStart(today) || to.value !== today;
      const missing = rows.filter(row => row.points === null).length;
      message.textContent = rows.length + " employees · " + (rows.length - missing) + " totals · " + missing +
        " missing · " + report.terminated + " terminated excluded" + (leave.checked ? "" : " · " + report.onLeave + " on leave excluded");
      show(false); result.hidden = false;
    } catch (error) {
      if (current === controller) message.textContent = error instanceof PointsError ? error.message :
        "Could not complete the report. Check your Paycom session and try again.";
    } finally { if (current === controller) busy(null); }
  }
  return {
    access(message) { if (pending && pending.id === message.id) pending.finish(message.ok === true); },
    destroy() { window.removeEventListener("message",transfer); cancel(); dialog.close(); dialog.remove(); trigger.remove(); style.remove(); },
  };
}
