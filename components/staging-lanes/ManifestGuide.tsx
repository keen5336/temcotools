export default function ManifestGuide({ date }: { date: string }) {
  const [year, month, day] = date.split("-");
  const selected = [month, day, year].join("/");
  return (
    <section className="tf-card" aria-label="How to load the manifest">
      <h2>Load the manifest for {selected}</h2>
      <div className="sl-guide">
        <article>
          <div className="sl-example" aria-hidden="true">
            <b>Data Filters / Filtering</b>
            <div>Schedule <strong>MDO3PLShakopee_Planning</strong></div>
            <div>Type <strong>Specific Date</strong></div>
            <div>Date <mark>{selected}</mark></div>
          </div>
          <h3>1. Check the schedule</h3>
          <p>Sign in to Route Planner and open <strong>Data Filters</strong>. Select the Shakopee planning schedule and <strong>Specific Date</strong>. Choose {selected}, then save.</p>
        </article>
        <article>
          <div className="sl-example" aria-hidden="true">
            <b>★ &nbsp; Connect Temco</b>
            <div>Actions ↗ &nbsp; · &nbsp; Sync manifest</div>
            <div>Dispatch date &nbsp; {selected}</div>
            <div className="sl-menu">Preview manifest</div>
          </div>
          <h3>2. Preview the dashboard</h3>
          <p>On the dashboard, click <strong>Connect Temco</strong> in your bookmarks bar. Open <strong>Actions</strong>, check the date and choose <strong>Preview manifest</strong>. The preview includes trucks still waiting for drivers.</p>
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
        <p>In Routes, select all drivers for the day. Right-click and choose <strong>Print Route Manifest</strong>. On the report, click <strong>Connect Temco</strong>, check the preview and choose <strong>Load Manifest to Temco</strong>.</p>
      </details>
    </section>
  );
}
