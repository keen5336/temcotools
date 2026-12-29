// A dedicated browser channel to the TemcoTools review window. Never put documents,
// file links or employees on the Temco broker or accept a caller-supplied URL.
const paycomSite = "https://www.paycomonline.net";
class WarningReportError extends Error {}
class WarningSessionError extends WarningReportError {}

export function warningDocuments(data, code) {
  if (data?.success !== true || !Array.isArray(data.docRows) || data.docCounts !== data.docRows.length)
    throw new WarningReportError("Paycom returned an incomplete document list.");
  const documents = new Map();
  for (const row of data.docRows) {
    if (row.docName?.trim().toLowerCase() !== "employee warning") continue;
    const id = String(row.docId);
    if (documents.has(id) || !/^\d{1,16}$/.test(id))
      throw new WarningReportError("Duplicate or invalid document identifiers.");
    let url;
    try {
      url = new URL(row.viewDocumentUrlInfo.url, paycomSite);
    } catch {
      /* unavailable */
    }
    const q = url?.searchParams;
    const valid =
      row.fileExtension?.toLowerCase() === "pdf" &&
      url?.origin === paycomSite &&
      !url.username &&
      !url.password &&
      !url.hash &&
      url.pathname === "/v4/cl/web.php/Doc/Download/index" &&
      q.size === 7 &&
      q.get("eecode") === code &&
      q.get("docid") === id &&
      q.get("form15") === "1" &&
      q.get("srctype") === "1" &&
      q.get("fromForm15Dir") === "-1" &&
      /^\d+$/.test(q.get("folderid")) &&
      !!q.get("fhsh");
    // Signed download URLs rotate independently of the document itself.
    const version = String(row.docVersion ?? "").trim();
    const modified = String(row.lastModifiedTime ?? "")
      .trim()
      .replace(/\s+/g, " ");
    const stamp = /^\d+$/.test(version) && /\d{4}/.test(modified) ? JSON.stringify([version, modified]) : null;
    documents.set(id, { url: valid ? url.href : null, stamp, modified: stamp ? modified : undefined });
  }
  return documents;
}

export function mountPaycomWarnings({ config, actions, actualPage, reply }) {
  let child,
    port,
    controller,
    pending,
    attempt = 0;
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.textContent = "Employee Warnings";
  trigger.style.cssText = "width:100%;margin-top:8px;padding:8px;cursor:pointer";
  actions.append(trigger);
  function reset() {
    controller?.abort();
    pending?.finish(false);
    port?.postMessage({ type: "disconnected" });
    port?.close();
    port = child = undefined;
  }
  trigger.onclick = () => {
    actualPage();
    if (child && !child.closed) {
      child.focus();
      return;
    }
    reset();
    child = window.open(config.temcoOrigin + "/admin/employee-warnings#paycom", "_blank");
    if (!child) alert("Allow the Employee Warnings window and try again.");
  };
  function connect(event) {
    if (
      !child ||
      event.source !== child ||
      event.origin !== config.temcoOrigin ||
      event.data?.type !== "temco-warnings-ready" ||
      !event.ports[0]
    )
      return;
    controller?.abort();
    pending?.finish(false);
    port?.close();
    port = event.ports[0];
    controller = new AbortController();
    const { signal } = controller,
      channel = port;
    let people = [],
      docs = new Map(),
      selected,
      busy = false;
    const access = async () => {
      actualPage();
      const ok = await new Promise((resolve) => {
        const id = --attempt;
        const timeout = setTimeout(() => finish(false), 10000);
        function finish(ok) {
          clearTimeout(timeout);
          pending = undefined;
          resolve(ok);
        }
        pending = { id, finish };
        reply({ type: "points-check", id });
      });
      if (!ok) throw new WarningSessionError("Reconnect Paycom with a Driver Manager or administrator account.");
      signal.throwIfAborted();
    };
    const get = async (url, accept) => {
      actualPage();
      const response = await fetch(url, {
        method: "GET",
        credentials: "same-origin",
        mode: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { Accept: accept },
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      });
      if ([401, 429].includes(response.status))
        throw new WarningSessionError("Paycom session expired or request limit reached. Try again later.");
      if (!response.ok) throw new WarningReportError("Paycom refused the request. Check document access.");
      return response;
    };
    channel.onmessage = async ({ data }) => {
      if (busy || signal.aborted) return;
      busy = true;
      try {
        if (data.type === "roster") {
          await access();
          const { roster } = await paycomEmployees({ leave: false, signal, actualPage, progress: () => {} });
          people = roster.employees.map(({ name, code }) => ({ name, code }));
          channel.postMessage({ people, terminated: roster.terminated, onLeave: roster.onLeave });
        } else if (data.type === "list") {
          await access();
          docs.clear();
          selected = people.find((e) => e.code === data.code);
          if (!selected) throw new WarningReportError("Choose an employee from Paycom.");
          async function list(take) {
            const url = new URL("/v4/cl/web.php/Doc/Api/form15/docTable", paycomSite);
            url.search = new URLSearchParams({
              eecode: selected.code,
              take: String(take),
              directoryId: "-1",
              sortId: "1",
              sortDesc: "true",
            });
            return (await get(url.href, "application/json")).json();
          }
          let result = await list(50);
          if (Number.isSafeInteger(result.docCounts) && result.docCounts > 50 && result.docCounts <= 1000)
            result = await list(result.docCounts);
          docs = warningDocuments(result, selected.code);
          channel.postMessage({
            documents: [...docs].map(([id, { stamp, modified }]) => ({ id, stamp, modified })),
          });
        } else if (data.type === "read") {
          await access();
          const url = docs.get(data.id)?.url;
          if (!url || selected?.code !== data.code)
            throw new WarningReportError("Check document type, employee and access in Paycom.");
          const response = await get(url, "application/pdf, application/octet-stream");
          const limit = 12 * 1024 * 1024;
          if (Number(response.headers.get("content-length")) > limit)
            throw new WarningReportError("PDF exceeds 12 MB.");
          const pdf = await response.arrayBuffer();
          if (pdf.byteLength > limit || new TextDecoder().decode(pdf.slice(0, 5)) !== "%PDF-")
            throw new WarningReportError("Missing or unsupported PDF.");
          channel.postMessage({ pdf }, [pdf]);
        }
      } catch (error) {
        channel.postMessage({
          fatal: error instanceof WarningSessionError || error instanceof SyntaxError,
          error:
            error instanceof WarningReportError
              ? error.message
              : "Paycom could not return this request. Check your sign-in.",
        });
      } finally {
        busy = false;
      }
    };
  }
  window.addEventListener("message", connect);
  return {
    access(message) {
      if (pending && message.id === pending.id) pending.finish(message.ok === true);
    },
    destroy() {
      reset();
      window.removeEventListener("message", connect);
      trigger.remove();
    },
  };
}
