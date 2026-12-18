import assert from "node:assert/strict";
import test from "node:test";

const database = process.env.FINALS_TEST_DATABASE_URL;
test("one photo searches all active inventory, delivered returns and manifest aliases before deciding", { skip: !database }, async () => {
  const url = new URL(database!);
  assert.deepEqual([url.hostname, url.port, url.pathname], ["127.0.0.1", "55476", "/finals_qa"]);
  assert.ok(!process.env.TEMCO_DEV_MODE);
  process.env.DATABASE_URL = database;
  const { prisma } = await import("./db");
  const { lookupInventoryLabel } = await import("./inventory-scan");
  const rows = Array.from({ length: 25 }, (_, i) => ({
    lpn: "DTR" + String(i).padStart(9, "0"), orderNumber: "ORD" + (5550 + i),
    status: i === 24 ? "Delivered" : "Receiving", vendor: "Fixture",
    serialNumber: i === 24 ? "TD255705" : i < 2 ? "DUPE123" : "",
    trackingNumber: "AGSH000101", receivedDate: "", sku: "MODEL123", description: "Washer",
    asnOnly: i === 3, asnOpen: false,
    asn: { sscc: "SSCC1234" + i, serialNumber: "OTHER1234" + i },
  }));
  const id = "inventory-scan-fixture";
  try {
    await prisma.wmsInventoryItem.createMany({ data: rows });
    await prisma.routeManifestSnapshot.create({ data: {
      id, manifestDate: "2000-02-25", revision: 1, contentHash: id, routeCount: 1,
      stopCount: 1, itemCount: 1, physicalCount: 1, serviceCount: 0, routesJson: [],
      items: { create: { rowIndex: 1, routeCode: "R", stopNumber: 1, stopType: "delivery", serviceType: "test",
        customerOrderNumber: rows[24].orderNumber, msnNumber: "AUSH000099", clientName: "", address: "",
        sku: "RETAIL001", description: "MODEL123 Washer", qty: 1, itemKey: id } },
    } });
    const many = await lookupInventoryLabel(["AGSH000101", "MODEL123"]);
    assert.equal(many.choices.length, 24);
    assert.equal(many.board, undefined);
    assert.equal((await lookupInventoryLabel(["DUPE123X"])).choices.length, 2);
    for (const identifier of ["AUSH000099", "TD 255-705G", "SSCC123424", "OTHER123424", rows[24].lpn, rows[24].orderNumber]) {
      const result = await lookupInventoryLabel(["MODEL123", "NOTFOUND789", identifier, identifier]);
      assert.deepEqual(result.choices.map(c => c.id), [rows[24].lpn]);
      assert.equal(result.board?.items[0]?.status, "Delivered");
      assert.equal(result.board?.items[0]?.ignoredSerialSuffix, identifier.endsWith("G") ? "G" : undefined);
    }
    assert.deepEqual((await lookupInventoryLabel(["UNKNOWN123", rows[3].lpn])).choices, []);
    assert.equal((await lookupInventoryLabel([rows[0].lpn, "TD255705"])).choices.length, 2);
  } finally {
    await prisma.routeManifestSnapshot.deleteMany({ where: { id } });
    await prisma.wmsInventoryItem.deleteMany({ where: { lpn: { in: rows.map(r => r.lpn) }, vendor: "Fixture" } });
    await prisma.$disconnect();
  }
});
