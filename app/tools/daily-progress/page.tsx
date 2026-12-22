import NavBar from "@/components/NavBar";
import DailyProgress from "@/components/tools/DailyProgress";
import DailyHistory, { DailyCalendar } from "@/components/tools/DailyHistory";
import { requireAdmin } from "@/lib/auth";
import { dailyProgressDay } from "@/lib/daily-history";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ day?: string; stage?: string }>;
}) {
  const session = await requireAdmin();
  const { day, stage } = await searchParams;
  const disabled = process.env.TEMCO_DEV_MODE === "live";
  const data = disabled ? null : await dailyProgressDay(day);
  return (
    <div className="min-h-screen bg-base-200">
      <NavBar session={session} />
      <main className="mx-auto max-w-5xl px-3 py-6 sm:px-6">
        <h1 className="text-2xl font-bold sm:text-3xl mb-4">Daily Progress</h1>
        {disabled ? (
          <p>Use production or the dev copy for Daily Progress.</p>
        ) : data ? (
          <div className="space-y-4">
            <DailyCalendar data={data} />
            {data.history ? <DailyHistory data={data.history} /> : <DailyProgress stage={stage ?? ""} />}
          </div>
        ) : (
          <p>
            Choose today or an earlier date.{" "}
            <a className="link" href="/tools/daily-progress">
              View Today
            </a>
          </p>
        )}
      </main>
    </div>
  );
}
