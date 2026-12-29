import type { Metadata } from "next";
import "./globals.css";
import { ThemeProvider } from "@/components/ThemeProvider";
import { THEMES } from "@/lib/themes";
import { canReviewCases } from "@/lib/job-role";
import { getSession } from "@/lib/auth";
import { debugEnabled } from "@/lib/ocr-debug";
import ExperienceProvider from "@/components/ExperienceProvider";
import FavoritesProvider from "@/components/tools/FavoritesProvider";

export const metadata: Metadata = {
  title: "TemcoTools",
  description: "Internal warehouse operations tools",
};

// Intentionally minified: this script runs inline before React hydrates to prevent
// flash of unstyled content. Extra bytes here delay first paint.
// The theme list is derived from THEMES so both stay in sync automatically.
const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem('temco_theme');if(${JSON.stringify([...THEMES])}.indexOf(t)>-1)document.documentElement.setAttribute('data-theme',t);}catch(e){}})();`;

// A fresh login in one tab also refreshes cookies in other tabs. Avoid leaving
// a stale Copy banner over an authenticated Live session (including bfcache).
function environmentGuard(mode: "copy" | "live") {
  return `(function(){try{
    const key="temco_dev_database",mode="${mode}";
    const check=()=>{if(localStorage.getItem(key)!==mode)location.reload()};
    localStorage.setItem(key,mode);
    addEventListener("storage",event=>{if(event.key===key)check()});
    addEventListener("pageshow",check);
  }catch{}})();`;
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();
  const mode = process.env.TEMCO_DEV_MODE;
  const userId = session.isActive && session.userId ? session.userId : null;
  return (
    <html lang="en" data-ocr-debug={debugEnabled() ? "true" : undefined} data-theme="light" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        {(mode === "copy" || mode === "live") && <script dangerouslySetInnerHTML={{ __html: environmentGuard(mode) }} />}
      </head>
      <body className="antialiased">
        {(mode === "copy" || mode === "live") && (
          <aside className={`sticky top-0 z-[100] flex flex-wrap items-center justify-center gap-x-4 px-2 py-1.5 text-center text-xs font-bold text-white print:hidden ${mode === "live" ? "bg-red-800" : "bg-indigo-800"}`}>
            {mode === "live" ? "DEV · LIVE — Changes affect real warehouse records" : "DEV · Test copy — WMS inventory and DMP reads only"}
            {session.role === "admin" && <a href="/configuration#development" className="underline underline-offset-2">Manage dev</a>}
          </aside>
        )}
        <ThemeProvider>
          <FavoritesProvider caseAccess={!mode && canReviewCases(session)} key={userId || "anonymous"} userId={userId} role={userId ? session.role : "user"}>
            <ExperienceProvider userId={userId}>{children}</ExperienceProvider>
          </FavoritesProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
