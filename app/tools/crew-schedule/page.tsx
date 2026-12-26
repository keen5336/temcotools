import NavBar from "@/components/NavBar";
import CrewScheduleClient from "@/components/crew-schedule/CrewScheduleClient";
import { requireAuth } from "@/lib/auth";
import { getCrewScheduleBoard } from "@/lib/crew-schedule";

export default async function CrewSchedulePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireAuth();
  const [initialBoard, query] = await Promise.all([getCrewScheduleBoard(), searchParams]);
  const initialEmployeeId =
    typeof query.employee === "string" && query.employee.trim() ? query.employee.trim() : null;

  return (
    <div className="crew-page min-h-dvh bg-base-200 flex flex-col">
      <NavBar session={session} />
      <main className="flex-1 min-h-0 w-full max-w-[2000px] mx-auto px-2.5 sm:px-4 py-2.5 flex flex-col">
        <CrewScheduleClient
          initialBoard={initialBoard}
          initialEmployeeId={initialEmployeeId}
        />
      </main>
    </div>
  );
}
