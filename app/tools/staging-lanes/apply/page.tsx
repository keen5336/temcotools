import { getSession } from "@/lib/auth";
import { workflowContext } from "@/lib/relay-workflow";
import StagingLanesApplyClient from "@/components/staging-lanes/StagingLanesApplyClient";

export default async function StagingLanesApplyPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSession();
  const query = await searchParams;
  const { date, today, tomorrow, relay, signedIn } = await workflowContext(query, Boolean(session.userId && session.isActive));
  return <StagingLanesApplyClient autoCheck={query.check === "1" && Boolean(relay.connectionId)}
    initialDate={date || tomorrow} today={today} tomorrow={tomorrow} relay={relay} signedIn={signedIn}/>;
}
