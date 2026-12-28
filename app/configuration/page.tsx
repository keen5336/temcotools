import McpConnectionsClient from "@/components/account/McpConnectionsClient";
import RelayBookmarklet from "@/components/api-relay/RelayBookmarklet";
import DevControls from "@/components/DevControls";
import NavBar from "@/components/NavBar";
import RelayConfigurationClient from "@/components/relays/RelayConfigurationClient";
import LabelConfigurationClient from "@/components/labels/LabelConfigurationClient";
import { requireAuth } from "@/lib/auth";

export default async function ConfigurationPage() {
  const session = await requireAuth();
  return <div className="min-h-screen bg-base-200"><NavBar session={session} /><main className="max-w-6xl mx-auto px-4 py-8 space-y-6">
    <div><h1 className="text-2xl font-semibold">Configuration</h1><p className="mt-2 text-base-content/65">Connect external systems and configure label delivery.</p></div>
    {session.role === "admin" && (process.env.TEMCO_DEV_MODE === "copy" || process.env.TEMCO_DEV_MODE === "live") && <DevControls mode={process.env.TEMCO_DEV_MODE} />}
    {session.role === "admin" && <a className="btn btn-outline" href="/admin/ai">AI Management</a>}
    {session.role === "admin" && <McpConnectionsClient />}
    {process.env.TEMCO_DEV_MODE === "copy" ?
      <section id="relays" className="card bg-base-100 border border-base-300"><div className="card-body">
        <h2 className="card-title">Dev read-only connections</h2>
        <p>Run this bookmark in a signed-in DMP or WMS tab. Dev can look up deliveries and read the Shakopee LPN report and receiving details. Results stay in the test copy.</p>
        <RelayBookmarklet devInventory />
      </div></section> : <RelayConfigurationClient admin={session.role === "admin"} />}
    {(session.role === "manager" || session.role === "admin") && <section id="labels" className="space-y-4 scroll-mt-6"><div><h2 className="text-xl font-semibold">Shared label configuration</h2><p className="text-sm text-base-content/65 mt-1">Manage printer destinations and workflow templates available to all operators.</p></div><LabelConfigurationClient /></section>}
  </main></div>;
}
