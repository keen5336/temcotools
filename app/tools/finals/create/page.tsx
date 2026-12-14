import { WorkflowPage } from "@/components/workflow/Workflow";
import CreateFinal from "@/components/finals/CreateFinal";
import { requireAuth } from "@/lib/auth";
import { listManifestDates } from "@/lib/manifests";
import { warehouseCalendarDay } from "@/lib/pick-waves-manifest-core";
import { nextDispatchDate } from "@/lib/staging-review";

export default async function CreateFinalPage() {
  const session = await requireAuth();
  const now = new Date();
  const dates = (await listManifestDates()).slice(0, 7).map(d => d.manifestDate);
  return <WorkflowPage session={session}>
    <CreateFinal dates={dates} today={warehouseCalendarDay(now)} tomorrow={nextDispatchDate(now)}/>
  </WorkflowPage>;
}
