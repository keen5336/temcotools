"use client";

import JsBarcode from "jsbarcode";
import { useEffect, useRef } from "react";

function Barcode({ lpn }: { lpn: string }) {
  const svg = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const element = svg.current!;
    JsBarcode(element, lpn, {
      format: "CODE128",
      width: 2,
      height: 88,
      margin: 20,
      fontSize: 24,
      textMargin: 8,
      background: "#ffffff",
      lineColor: "#000000",
    });
    // Keep each narrow bar an integer number of screen pixels wide. Fractional
    // scaling can blur adjacent bars together on low-resolution scanners.
    const modules = element.viewBox.baseVal.width / 2;
    const resize = new ResizeObserver(([entry]) => {
      const ratio = window.devicePixelRatio || 1;
      const pixels = Math.floor((entry.contentRect.width * ratio) / modules);
      if (pixels > 0) element.style.setProperty("--code-width", (pixels * modules) / ratio + "px");
    });
    resize.observe(element.parentElement!);
    return () => resize.disconnect();
  }, [lpn]);
  return <svg ref={svg} aria-label={lpn} className="h-auto max-w-full w-[var(--code-width)] print:w-full" />;
}

export default function PutAwayBarcodes({
  rows,
  day,
  back,
}: {
  rows: { lpn: string; stagingRoute?: string }[];
  day: string;
  back: () => void;
}) {
  const preview = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (window.innerWidth < 1024) preview.current?.scrollIntoView({ block: "start" });
  }, []);
  const valid = (lpn: string) => /^[ -~]+$/.test(lpn);
  const invalid = rows.filter((row) => !valid(row.lpn));
  return (
    <div ref={preview} className="scroll-mt-16 space-y-3 print:text-black">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <h2 className="font-bold">
          Put Away · {day} · {rows.length - invalid.length} barcodes
        </h2>
        <div className="flex gap-2 print:hidden">
          <button type="button" className="btn btn-sm btn-outline" onClick={back}>
            Back to list
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={!!invalid.length}
            onClick={() => window.print()}
          >
            Print barcodes
          </button>
        </div>
      </div>
      {invalid.length > 0 && (
        <p role="alert" className="alert alert-error">
          Check the marked LPNs. Only printable ASCII can be encoded.
        </p>
      )}
      <div className="grid grid-cols-1 gap-2 bg-white p-2 text-black sm:grid-cols-2 print:grid-cols-2 print:p-0">
        {rows.map((row) => (
          <div
            key={row.lpn}
            className="flex min-w-0 break-inside-avoid flex-col items-center justify-center border border-gray-200 p-1"
          >
            {valid(row.lpn) ? (
              <Barcode lpn={row.lpn} />
            ) : (
              <strong className="break-all">Invalid LPN · {row.lpn}</strong>
            )}
            {row.stagingRoute && <strong className="text-sm">Staging · {row.stagingRoute}</strong>}
          </div>
        ))}
      </div>
    </div>
  );
}
