import NavBar from "@/components/NavBar";
import DailyProgress from "@/components/tools/DailyProgress";
import DailyHistory from "@/components/tools/DailyHistory";
import { requireAdmin } from "@/lib/auth";
import { dailyHistory } from "@/lib/daily-history";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ day?: string; stage?: string }>;
}) {
  const session = await requireAdmin();
  const { day, stage } = await searchParams;
  const disabled = process.env.TEMCO_DEV_MODE === "live";
  const today = day === "today";
  const data = disabled || today ? null : await dailyHistory(day);
  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="mx-auto max-w-5xl px-3 py-6 sm:px-6">
        {disabled ? (
          <p>Use production or the dev copy for Daily Progress.</p>
        ) : today ? (
          <>
            <h1 className="text-2xl font-bold sm:text-3xl mb-4">Daily Progress</h1>
            <DailyProgress stage={stage ?? ""} />
          </>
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
