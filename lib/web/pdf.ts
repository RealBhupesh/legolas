import { Worker } from "node:worker_threads";
import { BOUNDS } from "../config";

/**
 * Text of a PDF, from its first pages. Runs in its own thread with a memory cap and a time limit,
 * because the file comes from someone else. Null when it can't be read; empty when it is only scans.
 */
const CODE = `
const { parentPort, workerData } = require("node:worker_threads");
import("unpdf").then(async ({ getDocumentProxy }) => {
  const pdf = await getDocumentProxy(workerData.bytes, { verbosity: 0 });
  let text = "";
  for (let i = 1; i <= Math.min(pdf.numPages, workerData.pages) && text.length < workerData.chars; i++) {
    const { items } = await (await pdf.getPage(i)).getTextContent();
    let y = null;
    for (const it of items) {
      if (typeof it.str !== "string") continue;
      if (y !== null && Math.abs(it.transform[5] - y) > 2 && !text.endsWith("\\n")) text += "\\n";
      text += it.str + (it.hasEOL ? "\\n" : "");
      if (it.str) y = it.transform[5];
    }
    text += "\\n";
  }
  parentPort.postMessage(text.slice(0, workerData.chars));
}).catch(() => parentPort.postMessage(null));`;

export function pdfText(bytes: Uint8Array, timeoutMs = 20_000): Promise<string | null> {
  return new Promise((resolve) => {
    const worker = new Worker(CODE, { eval: true, workerData: { bytes, pages: BOUNDS.pdfPages, chars: BOUNDS.pageTextChars }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    const done = (text: string | null) => {
      clearTimeout(timer);
      void worker.terminate();
      resolve(text === null ? null : text.split("\n").map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim()).filter(Boolean).join("\n"));
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    worker.once("message", done);
    worker.once("error", () => done(null));
    worker.once("exit", () => done(null));
  });
}
