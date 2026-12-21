import { WorkflowPage } from "@/components/workflow/Workflow";
import CreateFinal from "@/components/finals/CreateFinal";
import { parseLookup } from "@/lib/dmp-core";
import { requireAuth } from "@/lib/auth";
import { listManifestDates } from "@/lib/manifests";
import { warehouseCalendarDay } from "@/lib/pick-waves-manifest-core";
import { nextDispatchDate } from "@/lib/staging-review";

export default async function CreateFinalPage({ searchParams }: { searchParams: Promise<{ dispatch?: string }> }) {
  const { dispatch } = await searchParams;
  const session = await requireAuth();
  const now = new Date();
  const dates = (await listManifestDates()).slice(0, 7).map(d => d.manifestDate);
  return <WorkflowPage session={session}>
    <CreateFinal initialDispatch={parseLookup("date", dispatch)?.query} dates={dates} today={warehouseCalendarDay(now)} tomorrow={nextDispatchDate(now)}/>
  </WorkflowPage>;
}
