"use client";

import { useState } from "react";
import { useApiRelays } from "@/components/api-relay/ApiRelayProvider";

export function centralTime(value: string | null) {
  return value ? new Date(value).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Chicago" }) + " CT" : "No sync yet";
}

export function useFinalsInventory() {
  const api = useApiRelays();
  const connection = api.status?.connections.find(c => c.ready && c.relayId === "wms");
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function update(after: () => Promise<void>) {
    if (!connection || syncing) return;
    setSyncing(true);
    setMessage("");
    setError("");
    try {
      const res = await fetch("/api/wms-inventory/sync", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: connection.id }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.sync) throw new Error(data.error || "Inventory sync failed.");
      setMessage("Inventory updated · " + data.sync.uniqueLpns.toLocaleString() + " LPNs");
      await after();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to confirm inventory update.");
    } finally {
      setSyncing(false);
    }
  }

  const notice = syncing ? <p role="status" className="tf-notice">Downloading the LPN report and open ASNs. Keep WMS open for a few minutes.</p>
    : error ? <p role="alert" className="tf-notice tf-error">{error}</p>
    : message ? <p role="status" className="tf-notice tf-good">{message}</p> : null;

  return { connection, syncing, update, notice };
}

export function UpdateInventory({ stock, after, disabled }: {
  stock: ReturnType<typeof useFinalsInventory>; after: () => Promise<void>; disabled: boolean;
}) {
  return <div className="tf-row">
    <button type="button" className="tf-small" disabled={!stock.connection || stock.syncing || disabled} onClick={() => void stock.update(after)}>
      {stock.syncing ? "Updating inventory…" : "Update Inventory"}
    </button>
    {!stock.connection && <a className="tf-text-link" target="_blank" rel="noopener noreferrer" href="/configuration">Connect WMS ↗</a>}
  </div>;
}
