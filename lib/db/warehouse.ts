import { createPrismaClient, prisma as local } from "@/lib/db";

// Identity, MCP grants, relay programs, printers and preferences stay on the
// instance database. Only operational stores opt into the live connection.
function warehouse() {
  if (process.env.TEMCO_DEV_MODE !== "live") return local;
  const url = process.env.TEMCO_LIVE_DATABASE_URL;
  if (!url) throw new Error("Live warehouse connection missing");
  return createPrismaClient(url);
}
export const prisma = warehouse();

export async function currentWarehouseUser(user: { id: string; role: string; authVersion: number }) {
  if (prisma === local) return true;
  const current = await prisma.user.findUnique({
    where: { id: user.id },
    select: { isActive: true, role: true, authVersion: true },
  });
  return current?.isActive && current.role === user.role && current.authVersion === user.authVersion;
}
