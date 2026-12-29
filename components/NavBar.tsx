"use client";

import { canImportPaycom, canReviewCases } from "@/lib/job-role";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { SessionData } from "@/lib/session";
import { useTheme, THEMES } from "@/components/ThemeProvider";
import { useExperience } from "@/components/ExperienceProvider";
import LabelRelayMenu from "@/components/labels/LabelRelayMenu";
import { useLabelRelay } from "@/components/labels/LabelRelayProvider";
import MobileToolDrawer from "@/components/tools/MobileToolDrawer";
import { useApiRelays } from "@/components/api-relay/ApiRelayProvider";

interface NavBarProps {
  session: SessionData;
  compact?: boolean;
}

export default function NavBar({ session, compact = false }: NavBarProps) {
  const router = useRouter();
  const { theme, setTheme } = useTheme();
  const { suspend } = useLabelRelay();
  const api = useApiRelays();
  const { mobile, preference, choose } = useExperience();

  async function handleSignOut() {
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error();
    } catch { alert("Sign-out could not be confirmed. Reload to check your current sign-in state."); return; }
    suspend();
    api.suspend();
    router.push("/signin");
    router.refresh();
  }

  function handleSetTheme(t: typeof THEMES[number]) {
    setTheme(t);
    (document.activeElement as HTMLElement)?.blur();
  }

  return (
    <nav aria-label="TemcoTools" className={compact ? "tf-account" : "navbar bg-base-100 border-b border-base-200 px-2 sm:px-4"}>
      {!compact && <div className="navbar-start min-w-0 flex-1 items-center gap-1">
        <MobileToolDrawer />
        <Link href="/" className="btn btn-ghost min-w-0 px-2 sm:px-4 font-semibold text-sm sm:text-base">
          <span className="truncate">TemcoTools</span>
        </Link>
      </div>}
      <div className="flex items-center justify-end min-w-0 gap-1">
        {!mobile && <LabelRelayMenu />}
        <div className="dropdown dropdown-end min-w-0">
          <button type="button" aria-label="Account and experience" className="btn btn-ghost btn-sm max-w-24 sm:max-w-52">
            <span className="truncate">{session.displayName}</span><span aria-hidden="true">▾</span>
          </button>
          <ul
            tabIndex={0}
            className="dropdown-content menu bg-base-100 rounded-box shadow-md w-60 p-2 z-[80] max-h-[80dvh] flex-nowrap overflow-y-auto border border-base-200"
          >
            <li className="menu-title">Experience · {mobile ? "Mobile" : "Desktop"}</li>
            <li><button onClick={() => choose(mobile ? "desktop" : "mobile")}>Switch to {mobile ? "Desktop" : "Mobile"}</button></li>
            <li><button disabled={!preference} onClick={() => choose(null)}>{preference ? "Use device default" : "Using device default"}</button></li>
            <li className="border-t border-base-200 mt-1 pt-1"><Link href="/account/security">Account security</Link></li>
            <li>
              <details>
                <summary>Theme</summary>
                <ul>
                  {THEMES.map((t) => (
                    <li key={t}>
                      <button
                        onClick={() => handleSetTheme(t)}
                        className={t === theme ? "active" : ""}
                      >
                        {t}
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            </li>
            {canImportPaycom(session) && <li><Link href="/admin/employee-warnings">Paycom records</Link></li>}
            {canReviewCases(session) && <li><Link href="/admin/disciplinary-cases">Disciplinary Cases</Link></li>}
            {!mobile && <>
            {session.role === "admin" && (
              <li>
                <Link href="/admin/files">File Manager</Link>
              </li>
            )}
            <li><Link href="/configuration">Configuration</Link></li>
            {session.role === "admin" && <li><Link href="/configuration#mcp">MCP clients</Link></li>}
            {session.role === "admin" && <li><Link href="/admin/api-relays">API Relay Management</Link></li>}
            {session.role === "admin" && <li><Link href="/admin/relay-debug">Relay Debugger</Link></li>}
            <li>
              <Link href="/tools/route-recon">Route Recon</Link>
            </li>
            {session.role === "admin" && (
              <li>
                <Link href="/admin/users">User Management</Link>
              </li>
            )}
            </>}
            <li>
              <button onClick={handleSignOut}>Sign out</button>
            </li>
          </ul>
        </div>
      </div>
    </nav>
  );
}
