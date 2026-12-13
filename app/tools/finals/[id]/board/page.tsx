import { notFound } from "next/navigation";
import NavBar from "@/components/NavBar";
import FinalsBoard from "@/components/finals/FinalsBoard";
import { requireAuth } from "@/lib/auth";
import { getFinalsBoard } from "@/lib/finals-board-data";

export default async function FinalsBoardPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireAuth();
  const board = await getFinalsBoard((await params).id);
  if (!board) notFound();
  return <div className="tf-page">
    <NavBar session={session}/>
    <FinalsBoard key={board.id} initial={board}/>
  </div>;
}
