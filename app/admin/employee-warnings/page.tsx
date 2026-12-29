import { notFound } from "next/navigation";
import NavBar from "@/components/NavBar";
import { requireAdmin } from "@/lib/auth";
import { currentRelayAdmin } from "@/lib/api-relay/definitions";
import EmployeeWarnings from "@/components/api-relay/EmployeeWarnings";

export default async function WarningPage() {
  const session = await requireAdmin();
  await currentRelayAdmin(session.userId);
  if (process.env.TEMCO_DEV_MODE) notFound();
  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="mx-auto max-w-5xl p-4 md:p-8">
        <EmployeeWarnings />
      </main>
    </div>
  );
}
