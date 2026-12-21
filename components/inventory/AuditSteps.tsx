export default function AuditSteps({ stage }: { stage: 0 | 1 | 2 | 3 }) {
  return (
    <ol
      aria-label="Audit progress"
      className="grid grid-cols-4 gap-1 sm:gap-3 text-xs sm:text-sm print:hidden"
    >
      {["Prepare", "Scan", "Finish", "Reconcile"].map((name, i) => (
        <li
          key={name}
          aria-current={stage === i ? "step" : undefined}
          className={
            "border-t-4 pt-2 text-center sm:text-left " +
            (stage === i
              ? "border-primary font-bold"
              : stage > i
                ? "border-success"
                : "border-base-300 opacity-70")
          }
        >
          <span aria-hidden>{stage > i ? "✓" : i + 1} </span>
          {name}
        </li>
      ))}
    </ol>
  );
}
