import { canReviewCases, type JobRole } from "./job-role";
import { prisma } from "@/lib/db";
import { changeFavorites, FavoriteError, type FavoriteChange } from "./tool-favorites";
import { visibleFavoriteIds, type ToolRole } from "./tools";

type FavoriteUser = { id: string; role: ToolRole; jobRole: JobRole; isActive: boolean; favoriteToolIds: string[] };
function result(user: FavoriteUser | null) {
  if (!user?.isActive) throw new FavoriteError("Sign in with an active account to manage favorites.", 401);
  const caseAccess = !process.env.TEMCO_DEV_MODE && canReviewCases(user);
  return { favoriteIds: visibleFavoriteIds(user.favoriteToolIds, user.role, caseAccess), role: user.role, caseAccess };
}

export async function getToolFavorites(userId: string) {
  return result(await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true, jobRole: true, isActive: true, favoriteToolIds: true } }));
}

export async function saveToolFavorites(userId: string, change: FavoriteChange) {
  return prisma.$transaction(async (tx) => {
    // Lock only this authenticated user's row so updates from different tabs
    // merge against the latest state without touching another user's settings.
    const [user] = await tx.$queryRaw<FavoriteUser[]>`
      SELECT "id", "role", "jobRole", "isActive", "favoriteToolIds" FROM "User" WHERE "id" = ${userId} FOR UPDATE
    `;
    const { caseAccess } = result(user);
    const ids = changeFavorites(user.favoriteToolIds, user.role, change, caseAccess);
    await tx.user.update({ where: { id: userId }, data: { favoriteToolIds: ids } });
    return result({ ...user, favoriteToolIds: ids });
  });
}
