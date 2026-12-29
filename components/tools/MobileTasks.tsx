import Link from "next/link";
import type { Tool } from "@/lib/tools";
import { useFavorites } from "./FavoritesProvider";
import Star from "./Star";

const icons: Record<string, string> = {
  "disciplinary-cases": "M4 5h5l2 2h9v13H4zM8 12h8M8 16h5",
  reconciliation: "M4 12l5 5L20 6 M4 5h5 M15 19h5",
  "daily-progress": "M3 5h18v16H3zM7 3v4m10-4v4M3 10h18M8 15l3 3 5-5",
  "ship-to-home": "M2 10L12 2l10 8M5 8v13h14V8M9 21v-8h6v8",
  worklist: "M7 6h14 M7 12h14 M7 18h14 M3 6h.1 M3 12h.1 M3 18h.1",
  parts: "M3 6h18v5H3z M5 11v10h14V11 M9 15h6 M8 3h8v3",
  finals: "M8 5H5v16h14V5h-3 M8 3h8v4H8z M8 14l3 3 5-6",
  "scan-lists": "M3 8V4h4 M17 4h4v4 M3 16v4h4 M17 20h4v-4 M6 9v6 M10 9v6 M13 9v6 M18 9v6",
  "wms-inventory": "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6",
  mars: "M3 10l5-5 M3 10l5 5 M3 10h11a5 5 0 0 1 0 10h-4",
  "scanner-diagnostic": "M2 12h5l3-8 4 16 3-8h5",
};

export default function MobileTasks({ favorites, remaining }: { favorites: Tool[]; remaining: Tool[] }) {
  const { change, error, saving, loaded, reload } = useFavorites();
  return <section className="mx-auto max-w-lg">
    <h1 className="mb-4 text-2xl font-bold">Warehouse tools</h1>
    {error && <div className="alert alert-error mb-3" role="alert">{error}<button className="btn btn-sm" onClick={reload}>Retry</button></div>}
    <ul className="rounded-2xl border border-base-300 bg-base-100 divide-y divide-base-200">
      {[...favorites, ...remaining].map(tool => {
        const starred = favorites.includes(tool);
        return <li key={tool.id} className="flex items-center gap-1 pr-1">
          <Link href={tool.href} prefetch={false} className="flex flex-1 items-center gap-3 py-4 pl-3 rounded-xl active:bg-base-200">
            <svg viewBox="0 0 24 24" className="size-10 shrink-0 p-2 rounded-xl bg-primary/10 text-primary" fill="none"
              stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[tool.id]}/></svg>
            <div><span className="block font-bold">{tool.name}</span><span className="block text-xs text-base-content/70">{tool.description}</span></div>
          </Link>
          <button className={`btn btn-ghost btn-square h-11 w-11 ${starred ? "text-warning" : "text-base-content/40"}`}
            disabled={!loaded || saving} data-favorite-button={tool.id} aria-pressed={starred}
            aria-label={starred ? "Remove " + tool.name + " from favorites" : "Add " + tool.name + " to favorites"}
            onClick={() => change({ action: "set", toolId: tool.id, favorite: !starred })}><Star filled={starred}/></button>
        </li>;
      })}
    </ul>
  </section>;
}
