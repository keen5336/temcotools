import ArchiveIngest from "@/components/manifests/ArchiveIngest";
import { getSession } from "@/lib/auth";
import { manifestSites } from "@/lib/api-relay/manifest-sites";
import { resolveRelayDefinition } from "@/lib/api-relay/model";
import ManifestIngestClient from "@/components/manifests/ManifestIngestClient";

export default async function ManifestIngestPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const origin = typeof query.origin === "string" ? query.origin : "";
  const pathname = typeof query.pathname === "string" ? query.pathname : "/";
  const nonce = typeof query.nonce === "string" ? query.nonce : "";
  const session = await getSession();

  let approvedSite: { relayId: string; name: string } | null = null;
  try {
    const definition = resolveRelayDefinition(await manifestSites(), origin, pathname);
    if (/^[a-f0-9-]{36}$/i.test(nonce)) {
      approvedSite = { relayId: definition.id, name: definition.name };
    }
  } catch {
    approvedSite = null;
  }

  if (query.archive === "1" && approvedSite?.relayId === "routeplanner") {
    return <ArchiveIngest origin={origin} nonce={nonce}
      allowed={!!session.userId && !!session.isActive && (session.role === "admin" || session.role === "manager")} />;
  }
  return (
    <ManifestIngestClient
      origin={origin}
      nonce={nonce}
      approvedSite={approvedSite}
      displayName={session.userId && session.isActive ? session.displayName : null}
    />
  );
}
