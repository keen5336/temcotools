import { notFound } from "next/navigation";
import { WorkflowPage } from "@/components/workflow/Workflow";
import FinalsBoard from "@/components/finals/FinalsBoard";
import { requireAuth } from "@/lib/auth";
import { getFinalsBoard } from "@/lib/finals-board-data";

export default async function FinalsBoardPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireAuth();
  const board = await getFinalsBoard((await params).id);
  if (!board) notFound();
  return <WorkflowPage session={session}>
    <FinalsBoard key={board.id} initial={board}/>
  </WorkflowPage>;
}
