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
    throw new DAFError("Open a blank Form 195 and wait for it to load.");
  return [...matches][0];
}
export function dafHere() {
  return (
    location.origin === "https://forms.temco.ai" &&
    location.pathname === "/form/195/submit-form"
  );
}
// Only relay our own field labels and explanations to the picker, never form content.
const dafLabels = {
  temcoemployees: "Employee",
  email_1: "General Manager’s Email",
  select_3: "Division",
  temcoregions: "Region",
  select_2: "Regional Manager’s Email",
  date: "Form Date",
  temcosites: "Employee Location",
  select_10: "EE Department",
  select: "Discipline Type",
  select_1: "Area",
  date_1: "Date of Instance",
  textarea: "Details",
  textarea_2: "Coaching or Disciplinary Action",
};
class DAFError extends Error {}

function dafOptions(input) {
  // Region is a native select. Vueform's searchable dropdowns use eo.
  return input?.tagName === "SELECT"
    ? Array.from(input.options)
    : (input?.eo ?? []);
}

export async function fillDAF(data) {
  if (!dafHere() || !data || !/^([A-Z0-9_-]{1,24})$/.test(data.code))
    throw new DAFError("Check the form and employee.");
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
      throw new DAFError("Form changed. Reconnect.");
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
        throw new DAFError(
          `Use an empty form. ${dafLabels[k] ?? "A protected field"} already has an entry.`,
        );
    }
  };
  check();
  const employee = form.el$("temcoemployees")?.input;
  if (!employee)
    throw new DAFError("Employee search is unavailable. Reload Form 195.");
  employee.search = data.code;
  const until = Date.now() + 8000;
  let hits = [];
  do {
    await new Promise((resolve) => setTimeout(resolve, 120));
    hits = dafOptions(employee).filter(
      (r) => r.value === r.label && r.label?.startsWith("(" + data.code + ") "),
    );
  } while (!hits.length && Date.now() < until);
  if (hits.length !== 1)
    throw new DAFError("Could not confirm one employee code in the directory.");
  const values = { temcoemployees: hits[0].value, ...fields };
  for (const [key, value] of Object.entries(values)) {
    const el = form.el$(key);
    if (!value || typeof el?.update !== "function")
      throw new DAFError(
        `Missing or unsupported field on Form 195 · ${dafLabels[key]}.`,
      );
    if (key.startsWith("select") || key.startsWith("temco")) {
      const available = () =>
        dafOptions(el.input).some((r) => r.value === value && !r.disabled);
      // The site and region lists load independently of employee search.
      if (key === "temcoregions" || key === "temcosites") {
        while (
          !available() &&
          !dafOptions(el.input).some((r) => r.value && !r.disabled) &&
          Date.now() < until
        )
          await new Promise((resolve) => setTimeout(resolve, 120));
      }
      if (!available())
        throw new DAFError(
          `Check the ${dafLabels[key]} dropdown on Form 195. The expected option is unavailable.`,
        );
    }
  }
  check();
  for (const [key, value] of Object.entries(values))
    if (form.data[key] !== value) form.el$(key).update(value);
  await new Promise((resolve) => setTimeout(resolve, 150));
  if (!dafHere() || form !== dafForm())
    throw new DAFError("Form changed. Inspect it before continuing.");
  for (const [key, value] of Object.entries(values)) {
    if (form.data[key] !== value)
      throw new DAFError(
        `${dafLabels[key]} did not match. Inspect the form before continuing.`,
      );
  }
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
      note.textContent = "Checking Form 195…";
      let ok = false;
      let reason = "";
      try {
        await fillDAF(event.data.fields);
        ok = true;
        note.textContent =
          "Draft filled. Verify employee and fields. Sign and submit manually.";
      } catch (e) {
        reason =
          e instanceof DAFError
            ? e.message
            : "Could not confirm the fill. Check Form 195 before continuing.";
        note.textContent = reason;
        open.disabled = false;
      }
      popup.postMessage(
        { type: "temco-daf-result", nonce, ok, reason },
        origin,
      );
    }
    window.addEventListener("message", receive);
  };
}
