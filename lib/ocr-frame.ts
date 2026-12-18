import { labelTokens } from "./scan-match";

// Shared by the camera encoder and the authenticated endpoint.
export const OCR_FRAME_EDGE = 1280;
export const OCR_FRAME_BYTES = 256 * 1024;
export type OcrMode = "local" | "remote";
// Tesseract page segmentation modes shared by the browser and native engine.
// Single line, aligned rows, or sparse text on an unstructured label.
export const pageMode = (singleLine: boolean, aligned: boolean) => singleLine ? "7" : aligned ? "6" : "11";

// A count mismatch is a reason to read the pixels again, never to change a
// character by guessing. Only return extra IDs actually read on the second pass.
export async function checkRead(text: string, counts: number[], retry: (original: boolean) => Promise<string>) {
  const ids = labelTokens(text);
  if (!ids.length) return (await retry(true)) || text;
  const missing = counts.filter(n => !ids.some(id => id.length === n));
  if (!missing.length || !ids.some(id => /\d.*\d/.test(id) && !counts.includes(id.length))) return text;
  const alternate = labelTokens(await retry(false));
  const extra = alternate.filter(v => missing.includes(v.length));
  return [...extra, text].join("\n");
}
