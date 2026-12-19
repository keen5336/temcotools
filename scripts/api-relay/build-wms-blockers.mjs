// Produce a draft from the administrator's current definition, never publish it here.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Script } from "node:vm";
import { createBlockerActions, createBlockerScan } from "./wms-blockers.mjs";

export function buildWmsBlockerProgram(definition) {
  if (definition.id !== "wms" || definition.revision !== 9) throw new Error("Expected the reviewed WMS revision 9.");
  let program = definition.program;
  function replaceSection(start, end, replacement = "") {
    const from = program.indexOf(start);
    const to = program.indexOf(end, from);
    if (from < 0 || to < 0 || from !== program.lastIndexOf(start) || to !== program.lastIndexOf(end)) {
      throw new Error("The managed WMS source changed. Review the new program first.");
    }
    program = program.slice(0, from) + replacement + program.slice(to);
  }
  replaceSection("  const PARTITION_COLS =", "  const todayYmd =");
  replaceSection("  const fetchTree =", "  actionsToggle.onclick =");
  replaceSection("  const inspectRouteBlockers =", "  let activeStagingNonce =", `  const runBlockerScan = createBlockerScan({
    ui, nativeFetch, warehouseUid: WAREHOUSE_UID, isRealRoute, routeBlockers, busy: () => busy,
    setBusy, dateInput, getDateOrError, output, mk, tryRefreshBoard,
  });

`);
  const result = [program, createBlockerActions.toString(), createBlockerScan.toString()].join("\n\n");
  new Script("(()=>{" + result + "\n})();");
  return result;
}

// Run with Node and pass a JSON WMS definition on stdin. Output is the public
// injection program only. No network access, definition save or WMS edit.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(buildWmsBlockerProgram(JSON.parse(readFileSync(0, "utf8"))));
}
