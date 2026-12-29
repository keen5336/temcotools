import Link from "next/link";

export default function CaseHeader({
  admin,
  view,
  children,
  busy,
  unsaved,
}: {
  admin: boolean;
  view: "cases" | "paycom";
  children?: React.ReactNode;
  busy?: boolean;
  unsaved?: boolean;
}) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <div className="text-xs uppercase tracking-wider font-semibold text-base-content/60">
          Confidential · {admin ? "Administrator" : "Driver Manager"}
        </div>
        <h1 className="font-bold text-3xl">
          {view === "cases" ? "Disciplinary cases" : "Paycom records"}
        </h1>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <nav
          aria-label="Disciplinary cases"
          className="flex gap-1 rounded-lg bg-base-100 p-1 border border-base-300"
        >
          {(["cases", "paycom"] as const).map((key) => {
            const label = key === "cases" ? "Cases" : "Paycom records";
            return key === view ? (
              <span
                key={key}
                aria-current="page"
                className="px-4 py-2 rounded-md bg-primary/10 text-primary font-semibold text-sm"
              >
                {label}
              </span>
            ) : (
              <Link
                key={key}
                className="px-4 py-2 rounded-md text-sm hover:bg-base-200 font-medium"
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
        {children}
      </div>
    </header>
  );
}
