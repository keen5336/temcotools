export default function ManifestGuide({ date }: { date: string }) {
  const [year, month, day] = date.split("-");
  const selected = [month, day, year].join("/");
  return (
    <section className="tf-card" aria-label="How to load the manifest">
      <h2>Load the manifest for {selected}</h2>
      <div className="sl-guide">
        <article>
          <div className="sl-example" aria-hidden="true">
            <b>Route Planner dashboard</b>
            <div>★ &nbsp; Connect Temco</div>
            <div className="sl-menu">Actions ↗</div>
          </div>
          <h3>1. Open the dashboard</h3>
          <p>Sign in to Route Planner and click <strong>Connect Temco</strong> in your bookmarks bar. Open <strong>Actions</strong>.</p>
        </article>
        <article>
          <div className="sl-example" aria-hidden="true">
            <b>Sync manifest</b>
            <div>Today · Dispatch &nbsp; / &nbsp; Future · Planning</div>
            <div>Dispatch date &nbsp; {selected}</div>
            <div className="sl-menu">Preview manifest</div>
          </div>
          <h3>2. Preview the dashboard</h3>
          <p>Choose {selected} and click <strong>Preview manifest</strong>. Route Planner switches to Dispatch for today or Planning for a future date and stays on that view.</p>
        </article>
        <article>
          <div className="sl-example" aria-hidden="true">
            <b>Review routes &nbsp; · &nbsp; {selected}</b>
            <div className="sl-selected">Truck 01 &nbsp; · &nbsp; SH01</div>
            <div className="sl-menu">Save manifest to Temco</div>
            <div>✓ &nbsp; Saved</div>
          </div>
          <h3>3. Send it to Temco</h3>
          <p>Check the route count and drivers. Choose <strong>Save manifest to Temco</strong>. Once saved or confirmed unchanged, return here and check again.</p>
        </article>
      </div>
      <details>
        <summary>Use the printed report instead</summary>
        <p>Check the schedule and date in Data Filters. In Routes, select all drivers for the day. Right-click and choose <strong>Print Route Manifest</strong>. On the report, click <strong>Connect Temco</strong>, check the preview and choose <strong>Load Manifest to Temco</strong>.</p>
      </details>
    </section>
  );
}
