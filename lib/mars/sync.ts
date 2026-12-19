import { Readable } from "node:stream";
import JSZip from "jszip";
import { parseMarsWorkbook, MarsImportValidationError } from "./import";

export type MarsSnapshot = {
  at: string;
  batchId: string;
  rows: MarsReturn[];
};
export type MarsReturn = {
  requestNumber: string;
  orderNumber: string;
  msNumber: string;
  modelNumber: string;
  serialNumber: string;
  returnStatus: string;
  reasonCode: string;
  vendorRaNumber: string;
  requested: string;
};

// Bound both levels of the download before handing the workbook to ExcelJS.
async function unpack(file: JSZip.JSZipObject, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of new Readable().wrap(file.nodeStream())) {
    size += chunk.length;
    if (size > limit) throw new Error("Export too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readMarsExport(body: string) {
  try {
    const bytes = Buffer.from(body, "base64");
    if (!bytes.length || bytes.length > 4 * 1024 * 1024 || bytes.toString("base64") !== body)
      throw new Error("Invalid MARS download");
    const zip = await JSZip.loadAsync(bytes);
    const files = Object.values(zip.files).filter((f) => !f.dir);
    if (files.length !== 1 || !/^[^/\\]+\.xlsx$/i.test(files[0].name)) throw new Error("Unexpected archive");
    const book = await unpack(files[0], 8 * 1024 * 1024);
    const xlsx = await JSZip.loadAsync(book);
    let remaining = 48 * 1024 * 1024;
    for (const entry of Object.values(xlsx.files)) {
      if (!entry.dir) remaining -= (await unpack(entry, remaining)).length;
    }
    const parsed = await parseMarsWorkbook(
      book.buffer.slice(book.byteOffset, book.byteOffset + book.byteLength),
    );
    if (
      !parsed.rows.length ||
      parsed.skippedCount ||
      parsed.warnings.length ||
      parsed.rows.some((r) => r.deliveryAgent !== "5288" || !r.returnStatus || !r.dateRequested) ||
      !parsed.rows.some((r) => r.orderNumber && r.msNumber && r.modelNumber && r.serialNumber)
    )
      throw new MarsImportValidationError(
        "Incomplete MARS export or wrong delivery agent. Check Shakopee 5288 and resume.",
      );
    const rows: MarsReturn[] = parsed.rows.map((r) => ({
      requestNumber: r.requestNumber,
      orderNumber: r.orderNumber ?? "",
      msNumber: r.msNumber ?? "",
      modelNumber: r.modelNumber ?? "",
      serialNumber: r.serialNumber ?? "",
      returnStatus: r.returnStatus!,
      reasonCode: r.reasonCode ?? "",
      vendorRaNumber: r.vendorRaNumber ?? "",
      requested: r.dateRequested!.toISOString().slice(0, 10),
    }));
    return { parsed, rows, filename: files[0].name };
  } catch (e) {
    if (e instanceof MarsImportValidationError) throw e;
    throw new Error("Could not read the MARS ZIP. Check your MARS access and resume.");
  }
}
