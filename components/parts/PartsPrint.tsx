import { useEffect, useRef } from "react";
import JsBarcode from "jsbarcode";
import { partsCatalog } from "@/lib/parts-core";
import type { PartsBoard } from "@/lib/parts";

function Barcode({ sku }: { sku: string }) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    JsBarcode(ref.current!, sku, { format: "CODE128", width: 2, height: 56, margin: 12, fontSize: 17 });
  }, [sku]);
  return <svg ref={ref} className="max-w-full mx-auto" aria-label={"SKU " + sku}/>;
}

export default function PartsPrint({ board, mode }: { board: PartsBoard; mode: "routes" | "shelves" }) {
  return <div className="hidden print:block text-black bg-white">
    <div className={mode === "shelves" ? "grid grid-cols-2" : "hidden"}>
      {partsCatalog.map(p => <div key={p.code} className="p-4 text-center border border-dashed break-inside-avoid">
        <h2 className="font-bold text-4xl">{p.code}</h2><p>{p.name}</p><Barcode sku={p.sku}/>
      </div>)}
    </div>
    {mode === "routes" && board.bins.map(b => <section className="break-after-page last:break-after-auto" key={b.route}>
      <p>Dispatch {board.dispatchDate} · {board.title} · Manifest revision {board.manifestRevision}</p>
      <h2 className="font-bold text-6xl my-4">{b.route} · {b.lane || "No lane"}</h2>
      <p className="text-2xl mb-5">{b.driver}</p>
      {board.warnings.length > 0 && <p>Check excluded codes · {board.warnings.join(", ")}</p>}
      <table className="w-full text-left"><thead><tr><th>Code</th><th>Part</th><th>Need</th><th>Packed</th></tr></thead>
        <tbody>{b.lines.map(l => <tr key={l.code} className="border-b break-inside-avoid">
          <th className="py-2">{l.code}</th><td>{l.name}</td><td>{l.expected || "Remove"}</td>
          <td>{l.confirmation ? l.confirmation.placed + (l.confirmation.placed < l.expected ? " · Short" : " ✓") : "□"}</td>
        </tr>)}</tbody></table>
    </section>)}
  </div>;
}
