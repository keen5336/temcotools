"use client";

import { useEffect, useRef, useState } from "react";
import { readWarning, warningKey } from "@/lib/warning-reader";

type Person = { name: string; code: string };
type Saved = { id: string; employeeName: string; employeeCode: string; warningType: string; category: string };
type Draft = Saved & { checked: boolean; verifiedCode: boolean };
type ResponseData = { people?: Person[]; ids?: string[]; pdf?: ArrayBuffer; error?: string; type?: string };
const endpoint = "/api/admin/employee-warnings";
const paycom = "https://www.paycomonline.net";

async function request(method = "GET", data?: object) {
  const response = await fetch(endpoint, {
    method,
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!response.ok)
    throw Error("Could not access Employee Warnings. Check your administrator session and the entered fields.");
  return response.json();
}

function bridge(port: MessagePort) {
  let receive: ((data: ResponseData) => void) | undefined;
  port.onmessage = (e) => receive?.(e.data);
  return {
    ask(message: object) {
      return new Promise<ResponseData>((resolve, reject) => {
        const timer = setTimeout(() => {
          port.close();
          reject(Error("Connection timed out. Reopen Employee Warnings from Paycom."));
        }, 70000);
        receive = (data) => {
          clearTimeout(timer);
          receive = undefined;
          if (data.type === "disconnected" || data.error) reject(Error(data.error || "Paycom disconnected."));
          else resolve(data);
        };
        port.postMessage(message);
      });
    },
    close() {
      receive?.({ type: "disconnected" });
      port.close();
    },
  };
}

export default function EmployeeWarnings() {
  const [rows, setRows] = useState<Saved[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [code, select] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [query, search] = useState("");
  const [busy, setBusy] = useState(true);
  const [message, say] = useState("Opening lookup…");
  const [problem, warn] = useState("");
  const channel = useRef<ReturnType<typeof bridge> | null>(null);
  useEffect(() => {
    let active = true;
    async function open() {
      try {
        const saved = await request();
        if (!active) return;
        setRows(saved.rows);
        if (location.hash !== "#paycom" || !window.opener) {
          say("To import, run Connect Temco in Paycom and choose Employee Warnings.");
          return;
        }
        const { port1, port2 } = new MessageChannel();
        const link = bridge(port1);
        channel.current = link;
        window.opener.postMessage({ type: "temco-warnings-ready" }, paycom, [port2]);
        say("Loading Paycom employees…");
        const list = await link.ask({ type: "roster" });
        if (active) {
          setPeople(list.people || []);
          say("Choose an employee to check their Employee Warning documents.");
        }
      } catch (e) {
        if (active) {
          say("");
          warn((e as Error).message);
        }
      } finally {
        if (active) setBusy(false);
      }
    }
    void open();
    return () => {
      active = false;
      channel.current?.close();
      channel.current = null;
    };
  }, []);

  async function load() {
    const employee = people.find((p) => p.code === code),
      link = channel.current;
    if (!employee || !link) return;
    setBusy(true);
    warn("");
    setDrafts([]);
    say("Checking document list…");
    try {
      const { ids } = await link.ask({ type: "list", code });
      if (!ids) throw Error("Missing Paycom list.");
      const next: Draft[] = [];
      let saved = 0,
        failed = 0;
      for (const [index, doc] of ids.entries()) {
        if (channel.current !== link) return;
        const id = await warningKey(code, doc);
        if (rows.some((r) => r.id === id)) {
          saved++;
          continue;
        }
        say("Reading warning " + (index + 1) + " of " + ids.length + "…");
        const { pdf } = await link.ask({ type: "read", id: doc, code }).catch(() => ({ pdf: undefined }));
        if (!pdf) {
          failed++;
          continue;
        }
        try {
          const fields = await readWarning(pdf, code);
          next.push({
            id,
            employeeName: employee.name,
            employeeCode: code,
            warningType: "",
            category: "",
            verifiedCode: false,
            ...fields,
            checked: false,
          });
        } catch {
          failed++;
        }
      }
      setDrafts(next);
      say(ids.length + " found · " + saved + " already saved · " + next.length + " to review");
      if (failed)
        warn(failed + " could not be verified. Check document access, PDF format and employee codes in Paycom.");
    } catch (e) {
      warn((e as Error).message);
      say("");
    } finally {
      setBusy(false);
    }
  }
  const chosen = drafts.filter((row) => row.checked);
  function edit(id: string, update: Partial<Draft>) {
    setDrafts((all) => all.map((d) => (d.id === id ? { ...d, ...update } : d)));
  }
  async function save() {
    setBusy(true);
    warn("");
    try {
      const payload = chosen.map(({ id, employeeCode, employeeName, warningType, category }) => ({
        id,
        employeeCode,
        employeeName,
        warningType,
        category,
      }));
      const { count } = await request("POST", { rows: payload });
      setRows((await request()).rows);
      setDrafts(drafts.filter((d) => !d.checked));
      say(count + " saved · " + (chosen.length - count) + " already saved");
    } catch (e) {
      warn((e as Error).message + " Refresh to verify before trying again.");
    } finally {
      setBusy(false);
    }
  }
  async function remove(row: Saved) {
    if (!confirm("Remove this warning from the Temco lookup? Paycom will keep the original.")) return;
    setBusy(true);
    warn("");
    try {
      await request("DELETE", { id: row.id });
      setRows(rows.filter((r) => r.id !== row.id));
      say("Removed from lookup.");
    } catch (e) {
      warn((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const matches = rows.filter((r) =>
    [r.employeeCode, r.employeeName, r.warningType, r.category]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <div className="space-y-5">
      <div>
        <div className="text-sm font-semibold text-primary">Administrator</div>
        <h1 className="text-3xl font-bold">Employee Warnings</h1>
      </div>
      {people.length > 0 && (
        <div className="bg-base-100 rounded-box p-4 space-y-3">
          <div className="flex gap-3 flex-wrap">
            <select
              aria-label="Paycom employee"
              className="select flex-1 min-w-52"
              disabled={busy}
              value={code}
              onChange={(e) => {
                if (drafts.length && !confirm("Discard unsaved review?")) return;
                select(e.target.value);
                setDrafts([]);
                warn("");
                say("");
              }}
            >
              <option value="">Select an employee</option>
              {people.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.name} · {p.code}
                </option>
              ))}
            </select>
            <button className="btn btn-primary" disabled={!code || busy || !!drafts.length} onClick={load}>
              Check warnings
            </button>
          </div>
          <p className="text-sm">
            Active and on leave. PDFs are read in your browser. Only checked rows will be saved.
          </p>
        </div>
      )}
      <div role="status">{message}</div>
      {problem && (
        <p role="alert" className="alert alert-warning">
          {problem}
        </p>
      )}
      {!!drafts.length && (
        <fieldset disabled={busy} className="bg-base-100 p-5 rounded-box space-y-4">
          <h2 className="text-lg font-bold">
            Review · {drafts[0].employeeName} ({drafts[0].employeeCode})
          </h2>
          <p className="text-sm">
            Verify each type and category in Paycom. Correct any errors before checking the row.
          </p>
          {drafts.map((d, i) => (
            <div key={d.id} className="border-t border-base-300 pt-3 space-y-2">
              <div className="text-sm">
                Warning {i + 1} · {d.verifiedCode ? "Employee code matched" : "Verify employee manually"}
              </div>
              <div className="flex gap-3 flex-wrap items-end">
                <label className="flex-1 min-w-44">
                  Warning type
                  <input
                    className="input w-full"
                    maxLength={80}
                    value={d.warningType}
                    onChange={(e) => edit(d.id, { warningType: e.target.value, checked: false })}
                  />
                </label>
                <label className="flex-1 min-w-44">
                  Category
                  <input
                    className="input w-full"
                    maxLength={80}
                    value={d.category}
                    onChange={(e) => edit(d.id, { category: e.target.value, checked: false })}
                  />
                </label>
                <label className="flex gap-2 py-2 items-center">
                  <input
                    type="checkbox"
                    className="checkbox checkbox-primary"
                    checked={d.checked}
                    disabled={d.warningType.trim().length < 2 || d.category.trim().length < 2}
                    onChange={(e) => edit(d.id, { checked: e.target.checked })}
                  />
                  Verified
                </label>
              </div>
            </div>
          ))}
          <div className="flex gap-3">
            <button className="btn btn-primary" disabled={!chosen.length || chosen.length > 100} onClick={save}>
              Save selected ({chosen.length})
            </button>
            <button
              className="btn btn-ghost"
              onClick={() => {
                setDrafts([]);
                say("Review cleared.");
              }}
            >
              Discard remaining
            </button>
          </div>
        </fieldset>
      )}
      <section className="rounded-box bg-base-100 p-4">
        <div className="flex gap-4 flex-wrap items-center justify-between mb-4">
          <h2 className="font-bold text-xl">Saved warnings ({matches.length})</h2>
          <input
            type="search"
            className="input"
            autoComplete="off"
            aria-label="Search saved warnings"
            placeholder="Employee, code, type or category"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        <div className="overflow-auto">
          <table className="table">
            <thead>
              <tr>
                <th>Employee</th>
                <th>Warning type</th>
                <th>Category</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {matches.map((r) => (
                <tr key={r.id}>
                  <td>
                    {r.employeeName} · {r.employeeCode}
                  </td>
                  <td>{r.warningType}</td>
                  <td>{r.category}</td>
                  <td>
                    <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => remove(r)}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!matches.length && !busy && (
          <p className="p-3 text-sm">{rows.length ? "No matches." : "No saved warnings."}</p>
        )}
      </section>
    </div>
  );
}
