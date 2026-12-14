import { prisma } from "@/lib/db/warehouse";
import {
  addDaysIso,
  buildWorkedCodeSet,
  createCodeSchema,
  createRowSchema,
  CrewScheduleValidationError,
  DEFAULT_CREW_SCHEDULE_CODES,
  endOfWeekSundayIso,
  getRolling4WeekWindow,
  getWarehouseTodayIso,
  normalizeIsoDate,
  pickReadableTextColor,
  reorderRowsSchema,
  startOfWeekMondayIso,
  updateCodeSchema,
  updateRowSchema,
  upsertEntrySchema,
  type CrewRowKind,
  type CrewScheduleBoardPayload,
  type CrewScheduleCodeItem,
  type CrewScheduleEmployeeHistoryPayload,
  type CrewScheduleEntryItem,
  type CrewScheduleRowItem,
  type CrewScheduleTotalsBreakdown,
} from "@/lib/crew-schedule-core";
import {
  parseCrewScheduleWorkbook,
  type ParsedCrewScheduleWorkbook,
} from "@/lib/crew-schedule-import";

export { CrewScheduleValidationError };

export async function ensureDefaultCrewScheduleCodes(): Promise<CrewScheduleCodeItem[]> {
  const existing = await prisma.crewScheduleCode.findMany({
    orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
  });
  if (existing.length > 0) {
    return existing.map((c) => ({
      code: c.code,
      label: c.label,
      color: c.color,
      textColor: c.textColor,
      countsAsWorked: c.countsAsWorked,
      sortOrder: c.sortOrder,
      isArchived: c.isArchived,
    }));
  }

  await prisma.crewScheduleCode.createMany({
    data: DEFAULT_CREW_SCHEDULE_CODES.map((c) => ({
      code: c.code,
      label: c.label,
      color: c.color,
      textColor: c.textColor,
      countsAsWorked: c.countsAsWorked,
      sortOrder: c.sortOrder,
      isArchived: c.isArchived,
    })),
    skipDuplicates: true,
  });

  const seeded = await prisma.crewScheduleCode.findMany({
    orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
  });
  return seeded.map((c) => ({
    code: c.code,
    label: c.label,
    color: c.color,
    textColor: c.textColor,
    countsAsWorked: c.countsAsWorked,
    sortOrder: c.sortOrder,
    isArchived: c.isArchived,
  }));
}

function buildTotalsMap(
  grouped: readonly { rowId: string; code: string; _count: { _all: number } }[],
  workedCodes: ReadonlySet<string>,
): Record<string, CrewScheduleTotalsBreakdown> {
  const result: Record<string, CrewScheduleTotalsBreakdown> = {};
  for (const item of grouped) {
    const codeKey = item.code.toUpperCase();
    const count = item._count._all;
    const bucket = result[item.rowId] ?? { worked: 0, byCode: {} };
    bucket.byCode[codeKey] = (bucket.byCode[codeKey] ?? 0) + count;
    if (workedCodes.has(codeKey)) {
      bucket.worked += count;
    }
    result[item.rowId] = bucket;
  }
  return result;
}

export async function getCrewScheduleBoard(options?: {
  start?: string | null;
  end?: string | null;
}): Promise<CrewScheduleBoardPayload> {
  const codes = await ensureDefaultCrewScheduleCodes();
  const workedCodes = buildWorkedCodeSet(codes);
  const todayDate = getWarehouseTodayIso();
  const rollingWindow = getRolling4WeekWindow(todayDate);

  // Default loaded window: start of current year (or 4 months back if early in year) through 8 weeks ahead
  const defaultStartCandidate = `${todayDate.slice(0, 4)}-01-01`;
  const fourMonthsAgo = addDaysIso(todayDate, -120);
  const defaultStart = startOfWeekMondayIso(
    defaultStartCandidate < fourMonthsAgo ? defaultStartCandidate : fourMonthsAgo,
  );
  const defaultEnd = endOfWeekSundayIso(addDaysIso(todayDate, 56));

  const start = options?.start ? startOfWeekMondayIso(normalizeIsoDate(options.start)) : defaultStart;
  const end = options?.end ? endOfWeekSundayIso(normalizeIsoDate(options.end)) : defaultEnd;
  if (end < start) {
    throw new CrewScheduleValidationError("End date must be on or after start date.");
  }

  const [rows, entries, completeGrouped, rollingGrouped, bounds] = await Promise.all([
    prisma.crewScheduleRow.findMany({
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    }),
    prisma.crewScheduleEntry.findMany({
      where: {
        workDate: { gte: start, lte: end },
      },
      select: {
        rowId: true,
        workDate: true,
        code: true,
        note: true,
      },
    }),
    prisma.crewScheduleEntry.groupBy({
      by: ["rowId", "code"],
      _count: { _all: true },
    }),
    prisma.crewScheduleEntry.groupBy({
      by: ["rowId", "code"],
      where: {
        workDate: { gte: rollingWindow.start, lte: rollingWindow.end },
      },
      _count: { _all: true },
    }),
    prisma.crewScheduleEntry.aggregate({
      _min: { workDate: true },
      _max: { workDate: true },
    }),
  ]);

  const mappedRows: CrewScheduleRowItem[] = rows.map((r) => ({
    id: r.id,
    kind: (r.kind === "divider" ? "divider" : "employee") as CrewRowKind,
    name: r.name,
    accentColor: r.accentColor,
    sortOrder: r.sortOrder,
    isArchived: r.isArchived,
    archivedAt: r.archivedAt ? r.archivedAt.toISOString() : null,
  }));

  const mappedEntries: CrewScheduleEntryItem[] = entries.map((e) => ({
    rowId: e.rowId,
    workDate: e.workDate,
    code: e.code,
    note: e.note,
  }));

  return {
    codes,
    rows: mappedRows,
    entries: mappedEntries,
    completeTotalsByRow: buildTotalsMap(completeGrouped, workedCodes),
    rolling4WeekTotalsByRow: buildTotalsMap(rollingGrouped, workedCodes),
    rollingWindow,
    loadedRange: { start, end },
    dateBounds: {
      earliest: bounds._min.workDate ?? null,
      latest: bounds._max.workDate ?? null,
    },
    todayDate,
  };
}

export async function getCrewScheduleEmployeeHistory(
  rowId: string,
): Promise<CrewScheduleEmployeeHistoryPayload> {
  const [codes, row, entries] = await Promise.all([
    ensureDefaultCrewScheduleCodes(),
    prisma.crewScheduleRow.findUnique({ where: { id: rowId } }),
    prisma.crewScheduleEntry.findMany({
      where: { rowId },
      orderBy: [{ workDate: "desc" }],
      select: {
        rowId: true,
        workDate: true,
        code: true,
        note: true,
      },
    }),
  ]);

  if (!row || row.kind !== "employee") {
    throw new CrewScheduleValidationError("Employee not found.");
  }

  const workedCodes = buildWorkedCodeSet(codes);
  const todayDate = getWarehouseTodayIso();
  const rollingWindow = getRolling4WeekWindow(todayDate);

  const completeTotal: CrewScheduleTotalsBreakdown = { worked: 0, byCode: {} };
  const rolling4WeekTotal: CrewScheduleTotalsBreakdown = { worked: 0, byCode: {} };

  for (const e of entries) {
    const key = e.code.toUpperCase();
    completeTotal.byCode[key] = (completeTotal.byCode[key] ?? 0) + 1;
    if (workedCodes.has(key)) completeTotal.worked += 1;
    if (e.workDate >= rollingWindow.start && e.workDate <= rollingWindow.end) {
      rolling4WeekTotal.byCode[key] = (rolling4WeekTotal.byCode[key] ?? 0) + 1;
      if (workedCodes.has(key)) rolling4WeekTotal.worked += 1;
    }
  }

  return {
    row: {
      id: row.id,
      kind: "employee",
      name: row.name,
      accentColor: row.accentColor,
      sortOrder: row.sortOrder,
      isArchived: row.isArchived,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    },
    codes,
    entries,
    completeTotal,
    rolling4WeekTotal,
    rollingWindow,
    todayDate,
  };
}

export async function upsertCrewScheduleEntry(
  rawInput: unknown,
  userId?: string | null,
): Promise<{
  entry: CrewScheduleEntryItem | null;
  rowId: string;
  workDate: string;
  completeTotal: CrewScheduleTotalsBreakdown;
  rolling4WeekTotal: CrewScheduleTotalsBreakdown;
}> {
  const parsed = upsertEntrySchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CrewScheduleValidationError(parsed.error.issues[0]?.message ?? "Invalid entry payload.");
  }

  const { rowId, workDate: rawDate, code: rawCode, note: rawNote } = parsed.data;
  const workDate = normalizeIsoDate(rawDate);

  const row = await prisma.crewScheduleRow.findUnique({ where: { id: rowId } });
  if (!row || row.kind !== "employee") {
    throw new CrewScheduleValidationError("Employee row not found.");
  }

  const normalizedCode = rawCode ? rawCode.trim().toUpperCase() : null;
  const normalizedNote = rawNote !== undefined ? (rawNote?.trim() || null) : undefined;

  let savedEntry: CrewScheduleEntryItem | null = null;

  if (!normalizedCode) {
    await prisma.crewScheduleEntry.deleteMany({
      where: { rowId, workDate },
    });
  } else {
    const codeRow = await prisma.crewScheduleCode.findUnique({ where: { code: normalizedCode } });
    if (!codeRow) {
      throw new CrewScheduleValidationError(`Unknown schedule code "${normalizedCode}".`);
    }
    const upserted = await prisma.crewScheduleEntry.upsert({
      where: { rowId_workDate: { rowId, workDate } },
      create: {
        rowId,
        workDate,
        code: normalizedCode,
        note: normalizedNote ?? null,
        updatedByUserId: userId ?? null,
      },
      update: {
        code: normalizedCode,
        ...(normalizedNote !== undefined ? { note: normalizedNote } : {}),
        updatedByUserId: userId ?? null,
      },
      select: { rowId: true, workDate: true, code: true, note: true },
    });
    savedEntry = upserted;
  }

  const codes = await ensureDefaultCrewScheduleCodes();
  const workedCodes = buildWorkedCodeSet(codes);
  const rollingWindow = getRolling4WeekWindow(getWarehouseTodayIso());

  const [completeGrouped, rollingGrouped] = await Promise.all([
    prisma.crewScheduleEntry.groupBy({
      by: ["rowId", "code"],
      where: { rowId },
      _count: { _all: true },
    }),
    prisma.crewScheduleEntry.groupBy({
      by: ["rowId", "code"],
      where: {
        rowId,
        workDate: { gte: rollingWindow.start, lte: rollingWindow.end },
      },
      _count: { _all: true },
    }),
  ]);

  const completeMap = buildTotalsMap(completeGrouped, workedCodes);
  const rollingMap = buildTotalsMap(rollingGrouped, workedCodes);

  return {
    entry: savedEntry,
    rowId,
    workDate,
    completeTotal: completeMap[rowId] ?? { worked: 0, byCode: {} },
    rolling4WeekTotal: rollingMap[rowId] ?? { worked: 0, byCode: {} },
  };
}

export async function createCrewScheduleRow(rawInput: unknown): Promise<CrewScheduleRowItem> {
  const parsed = createRowSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CrewScheduleValidationError(parsed.error.issues[0]?.message ?? "Invalid row payload.");
  }

  const { kind, name, accentColor, insertAfterRowId } = parsed.data;

  const activeRows = await prisma.crewScheduleRow.findMany({
    where: { isArchived: false },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });

  let createdId = "";

  if (insertAfterRowId) {
    const idx = activeRows.findIndex((r) => r.id === insertAfterRowId);
    const created = await prisma.crewScheduleRow.create({
      data: {
        kind,
        name,
        accentColor: accentColor ?? null,
        sortOrder: (activeRows.length + 1) * 10,
      },
    });
    createdId = created.id;

    if (idx !== -1) {
      const reorderedIds = activeRows.map((r) => r.id);
      reorderedIds.splice(idx + 1, 0, created.id);
      await prisma.$transaction(
        reorderedIds.map((id, i) =>
          prisma.crewScheduleRow.update({
            where: { id },
            data: { sortOrder: (i + 1) * 10 },
          }),
        ),
      );
    }
  } else {
    const maxOrder = activeRows.reduce((max, r) => Math.max(max, r.sortOrder), 0);
    const created = await prisma.crewScheduleRow.create({
      data: {
        kind,
        name,
        accentColor: accentColor ?? null,
        sortOrder: maxOrder + 10,
      },
    });
    createdId = created.id;
  }

  const row = await prisma.crewScheduleRow.findUniqueOrThrow({ where: { id: createdId } });
  return {
    id: row.id,
    kind: row.kind === "divider" ? "divider" : "employee",
    name: row.name,
    accentColor: row.accentColor,
    sortOrder: row.sortOrder,
    isArchived: row.isArchived,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
  };
}

export async function updateCrewScheduleRow(id: string, rawInput: unknown): Promise<CrewScheduleRowItem> {
  const parsed = updateRowSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CrewScheduleValidationError(parsed.error.issues[0]?.message ?? "Invalid row update.");
  }

  const existing = await prisma.crewScheduleRow.findUnique({ where: { id } });
  if (!existing) {
    throw new CrewScheduleValidationError("Row not found.");
  }

  const data: {
    name?: string;
    accentColor?: string | null;
    isArchived?: boolean;
    archivedAt?: Date | null;
    sortOrder?: number;
  } = {};

  if (parsed.data.name !== undefined) data.name = parsed.data.name;
  if (parsed.data.accentColor !== undefined) data.accentColor = parsed.data.accentColor;
  if (parsed.data.isArchived !== undefined) {
    data.isArchived = parsed.data.isArchived;
    data.archivedAt = parsed.data.isArchived ? new Date() : null;
    if (!parsed.data.isArchived && existing.isArchived) {
      const activeMax = await prisma.crewScheduleRow.aggregate({
        where: { isArchived: false },
        _max: { sortOrder: true },
      });
      data.sortOrder = (activeMax._max.sortOrder ?? 0) + 10;
    }
  }

  const updated = await prisma.crewScheduleRow.update({
    where: { id },
    data,
  });

  return {
    id: updated.id,
    kind: updated.kind === "divider" ? "divider" : "employee",
    name: updated.name,
    accentColor: updated.accentColor,
    sortOrder: updated.sortOrder,
    isArchived: updated.isArchived,
    archivedAt: updated.archivedAt ? updated.archivedAt.toISOString() : null,
  };
}

export async function deleteCrewScheduleRow(id: string): Promise<{ deleted: true; id: string }> {
  const existing = await prisma.crewScheduleRow.findUnique({
    where: { id },
    include: { _count: { select: { entries: true } } },
  });
  if (!existing) {
    throw new CrewScheduleValidationError("Row not found.");
  }
  if (existing.kind === "employee" && !existing.isArchived && existing._count.entries > 0) {
    throw new CrewScheduleValidationError(
      "Archive employees with schedule history first before permanently deleting them.",
    );
  }
  await prisma.crewScheduleRow.delete({ where: { id } });
  return { deleted: true, id };
}

export async function reorderCrewScheduleRows(rawInput: unknown): Promise<{ updatedCount: number }> {
  const parsed = reorderRowsSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CrewScheduleValidationError(parsed.error.issues[0]?.message ?? "Invalid reorder payload.");
  }
  const uniqueIds = Array.from(new Set(parsed.data.orderedIds));
  await prisma.$transaction(
    uniqueIds.map((id, idx) =>
      prisma.crewScheduleRow.update({
        where: { id },
        data: { sortOrder: (idx + 1) * 10 },
      }),
    ),
  );
  return { updatedCount: uniqueIds.length };
}

export async function createCrewScheduleCode(rawInput: unknown): Promise<CrewScheduleCodeItem> {
  const parsed = createCodeSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CrewScheduleValidationError(parsed.error.issues[0]?.message ?? "Invalid code payload.");
  }

  await ensureDefaultCrewScheduleCodes();

  const existing = await prisma.crewScheduleCode.findUnique({ where: { code: parsed.data.code } });
  if (existing) {
    throw new CrewScheduleValidationError(
      `Code "${parsed.data.code}" already exists${existing.isArchived ? " (archived — restore it instead)" : ""}.`,
    );
  }

  const maxSort = await prisma.crewScheduleCode.aggregate({ _max: { sortOrder: true } });
  const created = await prisma.crewScheduleCode.create({
    data: {
      code: parsed.data.code,
      label: parsed.data.label,
      color: parsed.data.color,
      textColor: parsed.data.textColor ?? pickReadableTextColor(parsed.data.color),
      countsAsWorked: parsed.data.countsAsWorked,
      sortOrder: parsed.data.sortOrder ?? (maxSort._max.sortOrder ?? 0) + 10,
      isArchived: false,
    },
  });

  return {
    code: created.code,
    label: created.label,
    color: created.color,
    textColor: created.textColor,
    countsAsWorked: created.countsAsWorked,
    sortOrder: created.sortOrder,
    isArchived: created.isArchived,
  };
}

export async function updateCrewScheduleCode(
  rawCode: string,
  rawInput: unknown,
): Promise<CrewScheduleCodeItem> {
  const code = rawCode.trim().toUpperCase();
  const parsed = updateCodeSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CrewScheduleValidationError(parsed.error.issues[0]?.message ?? "Invalid code update.");
  }

  const existing = await prisma.crewScheduleCode.findUnique({ where: { code } });
  if (!existing) {
    throw new CrewScheduleValidationError(`Schedule code "${code}" not found.`);
  }

  const nextColor = parsed.data.color ?? existing.color;
  const updated = await prisma.crewScheduleCode.update({
    where: { code },
    data: {
      ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
      ...(parsed.data.color !== undefined ? { color: parsed.data.color } : {}),
      ...(parsed.data.textColor !== undefined
        ? { textColor: parsed.data.textColor }
        : parsed.data.color !== undefined
          ? { textColor: pickReadableTextColor(nextColor) }
          : {}),
      ...(parsed.data.countsAsWorked !== undefined ? { countsAsWorked: parsed.data.countsAsWorked } : {}),
      ...(parsed.data.sortOrder !== undefined ? { sortOrder: parsed.data.sortOrder } : {}),
      ...(parsed.data.isArchived !== undefined ? { isArchived: parsed.data.isArchived } : {}),
    },
  });

  return {
    code: updated.code,
    label: updated.label,
    color: updated.color,
    textColor: updated.textColor,
    countsAsWorked: updated.countsAsWorked,
    sortOrder: updated.sortOrder,
    isArchived: updated.isArchived,
  };
}

export type CrewScheduleImportPreview = {
  year: number;
  monthsFound: string[];
  latestPopulatedMonth: string | null;
  activeEmployeeCount: number;
  archivedEmployeeCount: number;
  dividerCount: number;
  entryCount: number;
  codeCounts: Record<string, number>;
  skippedNumericCount: number;
  unknownCodes: string[];
};

export function summarizeParsedWorkbook(parsed: ParsedCrewScheduleWorkbook): CrewScheduleImportPreview {
  let activeEmployeeCount = 0;
  let archivedEmployeeCount = 0;
  let dividerCount = 0;
  for (const r of parsed.rows) {
    if (r.kind === "divider") dividerCount += 1;
    else if (r.isArchived) archivedEmployeeCount += 1;
    else activeEmployeeCount += 1;
  }
  return {
    year: parsed.year,
    monthsFound: parsed.monthsFound,
    latestPopulatedMonth: parsed.latestPopulatedMonth,
    activeEmployeeCount,
    archivedEmployeeCount,
    dividerCount,
    entryCount: parsed.entries.length,
    codeCounts: parsed.codeCounts,
    skippedNumericCount: parsed.skippedNumericCount,
    unknownCodes: parsed.unknownCodes,
  };
}

export async function importCrewScheduleFromWorkbook(
  buffer: ArrayBuffer | Uint8Array | Buffer,
  options?: {
    dryRun?: boolean;
    archiveInactiveFromLatestMonth?: boolean;
    userId?: string | null;
  },
): Promise<{
  dryRun: boolean;
  preview: CrewScheduleImportPreview;
  importedRows: number;
  importedEntries: number;
}> {
  const parsed = await parseCrewScheduleWorkbook(buffer, {
    archiveInactiveFromLatestMonth: options?.archiveInactiveFromLatestMonth ?? true,
  });
  const preview = summarizeParsedWorkbook(parsed);

  if (options?.dryRun) {
    return {
      dryRun: true,
      preview,
      importedRows: 0,
      importedEntries: 0,
    };
  }

  await ensureDefaultCrewScheduleCodes();

  // Auto-create any unknown codes discovered in the workbook so nothing is orphaned
  if (parsed.unknownCodes.length > 0) {
    const existingCodes = await prisma.crewScheduleCode.findMany({ select: { code: true, sortOrder: true } });
    const existingSet = new Set(existingCodes.map((c) => c.code));
    let nextOrder = existingCodes.reduce((m, c) => Math.max(m, c.sortOrder), 110) + 10;
    const toCreate = parsed.unknownCodes
      .filter((code) => !existingSet.has(code))
      .map((code) => {
        const item = {
          code,
          label: code,
          color: "#64748B",
          textColor: "#FFFFFF",
          countsAsWorked: false,
          sortOrder: nextOrder,
          isArchived: false,
        };
        nextOrder += 10;
        return item;
      });
    if (toCreate.length > 0) {
      await prisma.crewScheduleCode.createMany({ data: toCreate, skipDuplicates: true });
    }
  }

  const existingRows = await prisma.crewScheduleRow.findMany();
  const existingEmpByKey = new Map<string, string>();
  const existingDivByKey = new Map<string, string>();
  for (const row of existingRows) {
    const key = row.name.trim().replace(/\s+/g, " ").toLowerCase();
    if (row.kind === "divider") existingDivByKey.set(key, row.id);
    else existingEmpByKey.set(key, row.id);
  }

  const empKeyToRowId = new Map<string, string>();
  let importedRows = 0;

  for (const row of parsed.rows) {
    const lookupKey = row.name.trim().replace(/\s+/g, " ").toLowerCase();
    if (row.kind === "divider") {
      const existingId = existingDivByKey.get(lookupKey);
      if (existingId) {
        await prisma.crewScheduleRow.update({
          where: { id: existingId },
          data: {
            sortOrder: row.sortOrder,
            accentColor: row.accentColor,
            isArchived: false,
          },
        });
      } else {
        const created = await prisma.crewScheduleRow.create({
          data: {
            kind: "divider",
            name: row.name,
            accentColor: row.accentColor,
            sortOrder: row.sortOrder,
            isArchived: false,
          },
        });
        existingDivByKey.set(lookupKey, created.id);
        importedRows += 1;
      }
      continue;
    }

    const existingId = existingEmpByKey.get(row.tempKey) ?? existingEmpByKey.get(lookupKey);
    if (existingId) {
      await prisma.crewScheduleRow.update({
        where: { id: existingId },
        data: {
          sortOrder: row.sortOrder,
          accentColor: row.accentColor,
          isArchived: row.isArchived,
          archivedAt: row.isArchived ? new Date() : null,
        },
      });
      empKeyToRowId.set(row.tempKey, existingId);
    } else {
      const created = await prisma.crewScheduleRow.create({
        data: {
          kind: "employee",
          name: row.name,
          accentColor: row.accentColor,
          sortOrder: row.sortOrder,
          isArchived: row.isArchived,
          archivedAt: row.isArchived ? new Date() : null,
        },
      });
      existingEmpByKey.set(row.tempKey, created.id);
      empKeyToRowId.set(row.tempKey, created.id);
      importedRows += 1;
    }
  }

  // Upsert entries in clean chunks
  const validEntries = parsed.entries
    .map((entry) => {
      const rowId = empKeyToRowId.get(entry.employeeKey);
      if (!rowId) return null;
      return {
        rowId,
        workDate: entry.workDate,
        code: entry.code,
        updatedByUserId: options?.userId ?? null,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  // Batch delete existing entries for the imported (rowId, workDate) range? Better: use createMany + update only changed ones, or chunked upserts.
  // Chunked delete+createMany inside a transaction for the exact imported dates per row is super fast and idempotent!
  const importedDatesByRow = new Map<string, string[]>();
  for (const e of validEntries) {
    const arr = importedDatesByRow.get(e.rowId) ?? [];
    arr.push(e.workDate);
    importedDatesByRow.set(e.rowId, arr);
  }

  await prisma.$transaction(async (tx) => {
    for (const [rowId, dates] of importedDatesByRow.entries()) {
      await tx.crewScheduleEntry.deleteMany({
        where: {
          rowId,
          workDate: { in: dates },
        },
      });
    }
    const CHUNK = 500;
    for (let i = 0; i < validEntries.length; i += CHUNK) {
      await tx.crewScheduleEntry.createMany({
        data: validEntries.slice(i, i + CHUNK),
        skipDuplicates: true,
      });
    }
  });

  return {
    dryRun: false,
    preview,
    importedRows,
    importedEntries: validEntries.length,
  };
}
