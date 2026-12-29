import { notFound } from "next/navigation";
import NavBar from "@/components/NavBar";
import { requireAuth } from "@/lib/auth";
import { canReviewCases } from "@/lib/job-role";
import DisciplinaryCases from "@/components/api-relay/DisciplinaryCases";

export default async function CasePage() {
  const session = await requireAuth();
  if (!canReviewCases(session) || process.env.TEMCO_DEV_MODE) notFound();
  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="mx-auto max-w-7xl p-4 md:p-8">
        <DisciplinaryCases admin={session.role === "admin"} />
      </main>
    </div>
  );
}
