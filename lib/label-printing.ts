import type { OperatorPrinter } from "@/components/labels/useLabelConfiguration";

export function labelRelayUrl() {
  const url = new URL("/api/label-relay/ws", window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  if (process.env.NODE_ENV === "development") url.port = "3002";
  return url.href;
}

// Port 9100 accepts a stream of ZPL but may never return HTTP headers.
// Bound outstanding browser requests. The relay already serializes job starts.
const outstanding = new Set<Promise<void>>();
export async function sendLabelDirect(printer: OperatorPrinter, zpl: string,
  onResult?: (message: string, ok: boolean) => void, connected = () => true) {
  const raw = new URL(printer.endpoint).port === "9100";
  while (outstanding.size >= 4) await Promise.race(outstanding);
  if (!connected()) throw Error("Relay disconnected before submission.");
  const started = Date.now();
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 5000);
  const request = fetch(printer.endpoint, {
    method: "POST", headers: { "Content-Type": printer.contentType }, body: zpl,
    mode: "no-cors", cache: "no-store", credentials: "omit", signal: controller.signal,
  }).then(() => true, () => false);
  let released = false;
  const completion = request.then(ok => {
    window.clearTimeout(timeout);
    outstanding.delete(completion);
    if (released && onResult) {
      const elapsed = Date.now() - started;
      const timedOut = controller.signal.aborted;
      onResult((ok ? "Request completed" : timedOut ? "Submitted · no HTTP reply" : "Check printer · network error") +
        " · " + elapsed + " ms", ok || timedOut);
    }
  });
  outstanding.add(completion);
  // Catch immediate browser rejections. Leave the actual request alive after
  // handoff. Never retry a write whose bytes may have reached the printer.
  const result = raw ? await Promise.race([request, new Promise<null>(resolve =>
    window.setTimeout(() => resolve(null), 150))]) : await request;
  released = true;
  if (result === false) throw Error("Check printer before reprinting. The request may have reached it.");
}

export function sendLabel(printer: OperatorPrinter, zpl: string, relay: boolean): Promise<string> {
  if (!relay) return sendLabelDirect(printer, zpl).then(() => "Label submitted to printer.");
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(labelRelayUrl());
    const requestId = crypto.randomUUID();
    let submitted = false;
    const finish = (error?: string, relayName?: string) => {
      window.clearTimeout(timeout);
      socket.onclose = null;
      socket.onerror = null;
      socket.onmessage = null;
      socket.close();
      if (error) reject(new Error(error));
      else resolve(`Label submitted by ${relayName || "relay laptop"}.`);
    };
    const connectionError = () => finish(submitted
      ? "Relay delivery could not be confirmed. Check the printer before printing again; the label may have been sent."
      : "Could not connect to label relay. Check your connection and sign in again if needed.");
    const timeout = window.setTimeout(connectionError, 65000);
    socket.onerror = connectionError;
    socket.onclose = connectionError;
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.type === "heartbeat") socket.send(JSON.stringify({ type: "heartbeat" }));
      if (message.type === "hello" && !submitted) {
        submitted = true;
        socket.send(JSON.stringify({ type: "print", requestId, printerId: printer.id, zpl }));
      }
      if (message.type === "result" && message.requestId === requestId) finish(message.ok ? undefined : message.error, message.relayName);
      if (message.type === "error") finish(message.error);
    };
  });
}
