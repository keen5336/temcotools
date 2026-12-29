import type { SessionData } from "@/lib/session";

export const jobRoles = ["unassigned", "warehouse", "office", "driver_manager"] as const;
export type JobRole = (typeof jobRoles)[number];

export function homeProgress(session: Pick<SessionData, "isActive" | "role" | "jobRole">) {
  if (!session.isActive || process.env.TEMCO_DEV_MODE === "live" || session.jobRole === "office") return null;
  if (session.role === "admin") return "admin";
  return session.jobRole === "warehouse" ? "warehouse" : null;
}

export function jobRoleLabel(role: JobRole) {
  return role === "driver_manager" ? "Driver Manager" : role[0].toUpperCase() + role.slice(1);
}

function adminOrDriverManager(user: Pick<SessionData, "role" | "jobRole" | "isActive">) {
  return user.isActive && (user.role === "admin" || user.jobRole === "driver_manager");
}

export const canReviewCases = adminOrDriverManager;
export const canImportPaycom = adminOrDriverManager;
