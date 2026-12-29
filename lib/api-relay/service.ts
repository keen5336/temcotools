import { withPaycom } from "@/lib/api-relay/paycom";
import { sthOrigin } from "../dmp-relay";
import { sthOperations, type SthLookup } from "../sth";
import { apiRelayControl, type RelayOwner } from "./control";
import { listRelayDefinitions, validateRelayBinding } from "./definitions";
import { lookupOperation, type Lookup } from "../dmp-core";
import { buildRelayRequest, deliveryOperations } from "./config";
import { RelayError, resolveRelayDefinition } from "./model";
import type { RelayConnection, RelayStatus } from "./types";
import { livePasswordSession } from "@/lib/auth/sessions";

export async function relayConnections(owner: RelayOwner): Promise<RelayConnection[]> {
  return (await apiRelayControl("connections", owner)).connections;
}

export async function getRelayStatus(owner: RelayOwner, includePaycom = false): Promise<RelayStatus> {
  const definitions = withPaycom(await listRelayDefinitions(), includePaycom);
  const summaries = definitions.filter(row => row.enabled).map(row => ({ id: row.id, name: row.name, origins: row.origins, pathPrefix: row.pathPrefix, operations: Object.entries(row.operations).map(([id, op]) => ({ id, label: op.label })) }));
  try {
    const connections = await relayConnections(owner);
    const current: RelayConnection[] = [];
    for (const connection of connections) {
      if (!includePaycom && connection.relayId === "paycom") continue;
      try {
        const rule = resolveRelayDefinition(definitions, connection.origin, connection.pathname);
        if (rule.id !== connection.relayId || rule.revision !== connection.relayRevision) throw new RelayError("Relay binding changed.", 409);
        if (!connection.creatingSessionId || !await livePasswordSession(connection.creatingSessionId, owner.userId)) throw new RelayError("Relay binding changed.", 409);
        if (connection.creatingSessionId !== owner.sessionId) {
          await apiRelayControl("lease", { userId: owner.userId, sessionId: connection.creatingSessionId });
        }
        current.push(connection);
      } catch (error) {
        // An unavailable DB or lease service cannot establish a revocation.
        if (!(error instanceof RelayError)) throw error;
        await apiRelayControl("disconnect", owner, { connectionId: connection.id });
      }
    }
    return { userId: owner.userId, definitions: summaries, connections: current, serviceError: null };
  } catch { return { userId: owner.userId, definitions: summaries, connections: [], serviceError: "API relay service is unavailable. Connection status could not be confirmed." }; }
}

// Shared entry point for any authenticated Temco server page/route. Clients
// select a connection and named operation; they never supply an arbitrary URL.
async function boundRelay(owner: RelayOwner, connectionId: string) {
  const connection = (await relayConnections(owner)).find(row => row.id === connectionId);
  if (!connection) throw new RelayError("Select one of your connected API relays.", 404);
  const definition = await validateRelayBinding({ ...connection, owner: { userId: owner.userId, sessionId: connection.creatingSessionId } });
  if (connection.creatingSessionId && connection.creatingSessionId !== owner.sessionId) {
    await apiRelayControl("lease", { userId: owner.userId, sessionId: connection.creatingSessionId });
  }
  return { definition, connection };
}

export async function requestViaRelay(owner: RelayOwner, connectionId: string, operation: string, input: unknown = {}) {
  const { definition } = await boundRelay(owner, connectionId);
  const request = buildRelayRequest(definition.operations, operation, input);
  return apiRelayControl("request", owner, { connectionId, request });
}

// These payloads are generated from warehouse records on the server. They are
// never exposed as generic operations accepting arbitrary relay parameters.
export async function reverseRelay(owner: RelayOwner, connectionId: string) {
  const { definition, connection } = await boundRelay(owner, connectionId);
  if (definition.id !== "wms" || !connection.ready || connection.sleeping) {
    throw new RelayError("Open the signed-in WMS tab and run Connect Temco.", 409);
  }
  const operations = {
    upload: ["UploadMatchInventory", "application/x-temco-reverse-xlsx"],
    match: ["MatchReturnInventory", "application/json; charset=UTF-8"],
    generate: ["PrintLabelsReverseLabeling", "application/x-www-form-urlencoded; charset=UTF-8"],
  };
  return (operation: keyof typeof operations, body: string) => {
    const [name, type] = operations[operation];
    const request = { method: "POST", path: "/PODWeb/ReverseLabeling/" + name, timeoutMs: 90000,
      headers: { "Content-Type": type, "X-Requested-With": "XMLHttpRequest" }, body };
    return apiRelayControl("request", owner, { connectionId, request });
  };
}

// Resolve the session again at dispatch. Managed overrides must still match
// the fixed, read-only DMP contract for the selected lookup.
export async function requestDmpLookup(owner: RelayOwner, connectionId: string, lookup: Lookup) {
  const { definition, connection } = await boundRelay(owner, connectionId);
  if (definition.id !== "dmp" || connection.origin !== "https://dmp.extapps.homedepot.com" ||
      !connection.ready || connection.sleeping) throw new RelayError("Reconnect your signed-in DMP tab.", 409);
  const { name, input } = lookupOperation(lookup);
  const request = buildRelayRequest(deliveryOperations(), name, input);
  if (definition.operations[name]?.path !== deliveryOperations()[name].path ||
      (definition.operations[name].method || "GET") !== "GET") {
    throw new RelayError("This DMP lookup is unavailable in the current relay configuration.", 409);
  }
  return apiRelayControl("request", owner, { connectionId, request });
}

export async function requireSthConnection(owner: RelayOwner, connectionId: string) {
  const { definition, connection } = await boundRelay(owner, connectionId);
  const configured = Object.entries(sthOperations).every(([name, spec]) => {
    const op = definition.operations[name];
    return op?.path === spec.path && (op.method || "GET") === "GET" &&
      (name !== "mars_returns" || op.responseType === "base64");
  });
  if (definition.id !== "dmp-sth" || connection.origin !== sthOrigin || !connection.ready || connection.sleeping ||
      definition.identityPath !== "/api/dmp/user/v2" || definition.subjectPath !== "ldapId" || !configured)
    throw new RelayError("Reconnect your signed-in Ship to Home tab.", 409);
}

export async function requestSthLookup(owner: RelayOwner, connectionId: string, lookup: SthLookup) {
  await requireSthConnection(owner, connectionId);
  const request = buildRelayRequest(sthOperations, lookup.name, lookup.input);
  return apiRelayControl("request", owner, { connectionId, request });
}
