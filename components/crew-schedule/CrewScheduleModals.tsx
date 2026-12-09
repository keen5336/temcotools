"use client";

import { useState } from "react";
import {
  CODE_COLOR_PRESETS,
  pickReadableTextColor,
  ROW_ACCENT_PRESETS,
  type CrewRowKind,
  type CrewScheduleCodeItem,
  type CrewScheduleRowItem,
  type CrewScheduleTotalsBreakdown,
} from "@/lib/crew-schedule-core";
import type { CrewScheduleImportPreview } from "@/lib/crew-schedule";

/* ==================== ROW ADD / EDIT MODAL ==================== */

export function RowEditorModal({
  mode,
  initialKind = "employee",
  row,
  onClose,
  onSave,
}: {
  mode: "create" | "edit";
  initialKind?: CrewRowKind;
  row?: CrewScheduleRowItem | null;
  onClose: () => void;
  onSave: (payload: { kind: CrewRowKind; name: string; accentColor: string | null }) => Promise<void>;
}) {
  const kind: CrewRowKind = mode === "edit" && row ? row.kind : initialKind;
  const [name, setName] = useState(row?.name ?? "");
  const [accentColor, setAccentColor] = useState<string | null>(row?.accentColor ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError("Please enter a name.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave({ kind, name: name.trim(), accentColor });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal modal-open" role="dialog" aria-modal="true">
      <div className="modal-box max-w-md rounded-2xl">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-bold text-lg">
            {mode === "create"
              ? kind === "divider"
                ? "Add Section Divider"
                : "Add Employee"
              : kind === "divider"
                ? "Edit Section Divider"
                : "Edit Employee"}
          </h3>
          <button type="button" onClick={onClose} className="btn btn-sm btn-circle btn-ghost">
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="label text-xs font-semibold uppercase tracking-wider text-base-content/70">
              {kind === "divider" ? "Divider Label" : "Employee Name"}
            </label>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={kind === "divider" ? "e.g. IC Contractors, W2 Crew..." : "e.g. Wilson Rivera"}
              maxLength={80}
              className="input input-bordered w-full"
            />
          </div>

          <div>
            <label className="label text-xs font-semibold uppercase tracking-wider text-base-content/70">
              Row Accent Color (Optional)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              {ROW_ACCENT_PRESETS.map((preset) => {
                const selected = accentColor === preset.color;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    title={preset.label}
                    onClick={() => setAccentColor(preset.color)}
                    style={preset.color ? { backgroundColor: preset.color } : undefined}
                    className={`w-7 h-7 rounded-full border transition-transform hover:scale-110 cursor-pointer flex items-center justify-center text-xs ${
                      preset.color ? "border-black/15" : "border-base-300 bg-base-200 text-base-content/60"
                    } ${selected ? "ring-2 ring-offset-2 ring-primary ring-offset-base-100 scale-110" : ""}`}
                  >
                    {!preset.color ? "∅" : selected ? <span className="text-white drop-shadow">✓</span> : null}
                  </button>
                );
              })}
              <label
                className="w-7 h-7 rounded-full border border-dashed border-base-content/40 flex items-center justify-center text-[11px] cursor-pointer hover:bg-base-200"
                title="Custom hex color"
              >
                🎨
                <input
                  type="color"
                  value={accentColor ?? "#00B0F0"}
                  onChange={(e) => setAccentColor(e.target.value.toUpperCase())}
                  className="sr-only"
                />
              </label>
            </div>
          </div>

          {error && <div className="alert alert-error text-sm py-2">{error}</div>}

          <div className="modal-action mt-5">
            <button type="button" onClick={onClose} className="btn btn-ghost">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="btn btn-primary">
              {saving ? "Saving..." : mode === "create" ? "Add" : "Save Changes"}
            </button>
          </div>
        </form>
      </div>
      <div className="modal-backdrop bg-black/40" onClick={onClose} />
    </div>
  );
}

/* ==================== CODE CONFIGURATION MODAL ==================== */

export function CodeManagerModal({
  codes,
  onClose,
  onCreateCode,
  onUpdateCode,
}: {
  codes: readonly CrewScheduleCodeItem[];
  onClose: () => void;
  onCreateCode: (payload: {
    code: string;
    label: string;
    color: string;
    textColor: string;
    countsAsWorked: boolean;
  }) => Promise<void>;
  onUpdateCode: (
    codeKey: string,
    payload: {
      label?: string;
      color?: string;
      textColor?: string;
      countsAsWorked?: boolean;
      isArchived?: boolean;
    },
  ) => Promise<void>;
}) {
  const [tab, setTab] = useState<"active" | "archived">("active");
  const [newCode, setNewCode] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newColor, setNewColor] = useState("#10B981");
  const [newCountsAsWorked, setNewCountsAsWorked] = useState(true);
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const [editColor, setEditColor] = useState("#55B37C");
  const [editWorked, setEditWorked] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeCodes = codes.filter((c) => !c.isArchived);
  const archivedCodes = codes.filter((c) => c.isArchived);
  const visibleCodes = tab === "active" ? activeCodes : archivedCodes;

  function startEdit(c: CrewScheduleCodeItem) {
    setEditingCode(c.code);
    setEditLabel(c.label);
    setEditColor(c.color);
    setEditWorked(c.countsAsWorked);
    setError(null);
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onCreateCode({
        code: newCode.trim().toUpperCase(),
        label: newLabel.trim(),
        color: newColor,
        textColor: pickReadableTextColor(newColor),
        countsAsWorked: newCountsAsWorked,
      });
      setNewCode("");
      setNewLabel("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create code.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveEdit(codeKey: string) {
    setBusy(true);
    setError(null);
    try {
      await onUpdateCode(codeKey, {
        label: editLabel.trim(),
        color: editColor,
        textColor: pickReadableTextColor(editColor),
        countsAsWorked: editWorked,
      });
      setEditingCode(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update code.");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleArchive(c: CrewScheduleCodeItem) {
    setBusy(true);
    setError(null);
    try {
      await onUpdateCode(c.code, { isArchived: !c.isArchived });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update code.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal modal-open" role="dialog" aria-modal="true">
      <div className="modal-box max-w-2xl rounded-2xl">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="font-bold text-lg">Schedule Codes Configuration</h3>
            <p className="text-xs text-base-content/65">
              Customize codes, colors, and which codes count toward weekly &amp; monthly worked totals. Archiving hides a code from the picker while preserving history.
            </p>
          </div>
          <button type="button" onClick={onClose} className="btn btn-sm btn-circle btn-ghost">
            ✕
          </button>
        </div>

        {/* Add new code form */}
        <form onSubmit={handleCreate} className="rounded-xl bg-base-200/70 border border-base-300 p-3 mb-4 space-y-2.5">
          <div className="text-xs font-bold uppercase tracking-wider text-base-content/70">Add New Code</div>
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
            <input
              type="text"
              value={newCode}
              onChange={(e) => setNewCode(e.target.value.toUpperCase())}
              placeholder="Code (e.g. PTO)"
              maxLength={8}
              className="input input-sm input-bordered sm:col-span-3 font-mono font-bold uppercase"
              required
            />
            <input
              type="text"
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              placeholder="Label (e.g. Paid Time Off)"
              maxLength={40}
              className="input input-sm input-bordered sm:col-span-4"
              required
            />
            <label className="sm:col-span-3 flex items-center gap-2 text-xs cursor-pointer select-none">
              <input
                type="checkbox"
                checked={newCountsAsWorked}
                onChange={(e) => setNewCountsAsWorked(e.target.checked)}
                className="checkbox checkbox-xs checkbox-success"
              />
              <span>Counts as Worked</span>
            </label>
            <button type="submit" disabled={busy} className="btn btn-sm btn-primary sm:col-span-2">
              Add
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {CODE_COLOR_PRESETS.map((hex) => (
              <button
                key={hex}
                type="button"
                onClick={() => setNewColor(hex)}
                style={{ backgroundColor: hex }}
                className={`w-5 h-5 rounded-full border border-black/15 cursor-pointer transition-transform hover:scale-110 ${
                  newColor === hex ? "ring-2 ring-offset-1 ring-base-content scale-110" : ""
                }`}
              />
            ))}
            <input
              type="color"
              value={newColor}
              onChange={(e) => setNewColor(e.target.value.toUpperCase())}
              className="w-6 h-5 cursor-pointer rounded border-0 bg-transparent"
              title="Custom color"
            />
            <span
              style={{ backgroundColor: newColor, color: pickReadableTextColor(newColor) }}
              className="ml-auto px-2.5 py-0.5 rounded-lg text-xs font-extrabold shadow-sm"
            >
              {newCode || "CODE"}
            </span>
          </div>
        </form>

        {error && <div className="alert alert-error text-sm py-2 mb-3">{error}</div>}

        <div role="tablist" className="tabs tabs-box tabs-sm mb-3">
          <button
            type="button"
            role="tab"
            onClick={() => setTab("active")}
            className={`tab ${tab === "active" ? "tab-active font-semibold" : ""}`}
          >
            Active ({activeCodes.length})
          </button>
          <button
            type="button"
            role="tab"
            onClick={() => setTab("archived")}
            className={`tab ${tab === "archived" ? "tab-active font-semibold" : ""}`}
          >
            Archived ({archivedCodes.length})
          </button>
        </div>

        <div className="max-h-72 overflow-y-auto divide-y divide-base-200 border border-base-300 rounded-xl">
          {visibleCodes.length === 0 ? (
            <div className="p-6 text-center text-sm text-base-content/50">
              No {tab} codes.
            </div>
          ) : (
            visibleCodes.map((c) => {
              const isEditing = editingCode === c.code;
              return (
                <div key={c.code} className="px-3 py-2 flex flex-wrap items-center gap-2.5">
                  <span
                    style={{
                      backgroundColor: isEditing ? editColor : c.color,
                      color: isEditing ? pickReadableTextColor(editColor) : c.textColor,
                    }}
                    className="w-12 text-center py-1 rounded-lg font-extrabold text-xs shadow-sm shrink-0"
                  >
                    {c.code}
                  </span>

                  {isEditing ? (
                    <>
                      <input
                        type="text"
                        value={editLabel}
                        onChange={(e) => setEditLabel(e.target.value)}
                        className="input input-xs input-bordered flex-1 min-w-[120px]"
                      />
                      <input
                        type="color"
                        value={editColor}
                        onChange={(e) => setEditColor(e.target.value.toUpperCase())}
                        className="w-7 h-6 rounded cursor-pointer"
                      />
                      <label className="flex items-center gap-1.5 text-xs cursor-pointer">
                        <input
                          type="checkbox"
                          checked={editWorked}
                          onChange={(e) => setEditWorked(e.target.checked)}
                          className="checkbox checkbox-xs checkbox-success"
                        />
                        <span>Worked</span>
                      </label>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleSaveEdit(c.code)}
                        className="btn btn-xs btn-primary"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingCode(null)}
                        className="btn btn-xs btn-ghost"
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <>
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium truncate">{c.label}</div>
                      </div>
                      <span
                        className={`badge badge-xs font-medium ${
                          c.countsAsWorked ? "badge-success badge-outline" : "badge-ghost"
                        }`}
                      >
                        {c.countsAsWorked ? "Worked" : "Non-Worked"}
                      </span>
                      <button
                        type="button"
                        onClick={() => startEdit(c)}
                        className="btn btn-xs btn-ghost"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleToggleArchive(c)}
                        className={`btn btn-xs btn-ghost ${c.isArchived ? "text-success" : "text-warning"}`}
                      >
                        {c.isArchived ? "Restore" : "Archive"}
                      </button>
                    </>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="modal-action mt-4">
          <button type="button" onClick={onClose} className="btn">
            Done
          </button>
        </div>
      </div>
      <div className="modal-backdrop bg-black/40" onClick={onClose} />
    </div>
  );
}

/* ==================== ARCHIVED EMPLOYEES MODAL ==================== */

export function ArchivedRowsModal({
  archivedRows,
  completeTotalsByRow,
  onClose,
  onViewHistory,
  onRestore,
  onDelete,
}: {
  archivedRows: readonly CrewScheduleRowItem[];
  completeTotalsByRow: Record<string, CrewScheduleTotalsBreakdown>;
  onClose: () => void;
  onViewHistory: (id: string) => void;
  onRestore: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [search, setSearch] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const filtered = archivedRows.filter((r) =>
    r.name.toLowerCase().includes(search.trim().toLowerCase()),
  );

  return (
    <div className="modal modal-open" role="dialog" aria-modal="true">
      <div className="modal-box max-w-lg rounded-2xl">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="font-bold text-lg">Archived Employees ({archivedRows.length})</h3>
            <p className="text-xs text-base-content/65">
              Archived employees keep all their past schedule history. Restore anyone at any time.
            </p>
          </div>
          <button type="button" onClick={onClose} className="btn btn-sm btn-circle btn-ghost">
            ✕
          </button>
        </div>

        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search archived employees..."
          className="input input-sm input-bordered w-full mb-3"
        />

        <div className="max-h-80 overflow-y-auto divide-y divide-base-200 border border-base-300 rounded-xl">
          {filtered.length === 0 ? (
            <div className="p-6 text-center text-sm text-base-content/50">
              No archived employees found.
            </div>
          ) : (
            filtered.map((row) => {
              const totalWorked = completeTotalsByRow[row.id]?.worked ?? 0;
              return (
                <div key={row.id} className="px-3 py-2.5 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onViewHistory(row.id);
                    }}
                    className="min-w-0 text-left group cursor-pointer flex-1"
                  >
                    <div className="font-medium text-sm truncate group-hover:text-primary transition-colors">
                      {row.name} <span className="text-xs text-base-content/40 group-hover:text-primary">›</span>
                    </div>
                    <div className="text-xs text-base-content/55">
                      {totalWorked} worked {totalWorked === 1 ? "day" : "days"} recorded · Tap for history
                    </div>
                  </button>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={busyId === row.id}
                      onClick={async () => {
                        setBusyId(row.id);
                        try {
                          await onRestore(row.id);
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="btn btn-xs btn-primary btn-outline"
                    >
                      Restore
                    </button>
                    {confirmDeleteId === row.id ? (
                      <button
                        type="button"
                        disabled={busyId === row.id}
                        onClick={async () => {
                          setBusyId(row.id);
                          try {
                            await onDelete(row.id);
                            setConfirmDeleteId(null);
                          } finally {
                            setBusyId(null);
                          }
                        }}
                        className="btn btn-xs btn-error"
                      >
                        Confirm Delete
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(row.id)}
                        className="btn btn-xs btn-ghost text-error/80"
                        title="Permanently delete employee and history"
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="modal-action mt-4">
          <button type="button" onClick={onClose} className="btn">
            Close
          </button>
        </div>
      </div>
      <div className="modal-backdrop bg-black/40" onClick={onClose} />
    </div>
  );
}

/* ==================== EXCEL IMPORT MODAL ==================== */

export function ImportExcelModal({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: () => Promise<void>;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [archiveInactive, setArchiveInactive] = useState(true);
  const [preview, setPreview] = useState<CrewScheduleImportPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function runPreview(selectedFile: File, archiveFlag: boolean) {
    setLoadingPreview(true);
    setError(null);
    setPreview(null);
    try {
      const fd = new FormData();
      fd.append("file", selectedFile);
      fd.append("dryRun", "true");
      fd.append("archiveInactive", String(archiveFlag));
      const res = await fetch("/api/crew-schedule/import?dryRun=true", {
        method: "POST",
        body: fd,
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Failed to analyze workbook.");
      }
      setPreview(json.preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to inspect workbook.");
    } finally {
      setLoadingPreview(false);
    }
  }

  async function handleCommit() {
    if (!file) return;
    setImporting(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("archiveInactive", String(archiveInactive));
      const res = await fetch("/api/crew-schedule/import", {
        method: "POST",
        body: fd,
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Import failed.");
      }
      await onImported();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed.");
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="modal modal-open" role="dialog" aria-modal="true">
      <div className="modal-box max-w-xl rounded-2xl">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="font-bold text-lg">Import Weekly Excel Schedule</h3>
            <p className="text-xs text-base-content/65">
              Upload <span className="font-mono">Weekly2026.xlsx</span> to import monthly sheets, employee ordering, row accent colors, and W2/IC dividers. Manual Sunday numbers are automatically skipped and recalculated live.
            </p>
          </div>
          <button type="button" onClick={onClose} className="btn btn-sm btn-circle btn-ghost">
            ✕
          </button>
        </div>

        <div className="space-y-3">
          <input
            type="file"
            accept=".xlsx"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setFile(f);
              if (f) void runPreview(f, archiveInactive);
              else setPreview(null);
            }}
            className="file-input file-input-bordered file-input-sm w-full"
          />

          <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
            <input
              type="checkbox"
              checked={archiveInactive}
              onChange={(e) => {
                const next = e.target.checked;
                setArchiveInactive(next);
                if (file) void runPreview(file, next);
              }}
              className="checkbox checkbox-xs checkbox-primary"
            />
            <span>Auto-archive employees from earlier months who are not on the latest month&apos;s roster</span>
          </label>

          {loadingPreview && (
            <div className="flex items-center gap-2 text-sm text-base-content/70 py-3">
              <span className="loading loading-spinner loading-sm" />
              <span>Analyzing workbook sheets...</span>
            </div>
          )}

          {error && <div className="alert alert-error text-sm py-2">{error}</div>}

          {preview && (
            <div className="rounded-xl bg-base-200/70 border border-base-300 p-3.5 space-y-2.5 text-sm">
              <div className="flex items-center justify-between">
                <span className="font-semibold">
                  Year {preview.year} · {preview.monthsFound.length} sheets scanned
                </span>
                {preview.latestPopulatedMonth && (
                  <span className="badge badge-sm badge-primary badge-outline">
                    Roster from {preview.latestPopulatedMonth}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                <div className="bg-base-100 rounded-lg p-2 border border-base-300/60">
                  <div className="text-lg font-bold">{preview.activeEmployeeCount}</div>
                  <div className="text-[11px] text-base-content/60">Active Crew</div>
                </div>
                <div className="bg-base-100 rounded-lg p-2 border border-base-300/60">
                  <div className="text-lg font-bold">{preview.archivedEmployeeCount}</div>
                  <div className="text-[11px] text-base-content/60">Archived</div>
                </div>
                <div className="bg-base-100 rounded-lg p-2 border border-base-300/60">
                  <div className="text-lg font-bold">{preview.entryCount.toLocaleString()}</div>
                  <div className="text-[11px] text-base-content/60">Day Entries</div>
                </div>
                <div className="bg-base-100 rounded-lg p-2 border border-base-300/60">
                  <div className="text-lg font-bold">{preview.skippedNumericCount.toLocaleString()}</div>
                  <div className="text-[11px] text-base-content/60">Sun #s Skipped</div>
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5 pt-1">
                {Object.entries(preview.codeCounts)
                  .sort((a, b) => b[1] - a[1])
                  .map(([code, count]) => (
                    <span key={code} className="badge badge-sm badge-ghost font-mono">
                      {code}: {count}
                    </span>
                  ))}
              </div>
            </div>
          )}
        </div>

        <div className="modal-action mt-5">
          <button type="button" onClick={onClose} className="btn btn-ghost">
            Cancel
          </button>
          <button
            type="button"
            disabled={!preview || importing}
            onClick={handleCommit}
            className="btn btn-primary"
          >
            {importing ? "Importing..." : `Import ${preview ? preview.entryCount.toLocaleString() : ""} Entries`}
          </button>
        </div>
      </div>
      <div className="modal-backdrop bg-black/40" onClick={onClose} />
    </div>
  );
}
