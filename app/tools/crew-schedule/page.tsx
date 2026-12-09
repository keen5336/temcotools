import NavBar from "@/components/NavBar";
import CrewScheduleClient from "@/components/crew-schedule/CrewScheduleClient";
import { requireAuth } from "@/lib/auth";
import { getCrewScheduleBoard } from "@/lib/crew-schedule";

export default async function CrewSchedulePage() {
  const session = await requireAuth();
  const initialBoard = await getCrewScheduleBoard();

  return (
    <div className="min-h-screen bg-base-200 flex flex-col">
      <NavBar session={session} />
      <main className="flex-1 w-full max-w-[1800px] mx-auto px-3 sm:px-5 py-4 sm:py-5 flex flex-col">
        <CrewScheduleClient initialBoard={initialBoard} />
      </main>
    </div>
  );
}
