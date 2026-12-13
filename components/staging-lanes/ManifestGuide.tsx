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
            <b>Routes · All drivers selected</b>
            <div className="sl-selected">✓ &nbsp; Driver · SH01</div>
            <div className="sl-selected">✓ &nbsp; Driver · SH02</div>
            <div className="sl-menu">Print Route Manifest</div>
          </div>
          <h3>2. Open the report</h3>
          <p>In <strong>Routes</strong>, select all drivers for the day. Right-click the selection and choose <strong>Print Route Manifest</strong>. Leave the report open.</p>
        </article>
        <article>
          <div className="sl-example" aria-hidden="true">
            <b>★ &nbsp; Connect Temco</b>
            <div>Route Manifest &nbsp; · &nbsp; {selected}</div>
            <div className="sl-menu">Load Manifest to Temco</div>
            <div>✓ &nbsp; Saved</div>
          </div>
          <h3>3. Send it to Temco</h3>
          <p>On the report, click <strong>Connect Temco</strong> in your bookmarks bar. Choose <strong>Load Manifest to Temco</strong>. Once saved or confirmed unchanged, return here and check again.</p>
        </article>
      </div>
    </section>
  );
}
