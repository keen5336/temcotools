export type Workbook = {
  file: File;
  preview: { itemCount: number; routeNumbers: string[]; missingColumns: string[] };
  assignments: Record<string, string>;
};

export default function SpreadsheetStaging({ book, locations, busy, onChange, onRefresh, onReplace, onReview }: {
  book: Workbook; locations: string[]; busy: boolean; onChange: (book: Workbook) => void;
  onRefresh: () => void; onReplace: () => void; onReview: () => void;
}) {
  const { file, preview, assignments } = book;
  const used = new Set(Object.values(assignments).filter(Boolean));
  const remaining = preview.routeNumbers.filter(route => !Object.hasOwn(assignments, route)).length;
  return (
    <section className="tf-card">
      <div className="tf-row sl-between">
        <h2>Where should each route be staged?</h2>
        <button disabled={busy} onClick={onReplace}>Change file</button>
      </div>
      <p><strong>{file.name}</strong> · {preview.itemCount} items · {preview.routeNumbers.length} routes</p>
      <p className="tf-muted">Choose a unique lane for each route, or select No location to assign it later. These choices only apply to this wave.</p>
      {!preview.routeNumbers.length && <p className="tf-notice">The workbook has no route numbers. Choose a file with a Route column to assign lanes, or continue without staging.</p>}
      <div className="tf-fields">
        {preview.routeNumbers.map(route => {
          const value = Object.hasOwn(assignments, route) ? assignments[route] : undefined;
          return <label key={route} className="tf-field">{route}
            <select disabled={busy} value={value === undefined ? "pending" : value ? "lane:" + value : "none"}
              onChange={event => {
                const choice = event.target.value;
                onChange({ ...book, assignments: { ...assignments, [route]: choice === "none" ? "" : choice.slice(5) } });
              }}>
              <option disabled value="pending">Choose a lane…</option>
              <option value="none">No location</option>
              {locations.map(lane => <option key={lane} value={"lane:" + lane} disabled={used.has(lane) && value !== lane}>{lane}</option>)}
            </select>
          </label>;
        })}
      </div>
      <div className="tf-row">
        <a className="tf-text-link" href="/tools/pick-waves#staging-locations" target="_blank" rel="noopener noreferrer">Manage locations ↗</a>
        <button className="tf-small" disabled={busy} onClick={onRefresh}>Refresh locations</button>
      </div>
      <div className="tf-row tf-divider sl-between">
        <span role="status">{remaining ? remaining === 1 ? "1 route needs a choice" : remaining + " routes need a choice" : used.size === 1 ? "1 lane assigned" : used.size + " lanes assigned"}</span>
        <button className="tf-primary" disabled={busy || remaining > 0} onClick={onReview}>Review pick wave →</button>
      </div>
    </section>
  );
}
