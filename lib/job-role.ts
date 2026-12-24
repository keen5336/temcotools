import type { SessionData } from "@/lib/session";

export const jobRoles = ["unassigned", "warehouse", "office"] as const;
export type JobRole = (typeof jobRoles)[number];

export function homeProgress(session: Pick<SessionData, "isActive" | "role" | "jobRole">) {
  if (!session.isActive || process.env.TEMCO_DEV_MODE === "live" || session.jobRole === "office") return null;
  if (session.role === "admin") return "admin";
  return session.jobRole === "warehouse" ? "warehouse" : null;
}
