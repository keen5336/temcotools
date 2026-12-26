// Dev Copy has no managed Route Planner program. Keep its report reader
// aligned with the managed print importer, without installing any XHR hooks.
function cleanManifestText(s) {
  return String(s || "").replace(/\s+/g, " ").trim();
}

export function scrapeRouteManifest(doc) {
  const tables = Array.from(doc.querySelectorAll("table.BIG-TABLES"));
  const routes = [];
  let manifestDate = "";

  for (let i = 0; i < tables.length; i++) {
    const tbl = tables[i];
    const infoLabels = tbl.querySelectorAll("td.LOG-INFOTEXT");
    if (!infoLabels.length) continue;

    const headerMap = {};
    for (const labelTd of infoLabels) {
      const key = cleanManifestText(labelTd.textContent).replace(/:$/, "");
      const valTd = labelTd.nextElementSibling;
      if (key && valTd) headerMap[key] = cleanManifestText(valTd.textContent);
    }
    if (!headerMap["DATE"] && !headerMap["Route"]) continue;

    if (!manifestDate && headerMap["DATE"]) manifestDate = headerMap["DATE"];

    const rawRoute = headerMap["Route"] || "";
    const routeParts = rawRoute.split(/\s+-\s+/);
    const routeId = routeParts.length >= 2 ? cleanManifestText(routeParts[0]) : "";
    const resourceKey = routeParts.length >= 2 ? cleanManifestText(routeParts.slice(1).join(" - ")) : rawRoute;
    const driverName = headerMap["Driver Name"] || "";

    // Find the immediately following detail table (the BIG-TABLES with a thead)
    let detailTable = null;
    for (let j = i + 1; j < tables.length; j++) {
      const candidate = tables[j];
      if (candidate.querySelector("td.LOG-INFOTEXT")) break;
      if (candidate.querySelector("thead") || candidate.querySelector("tr[name='rowStop']")) {
        detailTable = candidate;
        i = j;
        break;
      }
    }

    const stops = [];
    if (detailTable) {
      const tbody = detailTable.tBodies?.[0] || detailTable.querySelector("tbody");
      const outerRows = tbody ? Array.from(tbody.children).filter((el) => el.tagName === "TR" && el.getAttribute("name") === "rowStop") : [];
      for (const row of outerRows) {
        const cells = Array.from(row.children).filter((el) => el.tagName === "TD");
        if (cells.length < 7) continue;

        const stopNumber = parseInt(cleanManifestText(cells[0].textContent), 10);
        const fields = {};
        const detailRows = cells[1].querySelectorAll("tr");
        for (const dr of detailRows) {
          const tds = dr.querySelectorAll("td.HZ-DETAIL-DATA");
          if (tds.length >= 2) {
            const k = cleanManifestText(tds[0].textContent);
            const v = cleanManifestText(tds[1].textContent);
            if (k) fields[k] = v;
          }
        }

        const stopType = fields["Type"] || "";
        const stLower = stopType.toLowerCase();
        if (stLower === "initial" || stLower === "final" || stLower === "complexpickup") continue;

        const clientName = cleanManifestText(cells[2].textContent);
        const address = cleanManifestText(cells[3].textContent);

        const items = [];
        const itemRows = cells[6].querySelectorAll("tr[name='rowStop']");
        for (const ir of itemRows) {
          const itds = ir.querySelectorAll("td.DETAIL-DATA");
          if (itds.length >= 3) {
            const qty = Math.max(1, parseInt(cleanManifestText(itds[0].textContent), 10) || 1);
            const sku = cleanManifestText(itds[1].textContent);
            const description = cleanManifestText(itds[2].textContent);
            if (sku) items.push({ qty, sku, description });
          }
        }

        stops.push({
          stopNumber: Number.isFinite(stopNumber) ? stopNumber : 0,
          stopType: stopType || "Dropoff",
          serviceType: fields["Service Type"] || "",
          orderKey: fields["OrderKey #"] || null,
          customerOrderNumber: fields["Customer Order #"] || "",
          dwoNumber: fields["DWO #"] || null,
          msnNumber: fields["MSN #"] || null,
          clientName,
          address,
          eta: fields["ETA"] || null,
          etd: fields["ETD"] || null,
          items,
        });
      }
    }

    if (stops.length > 0) {
      routes.push({
        routeId: routeId || null,
        resourceKey: resourceKey || null,
        driverName: driverName || null,
        carrier: headerMap["Carrier"] || null,
        totalDistance: headerMap["Total Distance (kms)"] || null,
        totalElapsedTime: headerMap["Total Elapsed Time (hours)"] || null,
        leaveTime: headerMap["Time Leaving Store/DC"] || null,
        returnTime: headerMap["Time Returning to Store/DC"] || null,
        stops,
      });
    }
  }

  return {
    manifestDate,
    sourceLabel: "Route Planner",
    routes,
  };
}
