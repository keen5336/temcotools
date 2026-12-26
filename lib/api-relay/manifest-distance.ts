// Sent as plain JavaScript to the signed-in Route Planner tab. Some print
// layouts change the distance unit or omit the LOG-INFOTEXT class.
export const distanceExpression = String.raw`(() => {
  const labels = Array.from(tbl.querySelectorAll("td")).filter(cell => !cell.querySelector("table"));
  for (const cell of labels) {
    const key = cleanManifestText(cell.textContent).replace(/[\s:().]/g, "").toLowerCase();
    if (!/^totaldistance(kms?|kilomet(er|re)s?|mi|miles?)?$/.test(key)) continue;
    const value = cleanManifestText(cell.nextElementSibling?.textContent || "");
    if (/^[\d,.]+$/.test(value) && key.startsWith("totaldistancemi")) return value + " mi";
    if (value) return value;
  }
  return null;
})()`;

export function adaptPlannerDistance(program: string) {
  return program.replace('headerMap["Total Distance (kms)"] || null',
    'headerMap["Total Distance (kms)"] || ' + distanceExpression);
}
