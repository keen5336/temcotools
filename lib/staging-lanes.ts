import { editorPlan, manualBoardIssues, type LaneMove } from "./staging-editor";
import { readBoard, boardIssues, type Board } from "./staging-board";
import { approvedRoutes, recordDispatch, savedDispatch } from "./dispatch-staging";
import { isSameWarehouseDay } from "@/lib/pick-waves-manifest-core";
import { requireReviewedPlan, reviewId, unverifiedRoutes } from "@/lib/staging-review";
import { prisma } from "@/lib/db/warehouse";
import type { RelayOwner } from "@/lib/api-relay/control";
import { RelayError } from "@/lib/api-relay/model";
import { getRelayStatus, requestViaRelay } from "@/lib/api-relay/service";
import { listManifestDates, type ManifestRouteSummary } from "@/lib/manifests";
import { normalizeManifestDate } from "@/lib/manifests-core";
import { listPickWaveLocations } from "@/lib/pick-wave-locations";
import {
  computeStagingPlan,
  pendingTruck, type StagingEdit,
  defaultLaneBlocked,
  extractRouteNumber,
  normalizeRouteCode,
  parseLaneParts,
  parseWmsWarehouseRoutesPayload,
  stagingConfigUpdateSchema,
  StagingLaneValidationError,
  stagingConfig,
  type StagingLaneConfigState,
  type StagingLaneRuleState,
  type StagingPlanResult,
  type WmsWarehouseRoute,
} from "@/lib/staging-lanes-core";

export { StagingLaneValidationError };
export type { StagingLaneConfigState, StagingLaneRuleState, StagingPlanResult, WmsWarehouseRoute };

export async function ensureStagingLaneState(): Promise<{
  config: StagingLaneConfigState;
  lanes: StagingLaneRuleState[];
}> {
  const [existingConfig, existingRules, configuredLocations] = await Promise.all([
    prisma.stagingLaneConfig.findUnique({ where: { id: "default" } }),
    prisma.stagingLaneRule.findMany({ orderBy: [{ door: "asc" }, { letter: "asc" }, { lane: "asc" }] }),
    listPickWaveLocations(),
  ]);

  const configRow =
    existingConfig ??
    (await prisma.stagingLaneConfig.create({
      data: {
        id: "default",
        fillStrategy: "letter_first",
        doorDirection: "desc",
        clearInactiveRoutes: true,
      },
    }));

  const existingSet = new Set(existingRules.map((r) => r.lane));
  const missing = configuredLocations.filter((loc) => !existingSet.has(loc));
  if (missing.length > 0) {
    await prisma.stagingLaneRule.createMany({
      data: missing.map((lane) => {
        const { door, letter } = parseLaneParts(lane);
        return {
          lane,
          door,
          letter,
          blocked: defaultLaneBlocked(lane),
          lockedRoute: null,
        };
      }),
      skipDuplicates: true,
    });
  }

  const allRules =
    missing.length > 0
      ? await prisma.stagingLaneRule.findMany({ orderBy: [{ door: "asc" }, { letter: "asc" }, { lane: "asc" }] })
      : existingRules;

  return {
    config: stagingConfig(configRow),
    lanes: allRules.map((r) => ({
      lane: r.lane,
      door: r.door,
      letter: r.letter,
      blocked: r.blocked,
      lockedRoute: r.lockedRoute,
    })),
  };
}

export async function saveStagingLaneState(input: unknown, userId?: string) {
  const parsed = stagingConfigUpdateSchema.safeParse(input);
  if (!parsed.success) {
    throw new StagingLaneValidationError(parsed.error.issues[0]?.message || "Invalid staging lane configuration.");
  }

  const { config, lanes } = parsed.data;
  const seenRoutes = new Map<string, string>();
  const normalizedLanes = lanes.map((entry) => {
    const lane = entry.lane.trim().toUpperCase();
    const { door, letter } = parseLaneParts(lane);
    const lockedRoute = normalizeRouteCode(entry.lockedRoute);
    if (lockedRoute) {
      const prevLane = seenRoutes.get(lockedRoute);
      if (prevLane && prevLane !== lane) {
        throw new StagingLaneValidationError(`Route ${lockedRoute} cannot be locked to both ${prevLane} and ${lane}.`);
      }
      seenRoutes.set(lockedRoute, lane);
    }
    // A lane with a locked route cannot simultaneously be blocked.
    const blocked = lockedRoute ? false : Boolean(entry.blocked);
    return { lane, door, letter, blocked, lockedRoute };
  });

  await prisma.$transaction(async (tx) => {
    await tx.stagingLaneConfig.upsert({
      where: { id: "default" },
      create: {
        id: "default",
        fillStrategy: config.fillStrategy,
        doorZones: config.doorZones,
        doorDirection: config.doorDirection,
        clearInactiveRoutes: config.clearInactiveRoutes,
        updatedByUserId: userId ?? null,
      },
      update: {
        doorZones: config.doorZones,
        fillStrategy: config.fillStrategy,
        doorDirection: config.doorDirection,
        clearInactiveRoutes: config.clearInactiveRoutes,
        updatedByUserId: userId ?? null,
      },
    });

    // Clear lockedRoute first to avoid unique-constraint conflicts during swaps between lanes.
    await tx.stagingLaneRule.updateMany({ data: { lockedRoute: null } });

    for (const item of normalizedLanes) {
      await tx.stagingLaneRule.upsert({
        where: { lane: item.lane },
        create: item,
        update: {
          door: item.door,
          letter: item.letter,
          blocked: item.blocked,
          lockedRoute: item.lockedRoute,
        },
      });
    }
  });

  return ensureStagingLaneState();
}

async function resolveWmsConnection(owner: RelayOwner, connectionId?: string) {
  const status = await getRelayStatus(owner);
  if (status.serviceError) throw new RelayError(status.serviceError, 503);
  const wmsConnections = status.connections.filter((c) => c.relayId === "wms" && c.ready);
  const selected = connectionId ? wmsConnections.find((c) => c.id === connectionId) : wmsConnections[0];
  if (!selected) {
    throw new RelayError(connectionId
      ? "This WMS connection is no longer active. Reconnect in WMS and reopen Set Staging Lanes."
      : "No ready WMS relay connection found. Open WMS and run Connect Temco first.", 409);
  }
  return selected;
}

export async function fetchWmsWarehouseRoutes(owner: RelayOwner, connectionId?: string): Promise<WmsWarehouseRoute[]> {
  const conn = await resolveWmsConnection(owner, connectionId);
  return readWarehouseRoutes(owner, conn.id);
}

async function readWarehouseRoutes(owner: RelayOwner, connectionId: string): Promise<WmsWarehouseRoute[]> {
  const res = (await requestViaRelay(owner, connectionId, "get_warehouse_routes", {})) as {
    ok?: boolean;
    status?: number;
    body?: string;
    error?: string;
  };
  if (!res?.ok) throw new RelayError(res?.error || "Failed to fetch WMS warehouse routes.", 502);
  if (res.status && (res.status < 200 || res.status >= 300)) {
    throw new RelayError(`WMS GetWarehouseRoutes returned HTTP ${res.status}.`, 502);
  }
  if (typeof res.body !== "string") throw new RelayError("WMS GetWarehouseRoutes returned an empty body.", 502);
  return parseWmsWarehouseRoutesPayload(res.body);
}

export async function syncLocksFromWms(options: {
  owner: RelayOwner;
  connectionId?: string;
  minRouteNumber?: number;
  userId?: string;
}) {
  const minNum = options.minRouteNumber ?? 21;
  const [state, wmsRoutes] = await Promise.all([
    ensureStagingLaneState(),
    fetchWmsWarehouseRoutes(options.owner, options.connectionId),
  ]);

  const byLane = new Map(state.lanes.map((l) => [l.lane, { ...l }]));
  const lockedAdded: { routeNumber: string; lane: string }[] = [];
  const skipped: { routeNumber: string; lane: string; reason: string }[] = [];

  for (const r of wmsRoutes) {
    const num = extractRouteNumber(r.routeNumber);
    if (num === null || num < minNum) continue;
    const lane = r.stagingLocation.trim().toUpperCase();
    if (!lane) continue;
    const target = byLane.get(lane);
    if (!target) {
      skipped.push({ routeNumber: r.routeNumber, lane, reason: "Lane not in configured staging locations" });
      continue;
    }
    // Remove any previous lock for this route on another lane
    for (const entry of byLane.values()) {
      if (entry.lockedRoute === r.routeNumber && entry.lane !== lane) entry.lockedRoute = null;
    }
    target.lockedRoute = r.routeNumber;
    target.blocked = false;
    lockedAdded.push({ routeNumber: r.routeNumber, lane });
  }

  const saved = await saveStagingLaneState(
    {
      config: state.config,
      lanes: [...byLane.values()].map((l) => ({
        lane: l.lane,
        blocked: l.blocked,
        lockedRoute: l.lockedRoute,
      })),
    },
    options.userId,
  );

  return {
    ...saved,
    wmsRouteCount: wmsRoutes.length,
    lockedAdded,
    skipped,
  };
}

export async function getManifestRoutesForDate(rawDate: string) {
  const manifestDate = normalizeManifestDate(rawDate);
  const snapshot = await prisma.routeManifestSnapshot.findFirst({
    where: { manifestDate },
    orderBy: { revision: "desc" },
    include: { createdByUser: { select: { displayName: true } } },
  });
  if (!snapshot) return null;
  const routes = Array.isArray(snapshot.routesJson) ? (snapshot.routesJson as ManifestRouteSummary[]) : [];
  return {
    id: snapshot.id,
    manifestDate: snapshot.manifestDate,
    revision: snapshot.revision,
    createdAt: snapshot.createdAt.toISOString(),
    loadedAt: (snapshot.lastLoadedAt ?? snapshot.createdAt).toISOString(),
    createdBy: snapshot.createdByUser?.displayName ?? null,
    routes,
  };
}

export async function getStagingLanesWorkspace(rawDate?: string) {
  const [state, manifestDates] = await Promise.all([ensureStagingLaneState(), listManifestDates()]);
  const selectedDate = rawDate ? normalizeManifestDate(rawDate) : manifestDates[0]?.manifestDate ?? "";
  const manifest = selectedDate ? await getManifestRoutesForDate(selectedDate) : null;
  const saved = manifest ? await savedDispatch(prisma, selectedDate) : null;
  const previous = saved?.assignments ?? [];
  const routes = manifest && saved ? approvedRoutes(manifest.routes, manifest.id, saved) : [];
  const previewPlan = manifest
    ? computeStagingPlan({
        previous, rules: state.lanes,
        config: state.config,
        manifestRoutes: routes,
      })
    : null;

  return {
    config: state.config,
    lanes: state.lanes,
    manifestDates: manifestDates.map((d) => ({
      manifestDate: d.manifestDate,
      latestRevision: d.latestRevision,
      routeCount: d.routeCount,
      latestCreatedAt: d.latestCreatedAt,
    })),
    selectedDate,
    manifest: manifest
      ? {
          id: manifest.id,
          manifestDate: manifest.manifestDate,
          revision: manifest.revision,
          createdAt: manifest.createdAt,
          createdBy: manifest.createdBy,
          routeCount: manifest.routes.length,
        }
      : null,
    previewPlan, previous, routes: manifest ? routes : null,
  };
}

async function dispatchBoard(owner: RelayOwner, connectionId: string,
  date: string, manifest: Awaited<ReturnType<typeof getManifestRoutesForDate>>, onProgress?: (message: string) => void) {
  const codes = manifest?.routes.map(r => r.routeCode) ?? [];
  const items = manifest && codes.some(pendingTruck) ? await prisma.routeManifestItem.findMany({
    where: {snapshotId: manifest.id, isServiceOrAccessory: false},
    select: {routeCode: true, customerOrderNumber: true},
  }) : [];
  const board = readBoard(date, codes, items,
    (operation, input) => {
      onProgress?.(input.columnName ? "Matching truck orders on the WMS board…" : "Reading the WMS Dispatch Board…");
      return requestViaRelay(owner, connectionId, operation, input);
    });
  // A date can have no published board yet. Manual edits still use the live
  // Warehouse Routes feed and must pass readback even when the board is unavailable.
  if (manifest) return board;
  return board.catch((): Board => ({lanes: {}, matches: [], issues: ["The Dispatch Board is unavailable for this date. Only Warehouse Routes can be checked."]}));
}

function usableManifest(snapshot: Awaited<ReturnType<typeof getManifestRoutesForDate>>) {
  return snapshot && isSameWarehouseDay(snapshot.loadedAt) && snapshot.routes.some(r => r.routeCode.trim()) ? snapshot : null;
}

export async function buildLiveStagingPlan(options: {
  arrange?: boolean;
  owner: RelayOwner;
  dispatchDate: string;
  layout?: LaneMove[];
  edits?: StagingEdit[];
  connectionId?: string;
  onProgress?: (message: string) => void;
}) {
  const manifestDate = normalizeManifestDate(options.dispatchDate);
  const editor = options.layout !== undefined;
  const manifest = usableManifest(await getManifestRoutesForDate(manifestDate));
  if (!manifest && (!editor || options.arrange))
    throw new StagingLaneValidationError(`Load the Route Manifest for ${manifestDate} today in Route Planner, then check again.`);
  const state = await ensureStagingLaneState();
  const saved = await savedDispatch(prisma, manifestDate);
  if (!options.owner.sessionId) throw new RelayError("Sign in again before using the WMS relay.", 401);
  const conn = await resolveWmsConnection(options.owner, options.connectionId);
  const wmsRoutes = (await readWarehouseRoutes(options.owner, conn.id)).sort((a, b) => a.routeNumber.localeCompare(b.routeNumber, "en", { numeric: true }));
  if (!wmsRoutes.length || new Set(wmsRoutes.map(row => row.routeNumber)).size !== wmsRoutes.length ||
      new Set(wmsRoutes.map(row => row.uid)).size !== wmsRoutes.length) {
    throw new StagingLaneValidationError("WMS returned empty or duplicate routes. Check Warehouse Routes and refresh.");
  }

  const board = await dispatchBoard(options.owner, conn.id, manifestDate, manifest, options.onProgress);
  const resolved = (manifest?.routes ?? []).map(r => ({
    ...r, routeCode: board.matches.find(m => m.truck === r.routeCode)?.code ?? r.routeCode,
  }));
  const roster = new Set(resolved.map(r => r.routeCode));
  const partial = Object.keys(board.lanes).some(code => !roster.has(code)) ||
    resolved.some(r => board.lanes[r.routeCode] === undefined || !wmsRoutes.some(w => w.routeNumber === r.routeCode));
  const inputs = {
    previous: manifest ? saved.assignments : [], rules: state.lanes, config: state.config,
    manifestRoutes: resolved, wmsRoutes, partial, boardRoutes: Object.keys(board.lanes),
  };
  const plan = editor ? editorPlan(inputs, options.layout!, options.arrange) :
    computeStagingPlan({...inputs, edits: options.edits});
  for (const link of plan.links) {
    const match = board.matches.find(m => m.code === link.routeCode);
    if (match) link.truck = match.truck;
  }
  const issues = manifest ? boardIssues(plan, board, wmsRoutes) : [...board.issues, ...manualBoardIssues(plan.assignments, board.lanes)];
  const needsSave = !!manifest && (saved.manifestId !== manifest.id || !!plan.removed.length ||
    plan.links.some(l => l.previousCode !== l.routeCode || l.previousLane !== l.lane) ||
    (editor && saved.assignments.some(r => !r.exact)));
  // The visual editor submits explicit destinations against the exact WMS snapshot
  // the operator saw. Re-reading must never silently rebase a drag onto newer data.
  const token = editor
    ? reviewId(JSON.stringify(["layout", manifestDate, conn.id, saved.revision, board, state.config, wmsRoutes]),
        manifest?.id ?? "", state.lanes, editorPlan(inputs, []))
    : reviewId(JSON.stringify([conn.id, saved.revision, board, issues]), manifest!.id, state.lanes, plan);
  return {
    dispatchDate: manifestDate,
    manifest: manifest && {
      id: manifest.id,
      manifestDate: manifest.manifestDate,
      revision: manifest.revision,
      createdAt: manifest.createdAt,
      createdBy: manifest.createdBy,
      routeCount: manifest.routes.length,
    },
    wmsRouteCount: wmsRoutes.length,
    lanes: state.lanes,
    connectionId: conn.id,
    edits: options.edits ?? [],
    previewOnly: process.env.TEMCO_DEV_MODE === "copy",
    savedRevision: saved.revision, needsSave, board, issues,
    reviewId: token,
    plan,
  };
}

export async function applyStagingPlanToWms(options: {
  owner: RelayOwner;
  dispatchDate: string;
  layout?: LaneMove[];
  edits?: StagingEdit[];
  connectionId?: string;
  reviewId: string;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}) {
  options.signal?.throwIfAborted();
  options.onProgress?.("Checking for changes in WMS…");
  const built = await buildLiveStagingPlan(options);
  if (built.previewOnly) throw new StagingLaneValidationError("Dev Copy can preview staging only.");
  requireReviewedPlan(options.reviewId, built.reviewId, built.plan, options.layout !== undefined);
  // The remote read can take long enough to cross midnight or receive a new revision.
  const latest = usableManifest(await getManifestRoutesForDate(built.dispatchDate));
  if (latest?.id !== built.manifest?.id) {
    throw new StagingLaneValidationError("The manifest changed or expired. Check the date and review again.");
  }

  const results: {
    phase: string;
    routeNumber: string;
    fromLane: string;
    toLane: string;
    ok: boolean;
    error?: string;
  }[] = [];

  for (const op of built.plan.wmsOperations) {
    // An in-flight write may already have landed. Never queue the next one after a disconnect.
    options.signal?.throwIfAborted();
    const action = op.stagingLocation ? "Setting " + op.routeNumber + " to " + op.stagingLocation : "Clearing " + op.routeNumber;
    options.onProgress?.("Edit " + (results.length + 1) + " of " + built.plan.wmsOperations.length + " · " + action + "…");
    try {
      const res = (await requestViaRelay(options.owner, built.connectionId, "edit_warehouse_route", {
        uid: op.uid,
        routeNumber: op.routeNumber,
        stagingLocation: op.stagingLocation,
        deluxingLocation: op.deluxingLocation,
        preDeluxeLocation: op.preDeluxeLocation,
        loadingDockUid: op.loadingDockUid,
        driverName: op.driverName,
        monday: op.monday,
        tuesday: op.tuesday,
        wednesday: op.wednesday,
        thursday: op.thursday,
        friday: op.friday,
        saturday: op.saturday,
        sunday: op.sunday,
        isEdit: "true",
      })) as { ok?: boolean; status?: number; body?: string; error?: string };

      if (!res?.ok) {
        // Log the failure category without storing the WMS payload or account details.
        const reason = res?.error ?? "";
        const cause = /account changed|signed out/i.test(reason) ? "session check"
          : /timed out|expired/i.test(reason) ? "timeout or expiry"
          : /disconnected|unavailable/i.test(reason) ? "connection unavailable" : "relay request";
        console.warn("WMS staging edit stopped", { cause, phase: op.phase, completed: results.length });
        throw new Error(reason || "Relay request failed.");
      }
      if (res.status && (res.status < 200 || res.status >= 300)) throw new Error(`HTTP ${res.status}`);
      if (res.body?.trim()) {
        let parsed;
        try { parsed = JSON.parse(res.body); }
        catch { throw new Error("WMS returned an unexpected response. Check the WMS sign-in."); }
        if (parsed === false || parsed?.Success === false || parsed?.success === false) {
          throw new Error(parsed?.Message || parsed?.message || "WMS rejected the route edit.");
        }
      }
      results.push({
        phase: op.phase,
        routeNumber: op.routeNumber,
        fromLane: op.fromLane,
        toLane: op.stagingLocation,
        ok: true,
      });
    } catch (err) {
      results.push({
        phase: op.phase,
        routeNumber: op.routeNumber,
        fromLane: op.fromLane,
        toLane: op.stagingLocation,
        ok: false,
        error: err instanceof Error ? err.message : "Failed to update route.",
      });
      // Later assignments may depend on this clear. Never continue or replay a failed edit.
      break;
    }
  }

  let verificationError = results.some(r => !r.ok) ? "WMS stopped before verification. Refresh the plan." : "";
  let board = built.board;
  let issues = built.issues;
  options.signal?.throwIfAborted();
  options.onProgress?.("Reading the saved lanes back from WMS…");
  try {
    const current = await fetchWmsWarehouseRoutes(options.owner, built.connectionId);
    options.onProgress?.("Checking the Dispatch Board for " + built.dispatchDate + "…");
    board = await dispatchBoard(options.owner, built.connectionId, built.dispatchDate, latest, options.onProgress);
    issues = latest ? boardIssues(built.plan, board, current) : [...board.issues, ...manualBoardIssues(built.plan.assignments, board.lanes)];
    if (JSON.stringify(board.matches) !== JSON.stringify(built.board.matches))
      verificationError = "Truck assignments changed during staging. Review the board again.";
    const mismatches = unverifiedRoutes(built.plan, current);
    if (mismatches.length) verificationError = "WMS still differs from the plan for " + mismatches.join(", ") + ".";
  } catch (error) {
    verificationError = "Could not verify the saved lanes. " + (error instanceof Error ? error.message : "Check the WMS connection.");
  }
  if (!verificationError && built.needsSave && latest) {
    try {
      await prisma.$transaction(async tx => {
        const active = await tx.routeManifestSnapshot.findFirst({
          where: { manifestDate: built.dispatchDate }, orderBy: { revision: "desc" }, select: { id: true },
        });
        if (active?.id !== latest.id) throw new StagingLaneValidationError("Manifest changed.");
        await recordDispatch(tx, built.dispatchDate, active.id, built.plan, built.savedRevision, options.owner.userId);
      }, { isolationLevel: "Serializable" });
    } catch {
      verificationError = "WMS lanes were verified, but TemcoTools could not save the mapping. Refresh staging and compare before continuing.";
    }
  }
  return {
    dispatchDate: built.dispatchDate,
    verificationError, board, issues, verified: !verificationError && !issues.length,
    manifest: built.manifest,
    appliedCount: results.filter((r) => r.ok).length,
    failedCount: results.filter((r) => !r.ok).length,
    totalOperations: built.plan.wmsOperations.length,
    results,
    plan: built.plan,
  };
}
