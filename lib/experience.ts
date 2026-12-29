export type Experience = "mobile" | "desktop";
export const experienceKey = "temco_experience";

export function deviceExperience(userAgent: string, coarsePointer: boolean, width: number): Experience {
  // Android handhelds can be docked or rotated. A narrow desktop popup alone isn't a phone.
  return /Android|Zebra|iPhone|iPad|iPod|Mobile/i.test(userAgent) || (coarsePointer && width < 1024)
    ? "mobile" : "desktop";
}

export function readExperience(value: string | null): Experience | null {
  return value === "desktop" || value === "mobile" ? value : null;
}

// Shared pages have separate task views. Other tool and management URLs stay
// available through an explicit switch, even from a bookmark or an old favorite.
export function requiredExperience(path: string): Experience | null {
  if (path === "/admin/disciplinary-cases" || path === "/admin/employee-warnings") return null;
  if (path === "/admin/scanner-diagnostic") return "mobile";
  if (/^\/tools\/(pick-waves|finals)\/create$/.test(path)) return "desktop";
  if (/^\/tools\/(pick-waves|finals)(\/[^/]+)?$/.test(path) ||
      /^\/tools\/finals\/[^/]+\/lanes\/[^/]+$/.test(path) ||
      /^\/tools\/mars\/audit(\/[^/]+)?$/.test(path) ||
      path === "/tools/daily-progress" || path === "/tools/reconciliation" || path === "/tools/ship-to-home" || path === "/tools/worklist" || path === "/tools/parts" || path === "/tools/inventory-audit" || path === "/tools/scan-lists" || path === "/tools/inventory") return null;
  return /^\/(tools|admin|configuration|management)(\/|$)/.test(path) ? "desktop" : null;
}

export function singleOpenWave(waves: readonly { id: string; archivedAt: string | null; scannedCount: number; itemCount: number }[]) {
  const open = waves.filter(wave => !wave.archivedAt && wave.scannedCount < wave.itemCount);
  return open.length === 1 ? open[0].id : null;
}
