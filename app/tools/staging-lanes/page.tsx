import { WorkflowPage } from "@/components/workflow/Workflow";
import StagingLanesClient from "@/components/staging-lanes/StagingLanesClient";
import StagingLanesApplyClient from "@/components/staging-lanes/StagingLanesApplyClient";
import { requireAuth } from "@/lib/auth";
import { getStagingLanesWorkspace } from "@/lib/staging-lanes";
import { workflowContext } from "@/lib/relay-workflow";

export default async function StagingLanesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireAuth();
  const query = await searchParams;
  const { date, today, tomorrow } = await workflowContext({ date: query.date }, true);
  const initialDate = date || tomorrow;
  return (
    <WorkflowPage session={session}>
      {query.view === "rules"
        ? <StagingLanesClient initialWorkspace={await getStagingLanesWorkspace(initialDate)}/>
        : <StagingLanesApplyClient autoCheck={false} initialDate={initialDate} today={today} tomorrow={tomorrow} signedIn/>}
    </WorkflowPage>
  );
}
