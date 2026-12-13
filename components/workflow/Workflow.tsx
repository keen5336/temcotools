"use client";

import type { ReactNode, Ref } from "react";
import "@/scripts/api-relay/workflow.css";
import "@/components/staging-lanes/staging-workflow.css";
import "./workflow-app.css";

const actions = {
  staging: "Set Staging Lanes",
  inventory: "Update WMS Inventory",
  wave: "Create Pick Wave",
  checkout: "Check Out Ready Drivers",
  blockers: "Scan Blockers",
  rules: "Lane rules & locks",
  board: "Finals Board",
  report: "Full report",
  final: "Create Final",
  finals: "All Finals",
};
export type WorkflowAction = keyof typeof actions;
export type RelayWindow = { openerOrigin: string; nonce: string; connectionId: string };

export function notifyRelay(relay: RelayWindow | undefined, data: object) {
  if (relay?.openerOrigin && relay.nonce && window.opener) {
    window.opener.postMessage({ ...data, nonce: relay.nonce }, relay.openerOrigin);
  }
}

export function WorkflowFrame({ action, relay, navigation, busy, scroll, children, header, canClose }: {
  action: WorkflowAction;
  relay?: RelayWindow;
  navigation: Partial<Record<WorkflowAction, () => void>>;
  busy: boolean;
  scroll?: Ref<HTMLDivElement>;
  children: ReactNode;
  header?: ReactNode;
  canClose?: () => boolean;
}) {
  const linked = relay?.openerOrigin && relay.nonce;
  const inFinals = ["final", "finals", "board", "report"].includes(action);
  const caption = relay ? "WMS actions" : inFinals ? "Finals" : action === "staging" || action === "rules" ? "Staging lanes" : "Pick waves";
  return (
    <main className={relay ? "temco-flow sl-window" : "temco-flow tf-app"}>
      <div className="tf-shell">
        <nav className="tf-sidebar" aria-label={caption}>
          <div className="tf-logo">TemcoTools</div>
          <div className="tf-caption">{caption}</div>
          {(Object.keys(actions) as WorkflowAction[]).map(key => {
            if (!navigation[key] && !(linked && ["staging", "inventory", "wave", "checkout", "blockers"].includes(key))) return null;
            return <button key={key} aria-current={action === key ? "page" : undefined} disabled={busy} onClick={() => {
              const select = navigation[key];
              if (select) return select();
              if (canClose && !canClose()) return;
              notifyRelay(relay, { type: "temco-workflow-switch", action: key });
              window.close();
            }}>{actions[key]}</button>;
          })}
          <div className="tf-foot">Shakopee, MN<br/>Central time</div>
        </nav>
        <div ref={scroll} className="tf-body">
          <header className="tf-top">
            <span className="tf-caption">{relay ? "WMS relay" : caption} / {actions[action]}</span>
            {relay ? <button disabled={busy} onClick={() => { if (!canClose || canClose()) window.close(); }}>Close ×</button> : header}
          </header>
          <div className="tf-inner">{children}</div>
        </div>
      </div>
    </main>
  );
}

export function Progress({ steps, current }: { steps: string[]; current: number }) {
  return <ol className="tf-steps" aria-label="Progress">
    {steps.map((name, i) => <li className="tf-step" key={name} data-state={i < current ? "done" : i === current ? "current" : "next"}
      aria-current={i === current ? "step" : undefined}><b>{i < current ? "✓" : i + 1}</b>{name}</li>)}
  </ol>;
}

export function DispatchDate({ value, today, tomorrow, onChange }: {
  value: string; today: string; tomorrow: string; onChange: (date: string) => void;
}) {
  return <div className="sl-date">
    <label htmlFor="dispatch">Dispatch date</label>
    <input id="dispatch" type="date" required value={value} onChange={e => onChange(e.target.value)}/>
    <div className="tf-row">
      <button type="button" aria-pressed={value === today} onClick={() => onChange(today)}>Today</button>
      <button type="button" aria-pressed={value === tomorrow} onClick={() => onChange(tomorrow)}>Tomorrow</button>
    </div>
  </div>;
}

export function SignInPrompt() {
  return <section className="tf-card">
    <h2>Sign in to TemcoTools, then reload this window.</h2>
    <div className="tf-row"><a className="tf-link" href="/signin" target="_blank" rel="noopener noreferrer">Sign in</a>
      <button onClick={() => location.reload()}>Reload</button></div>
  </section>;
}
