import Link from "next/link";

export default function CaseHeader({
  admin,
  view,
  busy,
  unsaved,
}: {
  admin: boolean;
  view: "cases" | "paycom";
  busy?: boolean;
  unsaved?: boolean;
}) {
  return (
    <header className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-center">
      <div>
        <div className="text-xs uppercase tracking-wider font-semibold text-base-content/60">
          Confidential · {admin ? "Administrator" : "Driver Manager"}
        </div>
        <h1 className="font-bold text-2xl sm:text-3xl">
          {view === "cases" ? "Disciplinary cases" : "Paycom records"}
        </h1>
      </div>
      <nav
        aria-label="Disciplinary cases"
        className="grid grid-cols-[auto_auto] gap-1 rounded-lg bg-base-100 p-1 border border-base-300 text-center text-sm font-semibold"
      >
        {(["cases", "paycom"] as const).map((key) => {
          const label = key === "cases" ? "Cases" : "Paycom records";
          return key === view ? (
            <span
              key={key}
              aria-current="page"
              className="px-3 sm:px-4 py-2 rounded-md bg-primary/10 text-primary"
            >
              {label}
            </span>
          ) : (
            <Link
              key={key}
              className="px-3 sm:px-4 py-2 rounded-md hover:bg-base-200"
              href={
                key === "cases"
                  ? "/admin/disciplinary-cases"
                  : "/admin/employee-warnings"
              }
              prefetch={false}
              aria-disabled={busy}
              onNavigate={(event) => {
                if (
                  busy ||
                  (unsaved &&
                    !confirm(
                      "Leave Paycom records and discard the unsaved import?",
                    ))
                )
                  event.preventDefault();
              }}
            >
              {label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
