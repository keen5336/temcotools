import assert from "node:assert/strict";
import test from "node:test";
import { createDriverCheckIn } from "./wms-checkin.mjs";

const date = "2026-12-28";
const row = { Pocd_Uid: 11, RouteNumber: "SH01", Driver: "Sample & Driver", Status: "Delivery Prep" };
const dialog = `var pocd_Uid = 11; var warehouseUid = 162; var hideLoadCheckInOut = false;
<input type="button" value="Check In Driver" id="loadCheckInOutButton">
oF.baseObjects.dateInput.init('driverDispatchDate', {"value": new Date(2026,11,28,0,0,0)});
oF.baseObjects.textBox.init('driverInput', {"value":"Sample & Driver"});`;

function fixture() {
  const calls = [];
  const data = { rows: [{ ...row }], state: { Success: true, HasCheckInDate: false, HasCheckOutDate: false },
    show: true, dialog, allow: true, accept: true, lost: false, calls };
  data.api = createDriverCheckIn(async (href, init) => {
    const url = new URL(href);
    const action = url.pathname.split("/").pop();
    const fields = Object.fromEntries(init.body || url.searchParams);
    calls.push({ action, fields });
    assert.equal(init.method, ["GetDeliveryRoutes", "LoadCheckIn"].includes(action) ? "POST" : "GET");
    assert.equal(init.redirect, "error");
    switch (action) {
      case "GetDeliveryRoutes": return Response.json({ Success: true, Data: data.rows });
      case "ShowDriverCheckInOutButton": return Response.json({ Show: data.show });
      case "CanDriverCheckInOut": return Response.json(data.state);
      case "GetCheckInOutDriver": return new Response(data.dialog);
      case "CanPerformLoadCheckInOut": return Response.json({ Success: data.allow });
      case "LoadCheckIn":
        if (data.accept) data.state.HasCheckInDate = true;
        if (data.lost) throw new Error("Lost response");
        return Response.json({ Success: data.accept });
      default: throw new Error(action);
    }
  }, "https://warehouse.invalid");
  data.writes = () => calls.filter(c => c.action === "LoadCheckIn");
  return data;
}

test("preview only reads and confirmation uses WMS preflight, one check-in and a status read", async () => {
  const f = fixture();
  f.rows.push({ ...row, Equipment: "Totals:" }, { ...row, RouteNumber: "-NO ROUTE-" },
    { ...row, Pocd_Uid: 12, Driver: "" }, { ...row, Pocd_Uid: 13, Status: "Route Closed" });
  const rows = await f.api.preview(date);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(r => !r.reason), [true, false, false]);
  assert.deepEqual(f.calls[0].fields, { warehouseUid: "162", dispatchDate: "2026/12/28", hideCheckOuted: "false" });
  assert.equal(f.writes().length, 0);
  const results = await f.api.apply(date, [rows[0], rows[0]]);
  assert.equal(results[0].verified, true);
  assert.equal(f.writes().length, 1);
  assert.deepEqual(f.calls.slice(-6).map(c => c.action), ["ShowDriverCheckInOutButton", "CanDriverCheckInOut",
    "GetCheckInOutDriver", "CanPerformLoadCheckInOut", "LoadCheckIn", "CanDriverCheckInOut"]);
  const fields = { pocd_Uid: "11", pocd_DriverName: row.Driver, loadingDockUid: "0" };
  assert.deepEqual(f.calls.at(-3).fields, { ...fields, checkOut: "false" });
  assert.deepEqual(f.writes()[0].fields, { ...fields, warehouseUid: "162" });
});

test("changed board, invalid flags, wrong dialog and WMS veto all prevent submission", async () => {
  for (const change of [
    f => f.rows.pop(), f => f.rows.push(row), f => f.rows[0].Driver = "Other",
    f => f.rows[0].RouteNumber = "SH03", f => f.rows[0].Status = "Loading",
    f => f.show = false, f => f.state.HasCheckInDate = true, f => f.state.HasCheckOutDate = true,
    f => delete f.state.HasCheckOutDate, f => f.state.Success = false, f => f.allow = false,
    ...["162", "11;", "Sample", "Check In Driver", "false", "2026,11,28"].map(s => f => f.dialog = dialog.replace(s, "other")),
  ]) {
    const f = fixture();
    const rows = await f.api.preview(date);
    change(f);
    const [result] = await f.api.apply(date, rows);
    assert.ok(result.reason);
    assert.equal(f.writes().length, 0, String(change));
  }
});

test("lost response is reconciled without replay and an uncertain write stops the batch", async () => {
  for (const accept of [true, false]) {
    const f = fixture();
    f.rows.push({ ...row, Pocd_Uid: 12, RouteNumber: "SH02" });
    const rows = await f.api.preview(date);
    f.accept = accept;
    f.lost = true;
    const results = await f.api.apply(date, rows);
    assert.equal(f.writes().length, 1);
    if (accept) assert.equal(results[0].verified, true);
    else {
      assert.equal(results[0].uncertain, true);
      assert.match(results[1].reason, /Skipped/);
    }
  }
});
