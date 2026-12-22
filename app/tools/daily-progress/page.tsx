import NavBar from "@/components/NavBar";
import DailyHistory from "@/components/tools/DailyHistory";
import { requireAdmin } from "@/lib/auth";
import { dailyHistory } from "@/lib/daily-history";

export default async function Page({ searchParams }: { searchParams: Promise<{ day?: string }> }) {
  const session = await requireAdmin();
  const { day } = await searchParams;
  const disabled = process.env.TEMCO_DEV_MODE === "live";
  const data = disabled ? null : await dailyHistory(day);
  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="mx-auto max-w-5xl px-3 py-6 sm:px-6">
        {disabled ? (
          <p>Use production or the dev copy for Daily Progress.</p>
        ) : data ? (
          <DailyHistory data={data} />
        ) : (
          <p>
            Choose a date before today.{" "}
            <a className="link" href="/tools/daily-progress">
              View recent days
            </a>
          </p>
        )}
      </main>
    </div>
  );
}
