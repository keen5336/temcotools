-- Existing revisions fall back to createdAt until the next identical import.
ALTER TABLE "RouteManifestSnapshot" ADD COLUMN "lastLoadedAt" TIMESTAMP(3);
