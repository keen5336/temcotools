import test from "node:test";
import assert from "node:assert/strict";
import { fillDAF } from "./disciplinary.mjs";
test("Form 195 requires a unique employee, blank fields and exact options, with no submit or signature fields", async (t) => {
  const data = {
    code: "DEMO",
    site: "Sample",
    generalManagerEmail: "general@example.test",
    division: "APPLIANCE NORTH",
    region: "Appl-Northern Plains",
    regionalManagerEmail: "regional@example.test",
    formDate: "2026-12-29",
    level: "WRITTEN WARNING",
    area: "ATTENDANCE",
    department: "Warehouse",
    date: "2026-12-10",
    details: "Test details",
    action: "Sample expectation",
  };
  const row = { label: "(DEMO) Test", value: "(DEMO) Test" };
  const employee = { eo: [row, row] };
  // The region control is an HTMLSelectElement, unlike the other pickers.
  const region = {
    tagName: "SELECT",
    options: [{ value: "Other" }, { value: data.region }],
  };
  const form = {
    data: { select_10: "Technician" },
    updates: [],

    el$(k) {
      return {
        input:
          k === "temcoemployees"
            ? employee
            : k === "temcoregions"
              ? region
              : { eo: Object.values(data).map((value) => ({ value })) },
        update(v) {
          form.updates.push(k);
          form.data[k] = v;
        },
      };
    },
  };
  globalThis.location = {
    origin: "https://forms.temco.ai",
    pathname: "/form/194/submit-form",
  };
  globalThis.document = {
    querySelector: () => ({
      _vnode: { component: { refs: { vueformRef: form } } },
    }),
  };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.location;
  });
  await assert.rejects(fillDAF(data), /Check the form/);
  location.pathname = "/form/195/submit-form";
  await assert.rejects(fillDAF(data), /one employee/);
  employee.eo = [row];
  form.data.textarea_3 = "Already written";
  await assert.rejects(fillDAF(data), /empty form/);
  delete form.data.textarea_3;
  await assert.rejects(fillDAF({ ...data, level: "Invalid" }), /dropdown/);
  for (const field of ["division", "region", "regionalManagerEmail"])
    await assert.rejects(fillDAF({ ...data, [field]: "Unknown" }), /dropdown/);
  region.options[1].disabled = true;
  await assert.rejects(fillDAF(data), /Region dropdown/);
  region.options[1].disabled = false;
  await assert.rejects(fillDAF({ ...data, formDate: undefined }), /Missing/);
  for (const field of [
    "email_1",
    "select_3",
    "temcoregions",
    "select_2",
    "date",
  ]) {
    form.data[field] = "Manually entered";
    await assert.rejects(fillDAF(data), /empty form/);
    delete form.data[field];
  }
  assert.deepEqual(form.updates, []);
  assert.deepEqual(form.data, { select_10: "Technician" });
  // Options can arrive later than the employee directory response.
  const options = region.options;
  region.options = [];
  setTimeout(() => {
    region.options = options;
  }, 230);
  await fillDAF(data);
  assert.deepEqual(form.data, {
    select_10: "Warehouse",
    temcoemployees: row.label,
    temcosites: "Sample",
    email_1: data.generalManagerEmail,
    select_3: data.division,
    temcoregions: data.region,
    select_2: data.regionalManagerEmail,
    date: data.formDate,
    select: "WRITTEN WARNING",
    select_1: "ATTENDANCE",
    date_1: data.date,
    textarea: data.details,
    textarea_2: data.action,
  });
  await assert.rejects(fillDAF(data), /empty form/);
  form.data = {
    select_10: "Technician",
    email: "submitter@example.test",
    date: data.formDate,
    email_1: data.generalManagerEmail,
  };
  form.updates.length = 0;
  data.area = "UNIFORM / DRESS CODE";
  data.level = "MANAGER NOTES";
  await fillDAF(data);
  assert.equal(form.data.select_1, data.area);
  assert.equal(form.data.select, data.level);
  assert.equal(form.data.textarea, data.details);
  assert.equal(form.data.signature, undefined);
  assert.equal(form.data.email, "submitter@example.test");
  assert.equal(form.data.date, data.formDate);
  assert.equal(form.data.date_1, data.date);
  assert.ok(
    !form.updates.some((k) => ["date", "email_1", "email"].includes(k)),
  );
});
