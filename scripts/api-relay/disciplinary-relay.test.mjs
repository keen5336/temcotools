import test from "node:test";
import assert from "node:assert/strict";
import { fillDAF } from "./disciplinary.mjs";
test("Form 195 requires a unique employee, blank fields and exact options, with no submit or signature fields", async (t) => {
  const data = {
    code: "DEMO",
    site: "Sample",
    level: "WRITTEN WARNING",
    area: "ATTENDANCE",
    department: "Warehouse",
    date: "2026-12-10",
    details: "Test details",
    action: "Sample expectation",
  };
  const row = { label: "(DEMO) Test", value: "(DEMO) Test" };
  const employee = { eo: [row, row] };
  const form = {
    data: { select_10: "Technician" },
    el$(k) {
      return {
        input:
          k === "temcoemployees"
            ? employee
            : { eo: Object.values(data).map((value) => ({ value })) },
        update(v) {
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
  assert.deepEqual(form.data, { select_10: "Technician" });
  await fillDAF(data);
  assert.deepEqual(form.data, {
    select_10: "Warehouse",
    temcoemployees: row.label,
    temcosites: "Sample",
    select: "WRITTEN WARNING",
    select_1: "ATTENDANCE",
    date_1: data.date,
    textarea: data.details,
    textarea_2: data.action,
  });
  await assert.rejects(fillDAF(data), /empty form/);
  form.data = { select_10: "Technician" };
  data.area = "UNIFORM / DRESS CODE";
  data.level = "MANAGER NOTES";
  await fillDAF(data);
  assert.equal(form.data.select_1, data.area);
  assert.equal(form.data.select, data.level);
  assert.equal(form.data.textarea, data.details);
  assert.equal(form.data.signature, undefined);
});
