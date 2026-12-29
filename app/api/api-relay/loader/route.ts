import { withPaycom } from "@/lib/api-relay/paycom";
import { adaptPlannerDistance } from "@/lib/api-relay/manifest-distance";
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { manifestSites } from "@/lib/api-relay/manifest-sites";
import { relayAppOrigin } from "@/lib/api-relay/http";
import { resolveRelayDefinition } from "@/lib/api-relay/model";
import { MAX_CONCURRENT, MAX_RESPONSE_BYTES } from "@/scripts/api-relay/protocol.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "cross-origin" };

export async function GET(request: NextRequest) {
  try {
    // The public loader only selects a script. Pairing checks account access separately from admin recording.
    const definitions = withPaycom(await manifestSites(), true);
    const origin = request.nextUrl.searchParams.get("origin");
    const pathname = request.nextUrl.searchParams.get("pathname");
    if (origin === "https://forms.temco.ai") {
      if (process.env.TEMCO_DEV_MODE || pathname !== "/form/195/submit-form") throw new Error("Unsupported form.");
      const local = readFileSync(join(process.cwd(), "scripts/api-relay/disciplinary.mjs"), "utf8").replace(/^export /gm, "");
      return new Response(`(()=>{
${local}
startDAF(${JSON.stringify(relayAppOrigin(request))});})();`, { headers });
    }
    const legacy = origin === null && pathname === null;
    const definition = legacy ? definitions.find(row => row.id === "dmp" && row.enabled) : resolveRelayDefinition(definitions, origin || "", pathname || "");
    if (!definition) throw new Error("This API relay is disabled.");
    const base = new URL(relayAppOrigin(request));
    const ws = new URL("/api/api-relay/ws", base);
    ws.protocol = base.protocol === "https:" ? "wss:" : "ws:";
    if (process.env.NODE_ENV !== "production") ws.port = process.env.API_RELAY_PUBLIC_PORT || "3003";
    const stagingPreview = definition.id === "wms" && process.env.TEMCO_DEV_MODE === "copy";
    const config = { stagingPreview, name: definition.name, relayId: definition.id, relayRevision: definition.revision, pathPrefix: definition.pathPrefix, ...(legacy ? {} : { pathname }), temcoOrigin: base.origin, wsUrl: ws.href, allowedOrigins: legacy ? definition.origins : [origin], maxConcurrent: MAX_CONCURRENT, maxResponseBytes: MAX_RESPONSE_BYTES };
    const debug = ["debug-policy.mjs", "debug-recorder.mjs", "debug-panel.mjs"].map(file =>
      readFileSync(join(process.cwd(), "scripts/api-relay", file), "utf8").replace(/^export /gm, "")).join("\n");
    const debugPaths = Object.values(definition.operations).map(op => op.path.split("?")[0]);
    const protocol = readFileSync(join(process.cwd(), "scripts/api-relay/protocol.mjs"), "utf8").replace(/^export /gm, "");
    const executor = readFileSync(join(process.cwd(), "scripts/api-relay/executor.mjs"), "utf8").replace(/^export /gm, "");
    const points = definition.id === "paycom"
      ? ["paycom-points", "paycom-warnings"].map(name => readFileSync(join(process.cwd(), "scripts/api-relay", name + ".mjs"), "utf8").replace(/^export /gm, "")).join("\n")
      : "";
    const planner = definition.id === "routeplanner";
    const plannerFiles = planner ? ["planner-columns", "planner-manifest", "planner-dashboard", "planner-summary", "planner-archive", "planner-archive-panel", "planner-panel"] : [];
    if (planner && process.env.TEMCO_DEV_MODE === "copy") plannerFiles.push("planner-print");
    const plannerScript = plannerFiles.map(name =>
      readFileSync(join(process.cwd(), "scripts/api-relay", name + ".mjs"), "utf8")
        .replace(/^export /gm, "").replace(/^import .* from ".+";$/gm, "")).join("\n");
    const workflow = planner || (["dmp-sth", "dmp"].includes(definition.id) && process.env.TEMCO_DEV_MODE !== "live") ||
      definition.id === "wms"
      ? readFileSync(join(process.cwd(), "scripts/api-relay/workflow.mjs"), "utf8").replace(/^export /gm, "") +
        "\nconst temcoWorkflowCss=" + JSON.stringify(readFileSync(join(process.cwd(), "scripts/api-relay/workflow.css"), "utf8")) + ";"
      : "";
    const boardActions = definition.id === "wms"
      ? (stagingPreview ? ["wms-recon"] : ["wms-checkin", "wms-recon", "wms-recon-run"])
        .map(name => readFileSync(join(process.cwd(), "scripts/api-relay", name + ".mjs"), "utf8")
          .replace(/^export /gm, "")).join("\n")
      : "";
    // Older WMS definitions capture native fetch for their standalone board
    // actions. Adapt only that binding, leaving the host page untouched.
    const program = definition.id === "wms"
      ? definition.program.replace(/^const nativeFetch = window\.fetch\.bind\(window\);/m, "const nativeFetch = createWmsFetch(window.fetch.bind(window));")
      : planner ? adaptPlannerDistance(plannerScript + "\n" + definition.program) : definition.program;
    // Check the actual tab before any admin-authored code runs. The query is a
    // selection hint, never proof that the script is executing on that site.
    const guard = `const config=${JSON.stringify(config)};if(!config.allowedOrigins.includes(location.origin)||!relayPathMatches(location.pathname,config.pathPrefix)||(config.pathname&&location.pathname!==config.pathname)){alert('This relay is not approved for the current page. Run Connect Temco again.');return;}if(window.__temcoApiRelay?.busy?.()){alert('Relay work is still running. Wait for its original result.');return;}`;
    return new Response(`(()=>{${protocol}\n${guard}\nconfig.debugPaths=${JSON.stringify(debugPaths)};\n${debug}\n${points}\n${executor}\n${boardActions}\n${workflow}\n${program}\nstartTemcoSiteRelay(config);})();`, { headers });
  } catch {
    // A classic script must explain a refused selection to its invoking tab.
    // No fallback payload or connection is created for an unsupported site.
    return new Response("alert('No enabled Temco API relay matches this page. Check its site/path with an administrator, then run Connect Temco again.');", { headers });
  }
}
