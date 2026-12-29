// One selected case, one form. No socket, HTTP proxy, debug recorder or submit capability.
export function dafForm() {
  const root = document.querySelector("#app")?._vnode;
  const seen = new Set(),
    matches = new Set();
  function walk(v) {
    if (!v || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    const c = v.component;
    if (c?.refs?.vueformRef?.el$) matches.add(c.refs.vueformRef);
    walk(c?.subTree);
    if (Array.isArray(v.children)) v.children.forEach(walk);
    walk(v.suspense?.activeBranch);
  }
  walk(root);
  if (matches.size !== 1)
    throw Error("Open a blank Form 195 and wait for it to load.");
  return [...matches][0];
}
export function dafHere() {
  return (
    location.origin === "https://forms.temco.ai" &&
    location.pathname === "/form/195/submit-form"
  );
}
export async function fillDAF(data) {
  if (!dafHere() || !data || !/^([A-Z0-9_-]{1,24})$/.test(data.code))
    throw Error("Check the form and employee.");
  const form = dafForm();
  const defaults = {
    email_1: data.generalManagerEmail,
    select_3: data.division,
    temcoregions: data.region,
    select_2: data.regionalManagerEmail,
    date: data.formDate,
  };
  const fields = {
    ...defaults,
    temcosites: data.site,
    select_10: data.department,
    select: data.level,
    select_1: data.area,
    date_1: data.date, // Date of instance, even for a draft prepared earlier.
    textarea: data.details,
    textarea_2: data.action,
  };
  const check = () => {
    if (!dafHere() || form !== dafForm())
      throw Error("Form changed. Reconnect.");
    for (const k of [
      "temcoemployees",
      ...Object.keys(fields),
      "temcoemployees_1",
      "textarea_3",
      "signature",
      "signature_1",
      "signature_2",
      "date_3",
      "date_4",
      "date_5",
      "multifile_1",
    ]) {
      const v = form.data[k];
      if (Object.hasOwn(defaults, k) && v === defaults[k]) continue;
      if (k === "select_10" && (v === "Technician" || v === data.department))
        continue;
      if (v && (!Array.isArray(v) || v.length))
        throw Error(
          "Use an empty form. Existing entries will not be replaced.",
        );
    }
  };
  check();
  const employee = form.el$("temcoemployees").input;
  employee.search = data.code;
  const until = Date.now() + 8000;
  let hits = [];
  do {
    await new Promise((resolve) => setTimeout(resolve, 120));
    hits = (employee.eo || []).filter(
      (r) => r.value === r.label && r.label?.startsWith("(" + data.code + ") "),
    );
  } while (!hits.length && Date.now() < until);
  if (hits.length !== 1)
    throw Error("Could not confirm one employee code in the directory.");
  const values = { temcoemployees: hits[0].value, ...fields };
  for (const [key, value] of Object.entries(values)) {
    const el = form.el$(key);
    if (!value || !el?.update)
      throw Error("Missing or unsupported form field.");
    if (key.startsWith("select") || key.startsWith("temco")) {
      if (!el.input?.eo?.some((r) => r.value === value))
        throw Error("Check the current dropdown options on Form 195.");
    }
  }
  check();
  for (const [key, value] of Object.entries(values))
    if (form.data[key] !== value) form.el$(key).update(value);
  await new Promise((resolve) => setTimeout(resolve, 150));
  if (
    !dafHere() ||
    form !== dafForm() ||
    Object.entries(values).some(([key, v]) => form.data[key] !== v)
  )
    throw Error(
      "Some fields did not match. Inspect the form before continuing.",
    );
}
export function startDAF(origin) {
  if (!dafHere()) return;
  document.getElementById("temco-daf")?.remove();
  const box = document.createElement("div");
  box.id = "temco-daf";
  box.style.cssText =
    "position:fixed;right:16px;bottom:16px;z-index:2147483646;max-width:340px;padding:14px;background:#132e42;color:white;border-radius:12px;font:14px/1.5 system-ui";
  const note = document.createElement("div"),
    open = document.createElement("button"),
    close = document.createElement("button");
  note.textContent = "TemcoTools · Form 195";
  open.textContent = "Choose reviewed case";
  close.textContent = "Close";
  for (const button of [open, close])
    button.style.cssText =
      "background:white;color:#132e42;padding:7px 10px;border:0;margin:8px 6px 0 0;border-radius:6px;cursor:pointer";
  box.append(note, open, close);
  document.body.append(box);
  let stop = () => {};
  close.onclick = () => {
    stop();
    box.remove();
  };
  open.onclick = () => {
    stop();
    try {
      dafForm();
    } catch (e) {
      note.textContent = e.message;
      return;
    }
    const nonce = crypto.randomUUID();
    const popup = window.open(
      origin + "/admin/disciplinary-cases#form195=" + nonce,
      "_blank",
      "popup,width=950,height=800",
    );
    if (!popup) {
      note.textContent = "Allow the case selection popup.";
      return;
    }
    const timer = setTimeout(() => {
      stop();
      note.textContent = "Selection expired. Choose again.";
    }, 300000);
    stop = () => {
      clearTimeout(timer);
      window.removeEventListener("message", receive);
    };
    async function receive(event) {
      if (
        event.source !== popup ||
        event.origin !== origin ||
        event.data?.nonce !== nonce ||
        event.data.type !== "temco-daf-fill" ||
        !box.isConnected ||
        !dafHere()
      )
        return;
      stop();
      open.disabled = true;
      let ok = false;
      try {
        await fillDAF(event.data.fields);
        ok = true;
        note.textContent =
          "Draft filled. Verify employee and fields. Sign and submit manually.";
      } catch (e) {
        note.textContent = e.message || "Check the form before continuing.";
        open.disabled = false;
      }
      popup.postMessage({ type: "temco-daf-result", nonce, ok }, origin);
    }
    window.addEventListener("message", receive);
  };
}
