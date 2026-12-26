import NavBar from "@/components/NavBar";
import { requireAdmin } from "@/lib/auth";
import { currentRelayAdmin } from "@/lib/api-relay/definitions";
import RelayDebugger from "@/components/api-relay/RelayDebugger";

export default async function RelayDebugPage() {
  const session = await requireAdmin();
  await currentRelayAdmin(session.userId);
  return <div className="min-h-screen bg-base-200">
    <NavBar session={session} />
    <main className="mx-auto max-w-7xl p-4 md:p-8"><RelayDebugger /></main>
  </div>;
}
