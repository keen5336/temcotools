import { notFound } from "next/navigation";
import NavBar from "@/components/NavBar";
import { requireAuth } from "@/lib/auth";
import { canImportPaycom } from "@/lib/job-role";
import EmployeeWarnings from "@/components/api-relay/EmployeeWarnings";

export default async function WarningPage() {
  const session = await requireAuth();
  if (!canImportPaycom(session) || process.env.TEMCO_DEV_MODE) notFound();
  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="mx-auto max-w-5xl p-4 md:p-8">
        <EmployeeWarnings admin={session.role === "admin"} />
      </main>
    </div>
  );
}
