import NavBar from "@/components/NavBar";
import { requireAdmin } from "@/lib/auth";
import { dashboard } from "@/lib/ai/service";
import Management from "@/components/ai/Management";
export default async function Page() {
  const session = await requireAdmin();
  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="max-w-6xl mx-auto p-4 md:p-8">
        {process.env.TEMCO_DEV_MODE === "live" ? (
          "Manage AI from production or the development copy."
        ) : (
          <Management initial={await dashboard()} />
        )}
      </main>
    </div>
  );
}
