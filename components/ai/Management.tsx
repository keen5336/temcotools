"use client";

import { useState } from "react";
import { configure, testConnection } from "@/app/admin/ai/actions";
import type { Dashboard } from "@/lib/ai/service";
import { defaults, type Settings } from "@/lib/ai/policy";

const money = (v: number) =>
  "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const stamp = (s: string) =>
  new Date(s).toLocaleString("en-US", { dateStyle: "short", timeStyle: "short", timeZone: "America/Chicago" });
const card = "rounded-2xl border border-base-300 bg-base-100 p-5 space-y-4";
export default function Management({ initial }: { initial: Dashboard }) {
  const [data, setData] = useState(initial),
    [s, edit] = useState(data.settings),
    [busy, wait] = useState(""),
    [error, warn] = useState(""),
    [notice, say] = useState("");
  const f = s.reconciliation;
  const feature = (patch: Partial<typeof f>) => edit({ ...s, reconciliation: { ...f, ...patch } });
  const changed = JSON.stringify(data.settings) !== JSON.stringify(s);
  const { usage, models } = data;
  function controls(local: boolean) {
    const id = local ? f.model : s.model;
    const model = models.find((m) => m.id === (id || s.model));
    const level = local ? f.effort : s.effort;
    const active = level === "inherit" ? s.effort : level;
    const options = ["default", ...(model?.efforts ?? [])];
    return (
      <div className="space-y-2">
        <div className="grid sm:grid-cols-[2fr_1fr] gap-3">
          <label className="min-w-0">
            Model
            <select
              className="select select-bordered block w-full mt-1"
              value={id}
              onChange={(e) =>
                local
                  ? feature({ model: e.target.value, effort: e.target.value ? "default" : "inherit" })
                  : edit({ ...s, model: e.target.value, effort: "default" })
              }
            >
              {local && <option value="">Use default · {s.model}</option>}
              {id && !model && <option value={id}>{id} (unavailable)</option>}
              {models.map((m) => (
                <option key={m.id}>{m.id}</option>
              ))}
            </select>
          </label>
          <label>
            Reasoning
            <select
              className="select select-bordered w-full mt-1"
              value={level}
              onChange={(e) =>
                local
                  ? feature({ effort: e.target.value as typeof level })
                  : edit({ ...s, effort: e.target.value as Settings["effort"] })
              }
            >
              {local && <option value="inherit">Inherit · {s.effort}</option>}
              {!options.includes(level) && level !== "inherit" && <option>{level}</option>}
              {options.map((o) => (
                <option value={o} key={o}>
                  {o === "default" ? "Model default" : o}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="text-sm opacity-75">
          {model
            ? model.provider +
              " · " +
              money(model.input * 1e6) +
              " input / " +
              money(model.output * 1e6) +
              " output per million tokens"
            : "No eligible endpoint available."}
        </p>
        {model && !options.includes(active) && <p className="text-warning">Choose a supported reasoning level.</p>}
      </div>
    );
  }
  async function submit(test: boolean) {
    wait(test ? "Testing…" : "Saving…");
    warn("");
    say("");
    try {
      const r = test ? await testConnection(data.revision) : await configure(data.revision, s);
      if (!r.ok) {
        warn(r.error);
        return;
      }
      setData(r.value);
      edit(r.value.settings);
      say(test ? "Synthetic case passed. No warehouse records were used." : "Settings saved.");
    } catch {
      warn("Refresh to check the saved settings and usage before trying again.");
    } finally {
      wait("");
    }
  }
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <a className="link text-sm" href="/configuration">
            Configuration
          </a>
          <h1 className="text-3xl font-bold mt-1">AI Management</h1>
        </div>
        <span className={"badge badge-lg " + (data.configured ? "badge-success" : "badge-warning")}>
          {data.site} · {data.configured ? "Key installed" : "Key missing"}
        </span>
      </div>
      <section className={card}>
        <div className="flex flex-wrap justify-between gap-2">
          <b>OpenRouter · This month (UTC)</b>
          <span>
            {money(usage.cost)} spent · {money(usage.reserved)} reserved of {money(data.settings.monthly)}
          </span>
        </div>
        <progress
          className="progress progress-primary w-full"
          value={usage.cost + usage.reserved}
          max={data.settings.monthly}
        />
        <p className="text-sm">
          Only zero-retention endpoints are eligible. Unconfirmed charges stay reserved for the month. Limits apply
          to this site.
        </p>
      </section>
      <fieldset disabled={!!busy} className="space-y-4">
        <section className={card}>
          <div className="flex justify-between gap-2">
            <h2 className="font-bold text-xl">Site defaults</h2>
            <label className="flex items-center gap-2">
              <input
                className="toggle toggle-primary"
                type="checkbox"
                checked={s.enabled}
                onChange={(e) => edit({ ...s, enabled: e.target.checked })}
              />
              Enable AI
            </label>
          </div>
          {controls(false)}
          <label className="flex flex-wrap gap-3 items-center">
            Monthly budget (USD)
            <input
              className="input input-bordered w-32"
              min="0.01"
              step="0.01"
              type="number"
              value={s.monthly || ""}
              onChange={(e) => edit({ ...s, monthly: Number(e.target.value) })}
            />
          </label>
        </section>
        <section className={card}>
          <div className="flex flex-wrap justify-between gap-3">
            <h2 className="font-bold text-xl">Reconciliation Investigator</h2>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                className="toggle toggle-primary"
                checked={f.enabled}
                onChange={(e) => feature({ enabled: e.target.checked })}
              />
              Enable feature
            </label>
          </div>
          <p className="text-sm">
            Reviews one selected unit using connected order lookups, saved scans and the latest MARS sync. A person must approve every change.
          </p>
          {controls(true)}
          <div className="flex flex-wrap items-center gap-5">
            <label className="flex gap-2 items-center">
              Per recommendation (USD)
              <input
                className="input input-bordered w-28"
                type="number"
                min="0.01"
                step="0.01"
                value={f.limit || ""}
                onChange={(e) => feature({ limit: Number(e.target.value) })}
              />
            </label>
            <label className="flex items-center gap-2">
              <input
                className="checkbox checkbox-primary"
                checked={f.managers}
                type="checkbox"
                onChange={(e) => feature({ managers: e.target.checked })}
              />
              Allow managers as well as admins
            </label>
          </div>
          <label className="block">
            Investigator instructions
            <textarea
              className="textarea textarea-bordered mt-2 w-full min-h-32"
              maxLength={3000}
              value={f.instructions}
              onChange={(e) => feature({ instructions: e.target.value })}
            />
          </label>
          <p className="text-sm">
            These instructions go to OpenRouter with each recommendation. Use general guidance only. Keep
            names, identifiers, notes and secrets out.
          </p>
        </section>
        <div className="flex flex-wrap gap-2 items-center">
          <button className="btn btn-primary" disabled={!changed} onClick={() => submit(false)}>
            Save settings
          </button>
          <button
            className="btn btn-outline"
            disabled={changed || !data.configured || !s.enabled || !f.enabled}
            onClick={() => submit(true)}
          >
            Test saved settings
          </button>
          {changed && (
            <button className="btn btn-ghost" onClick={() => edit(data.settings)}>
              Discard edits
            </button>
          )}
          <span role="status" className="text-sm">
            {busy || notice || (changed ? "Unsaved changes" : "Test runs one billable synthetic case.")}
          </span>
        </div>
        {error && (
          <p role="alert" className="alert alert-error">
            {error}{" "}
            <a className="link" href="/admin/ai">
              Refresh usage
            </a>
          </p>
        )}
        <details className={card}>
          <summary className="cursor-pointer font-semibold">Settings history</summary>
          {[...data.revisions, { id: "base", at: "", actor: "Original defaults", settings: defaults }].map((v) => (
            <div key={v.id} className="flex flex-wrap gap-2 items-center justify-between">
              <span>
                {v.at && stamp(v.at)} {v.actor} · {v.settings.model} · {v.settings.effort}
              </span>
              <button
                className="btn btn-sm"
                onClick={() => {
                  edit(v.settings);
                  say("Version loaded. Review and save to restore.");
                }}
              >
                Load in editor
              </button>
            </div>
          ))}
        </details>
      </fieldset>
      <section className={card}>
        <h2 className="font-bold text-xl">Usage by person this month</h2>
        {!data.byUser.length && <p>No usage yet.</p>}
        {data.byUser.map((u) => (
          <div key={JSON.stringify([u.actor, u.feature])} className="flex flex-wrap justify-between gap-1">
            <span>
              {u.actor} · {u.feature}
            </span>
            <span>
              {u._count} runs · {u._sum.tokens} tokens · {money(u._sum.cost ?? 0)}
            </span>
          </div>
        ))}
        <h3 className="font-semibold">Recent requests</h3>
        <div className="overflow-x-auto">
          <table className="table table-sm">
            <thead>
              <tr>
                {["Time (Central)", "Person", "Feature", "Model", "Items", "Status", "Cost"].map((v) => (
                  <th key={v}>{v}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.runs.map((r) => (
                <tr key={r.id}>
                  <td>{stamp(r.createdAt)}</td>
                  <td>{r.actor}</td>
                  <td>{r.feature}</td>
                  <td>
                    {r.model} · {r.effort}
                    <br />
                    {r.provider}
                  </td>
                  <td>{r.items}</td>
                  <td>{r.status}</td>
                  <td>
                    {money(r.reserved || r.cost)}
                    {r.reserved ? " held" : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
