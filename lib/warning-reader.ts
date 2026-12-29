// Browser only. Read just the labeled fields before any incident narrative.
export function warningFields(text: string, employeeCode: string) {
  const line = text.replace(/\s+/g, " ").toUpperCase();
  const code = /EMPLOYEE NAME\s*&\s*CODE\s*\*?\s*:\s*\(([A-Z0-9_-]+)\)/.exec(line)?.[1];
  if (code && code !== employeeCode.toUpperCase()) throw Error("Employee code mismatch");
  const match =
    /\bDISCIPLINE TYPE\s*(?:\(TERMS ONLY ON PAF\))?[\s*:]*([A-Z0-9 &/(),.-]{2,80}?)\s+AREA\b[\s*:]*([A-Z0-9 &/(),.-]{2,80}?)\s+(?:WHICH COMPANY POLICY|DATE OF (?:INSTANCE|OCCURRENCE)|DETAILS\b)/.exec(
      line,
    );
  if (!match) return null;
  return { warningType: match[1].trim(), category: match[2].trim(), verifiedCode: !!code };
}

type PdfPage = {
  getTextContent(): Promise<{ items: { str?: string }[] }>;
  getViewport(options: { scale: number }): { width: number; height: number };
  render(options: object): { promise: Promise<void> };
};
type PDF = {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(options: object): {
    destroy(): Promise<void>;
    promise: Promise<{ numPages: number; getPage(i: number): Promise<PdfPage> }>;
  };
};
type Ocr = {
  recognize(canvas: HTMLCanvasElement): Promise<{ data: { text: string } }>;
  terminate(): Promise<void>;
};

async function moduleAt(path: string) {
  return import(/* webpackIgnore: true */ /* turbopackIgnore: true */ path);
}

async function localOcr() {
  const { createWorker } = await moduleAt("/label-reader/tesseract.mjs");
  const base = location.origin + "/label-reader/tesseract/";
  return createWorker("eng", 1, {
    workerBlobURL: false,
    workerPath: base + "worker.min.js",
    corePath: base + "core/",
    langPath: base + "lang",
    cacheMethod: "none",
  }) as Promise<Ocr>;
}

export async function readWarning(pdf: ArrayBuffer, employeeCode: string) {
  const reader: PDF = await moduleAt("/warning-reader/pdf.min.mjs");
  reader.GlobalWorkerOptions.workerSrc = "/warning-reader/pdf.worker.min.mjs";
  const task = reader.getDocument({
    data: pdf,
    enableXfa: false,
    isEvalSupported: false,
    useSystemFonts: true,
    verbosity: 0,
    maxImageSize: 16000000,
    useWorkerFetch: false,
  });
  let worker: Ocr | undefined;
  try {
    const doc = await task.promise;
    const pages = [];
    let text = "";
    for (let i = 1; i <= Math.min(doc.numPages, 3); i++) {
      const page = await doc.getPage(i);
      pages.push(page);
      text += " " + (await page.getTextContent()).items.map((item) => item.str).join(" ");
      const fields = warningFields(text, employeeCode);
      if (fields) return fields;
    }
    worker = await localOcr();
    text = "";
    for (const page of pages) {
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(3, 2700 / Math.max(size.width, size.height)) });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvas, viewport }).promise;
      text += " " + (await worker.recognize(canvas)).data.text;
      canvas.width = canvas.height = 0;
      const fields = warningFields(text, employeeCode);
      if (fields) return fields;
    }
    return null;
  } finally {
    await task.destroy();
    await worker?.terminate();
  }
}

export async function warningKey(code: string, documentId: string) {
  const data = new TextEncoder().encode("paycom-warning/" + code + "/" + documentId);
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
