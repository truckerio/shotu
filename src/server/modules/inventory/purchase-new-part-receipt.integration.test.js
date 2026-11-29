import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { closePool, query } from "../../db/pool.js";
import { readPurchaseOrderForReceipt } from "../../db/repositories/inventory-purchasing.repo.js";
import { postLocalInventoryReceipt } from "../../db/repositories/local-inventory.repo.js";
import { receivePurchaseOrder, savePurchase } from "./inventory-purchasing.service.js";

const enabled = process.env.RUN_DIRECT_RECEIPT_INTEGRATION === "1";
after(async () => { if (enabled) await closePool(); });

async function fixture() {
  const companyId = randomUUID(), locationId = randomUUID(), actorId = randomUUID(), supplierId = randomUUID();
  await query("insert into companies(id,slug,name) values($1,$2,'QA new purchase parts')", [companyId, `new-parts-${companyId}`]);
  await query("insert into locations(id,company_id,name) values($1,$2,'QA new parts shop')", [locationId, companyId]);
  await query("insert into user_profiles(id,display_name) values($1,'QA new parts office')", [actorId]);
  await query("insert into inventory_suppliers(id,company_id,name) values($1,$2,'QA new parts supplier')", [supplierId, companyId]);
  const context = { actor: { id: actorId, role: "office" }, companyIds: new Set([companyId]), locationIds: new Set([locationId]) };
  const created = await savePurchase({ action: "create", locationId, supplierId, currency: "USD", notes: "", expectedDeliveryDate: null,
    placeOrder: false, idempotencyKey: randomUUID(), lines: [
      { partNumber: "NEW-BRAKE", description: "New brake", uomCode: "ea", trackingMode: "quantity", quantity: 2, unitPrice: "20" },
      { partNumber: "NEW-FLUID", description: "New fluid", uomCode: "gal", trackingMode: "measured_bulk", quantity: 2.5, unitPrice: "10" },
    ] }, context);
  await query("update inventory_purchase_orders set status='ordered' where id=$1", [created.order.id]);
  return { companyId, locationId, actorId, context, order: created.order };
}

function receipt(f) {
  return { locationId: f.locationId, expectedVersion: f.order.version, idempotencyKey: randomUUID(), reference: "QA partial new parts",
    lines: f.order.lines.map(line => ({ purchaseLineId: line.id, acceptedQuantity: line.uom_code === "ea" ? 1 : 1.25,
      heldQuantity: 0, rejectedQuantity: 0, notReceivedQuantity: 0, outcome: "accepted", notes: "", holdLocation: "", serialNumbers: [] })) };
}

test("new purchase parts are cataloged once at partial receipt with their saved tracking, UOM and batch costs", { skip: !enabled }, async () => {
  const f = await fixture();
  assert.equal((await query("select count(*)::int n from parts_catalog where company_id=$1", [f.companyId])).rows[0].n, 0);
  const input = receipt(f);
  const result = await receivePurchaseOrder(f.order.id, input, f.context);
  assert.equal(result.recorded, true);
  const replay = await receivePurchaseOrder(f.order.id, input, f.context);
  assert.equal(replay.replayed, true);
  const rows = (await query(`select p.part_number,p.tracking_mode,p.uom_code,i.quantity_on_hand,
      layer.quantity_on_hand cost_quantity,layer.unit_cost,line.catalog_part_id=p.id linked
    from parts_catalog p join inventory_items i on i.company_id=p.company_id and i.catalog_part_id=p.id
    join inventory_aggregate_cost_layers layer on layer.company_id=p.company_id and layer.catalog_part_id=p.id
    join inventory_purchase_lines line on line.company_id=p.company_id and line.catalog_part_id=p.id
    where p.company_id=$1 order by p.part_number`, [f.companyId])).rows;
  assert.deepEqual(rows, [
    { part_number: "NEW-BRAKE", tracking_mode: "quantity", uom_code: "ea", quantity_on_hand: "1.000", cost_quantity: "1.000", unit_cost: "20.0000", linked: true },
    { part_number: "NEW-FLUID", tracking_mode: "measured_bulk", uom_code: "gal", quantity_on_hand: "1.250", cost_quantity: "1.250", unit_cost: "10.0000", linked: true },
  ]);
  const order = await readPurchaseOrderForReceipt({ companyIds: [f.companyId], locationIds: [f.locationId], locationId: f.locationId, orderId: f.order.id });
  f.order = order;
  await receivePurchaseOrder(order.id, receipt(f), f.context);
  assert.equal((await query("select count(*)::int n from parts_catalog where company_id=$1", [f.companyId])).rows[0].n, 2);
  assert.equal((await query("select status from inventory_purchase_orders where id=$1", [order.id])).rows[0].status, "received");
});

test("stale new-part receipt rolls back catalog creation and all stock", { skip: !enabled }, async () => {
  const f = await fixture();
  await assert.rejects(receivePurchaseOrder(f.order.id, receipt(f), f.context, {
    readPurchaseOrder: async input => {
      const order = await readPurchaseOrderForReceipt(input);
      await query("update inventory_purchase_orders set version=version+1 where id=$1", [f.order.id]);
      return order;
    },
  }), error => error.code === "INVENTORY_PURCHASE_RECEIPT_CONFLICT");
  assert.equal((await query("select count(*)::int n from parts_catalog where company_id=$1", [f.companyId])).rows[0].n, 0);
  assert.equal((await query("select count(*)::int n from inventory_receipts where company_id=$1", [f.companyId])).rows[0].n, 0);
});

test("purchase receipt retries retain prior hash compatibility and reject changed quantities", { skip: !enabled }, async () => {
  const f = await fixture();
  for (const line of f.order.lines) {
    const id = randomUUID();
    await query(`insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode)
      values($1,$2,$3,$4,$4,$5,$6)`, [id, f.companyId, line.part_number.replaceAll("-", ""), line.part_number, line.uom_code, line.tracking_mode]);
    await query("update inventory_purchase_lines set catalog_part_id=$2 where id=$1", [line.id, id]);
  }
  const input = receipt(f);
  await receivePurchaseOrder(f.order.id, input, f.context, {
    postReceipt: args => postLocalInventoryReceipt({ ...args, requestHash: args.legacyRequestHash }),
  });
  assert.equal((await receivePurchaseOrder(f.order.id, input, f.context)).replayed, true);
  await assert.rejects(receivePurchaseOrder(f.order.id, { ...input, reference: "Changed command" }, f.context),
    error => error.code === "INVENTORY_PURCHASE_RECEIPT_CONFLICT");
  assert.equal((await query("select count(*)::int n from inventory_receipts where company_id=$1", [f.companyId])).rows[0].n, 1);
});

test("a new purchase line cannot change an existing same-number catalog tracking mode", { skip: !enabled }, async () => {
  const f = await fixture();
  await query(`insert into parts_catalog(company_id,normalized_part_number,part_number,description,uom_code,tracking_mode)
    values($1,'NEWBRAKE','NEW-BRAKE','Existing serialized brake','ea','serialized')`, [f.companyId]);
  await assert.rejects(receivePurchaseOrder(f.order.id, receipt(f), f.context),
    error => error.code === "INVENTORY_PURCHASE_RECEIPT_CONFLICT");
  assert.equal((await query("select tracking_mode from parts_catalog where company_id=$1", [f.companyId])).rows[0].tracking_mode, "serialized");
  assert.equal((await query("select count(*)::int n from inventory_receipts where company_id=$1", [f.companyId])).rows[0].n, 0);
});
