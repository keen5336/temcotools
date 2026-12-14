import { WorkflowPage } from "@/components/workflow/Workflow";
import PickWaveWorkflow from "@/components/pick-waves/PickWaveWorkflow";
import { getSession, requireAuth } from "@/lib/auth";
import { workflowContext } from "@/lib/relay-workflow";

export default async function CreatePickWavePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const popup = Boolean(query.origin && query.nonce);
  const session = popup ? await getSession() : await requireAuth();
  const context = await workflowContext(query, Boolean(session.userId && session.isActive));
  const workflow = <PickWaveWorkflow
    signedIn={context.signedIn} today={context.today} tomorrow={context.tomorrow}
    initialDate={context.date || context.today}
    relay={popup ? context.relay : undefined}
    initialAction={query.action === "inventory" ? "inventory" : "wave"}
    backup={query.backup === "1"}
    autoCheck={Boolean(context.date && query.check === "1")}
  />;
  if (popup) return workflow;
  return <WorkflowPage session={session}>{workflow}</WorkflowPage>;
}
