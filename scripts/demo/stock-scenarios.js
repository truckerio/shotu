import assert from "node:assert/strict";
import { savePurchase, receivePurchaseOrder, savePurchaseApprovalSettings } from "../../src/server/modules/inventory/inventory-purchasing.service.js";
import { writeSellingPolicy } from "../../src/server/modules/inventory/inventory-selling-policy.service.js";
import { getStockTaskSnapshot, postStockTask } from "../../src/server/modules/inventory/inventory-stock-tasks.service.js";
import {
  applyPositionCount,
  recordPositionCount,
  startPositionCount,
  submitPositionCount,
} from "../../src/server/modules/inventory/inventory-positions.service.js";

import { acceptOperationalWorkorder } from "../../src/server/db/repositories/operational-workorders.repo.js";
import { commandInventoryReuse, saveInventoryReuseConfiguration } from "../../src/server/modules/inventory/inventory-reuse.service.js";
import {
  createSerializedUnitsForWorkorder, finalizeSerializedUnitForWorkorder, issueSerializedUnitForWorkorder,
} from "../../src/server/modules/inventory/inventory-unit-workorder.service.js";
import { markOfficeWorkorderDone, closeOfficeWorkorder } from "../../src/server/modules/office/office.service.js";
import { createWorkorderRuntime, patchWorkorderModule } from "../../src/server/modules/workorders/workorder-module-runtime.service.js";
import {
  previewWorkorderPartPricing, selectWorkorderPartPrice,
} from "../../src/server/modules/workorders/workorder-part-pricing.service.js";
import { selectWorkorderLaborPrice } from "../../src/server/modules/workorders/workorder-labor-pricing.service.js";

const currency = "USD";
const sellingPrices = {
  fuelFilter: "32", oilFilter: "46", airFilter: "75", oil: "16", tire: "320", brake: "125",
};
const tireSerials = ["DEMO-TIRE-001", "DEMO-TIRE-002", "DEMO-TIRE-003"];

function actorContext(f, role, locationKey = "chino") {
  const context = f.context(role, locationKey);
  assert.deepEqual([...context.companyIds], [f.companyId], "Demo stock commands require a single demo company");
  assert.equal(context.actor.id, f.actorIds[role]);
  return context;
}

const adminContext = (f, locationKey) => actorContext(f, "admin", locationKey);

async function createSupplier(f, name, label) {
  const { supplier } = await savePurchase({
    action: "supplier",
    locationId: f.locations.chino.id,
    idempotencyKey: f.id(label),
    name,
  }, adminContext(f));
  return supplier.id;
}

async function placeOrder(f, supplierId, label, notes, lines) {
  const locationId = f.locations.chino.id;
  const context = adminContext(f);
  const created = await savePurchase({
    action: "create",
    locationId,
    idempotencyKey: f.id(label),
    supplierId,
    currency,
    notes,
    placeOrder: true,
    lines: lines.map(([part, quantity, unitPrice]) => ({ catalogPartId: f.parts[part].id, quantity, unitPrice })),
  }, context);
  if (created.order.status !== "awaiting_approval") {
    assert.equal(created.order.status, "ordered");
    return created.order;
  }
  const approved = await savePurchase({
    action: "approve",
    locationId,
    orderId: created.order.id,
    expectedVersion: created.order.version,
    idempotencyKey: f.id(label + "-approve"),
  }, context);
  assert.equal(approved.order.status, "ordered");
  return approved.order;
}

async function postDelivery(f, order, expectedVersion, label, reference, items) {
  const locationId = f.locations.chino.id;
  const idempotencyKey = f.key(label);
  const input = {
    locationId,
    expectedVersion,
    idempotencyKey,
    reference,
    lines: items.map(([part, acceptedQuantity, serialNumbers]) => {
      const line = order.lines.find((entry) => entry.catalog_part_id === f.parts[part].id);
      assert.ok(line, `Missing PO line for ${part}`);
      return {
        purchaseLineId: line.id,
        targetPositionId: f.locations.chino.positionId,
        acceptedQuantity,
        outcome: "accepted",
        ...(serialNumbers ? { serialNumbers } : {}),
      };
    }),
  };

  const savedDelivery = async () => (await f.pool.query(
    `select delivery.id, delivery.order_id, delivery.location_id, delivery.status, delivery.reference,
            jsonb_object_agg(line.purchase_line_id, line.usable_quantity) as quantities
       from inventory_purchase_deliveries delivery
       join inventory_purchase_delivery_lines line
         on line.company_id=delivery.company_id and line.delivery_id=delivery.id
      where delivery.company_id=$1 and delivery.received_by=$2 and delivery.idempotency_key=$3
      group by delivery.id`,
    [f.companyId, f.actorIds.admin, idempotencyKey],
  )).rows[0];

  // A successful full receipt can leave zero remaining quantity. Discover its
  // persisted command result before resuming, since validation precedes replay.
  let delivery = await savedDelivery();
  if (!delivery) {
    await receivePurchaseOrder(order.id, input, adminContext(f));
    delivery = await savedDelivery();
  }
  assert.ok(delivery, "Demo receipt did not produce a posted delivery");
  assert.equal(delivery.order_id, order.id);
  assert.equal(delivery.location_id, locationId);
  assert.equal(delivery.reference, reference);
  assert.equal(delivery.status, "posted");
  assert.deepEqual(
    delivery.quantities,
    Object.fromEntries(input.lines.map((line) => [line.purchaseLineId, line.acceptedQuantity])),
  );
  return delivery.id;
}

export async function seedDemoPurchases(f) {
  await f.step("purchase-approval-settings", async () => {
    const locationId = f.locations.chino.id;
    const configured = (await f.pool.query(
      "select approval_limit,currency,approver_user_ids from inventory_purchase_approval_settings where company_id=$1",
      [f.companyId],
    )).rows[0];
    if (configured) {
      assert.equal(Number(configured.approval_limit), 500);
      assert.equal(configured.currency, currency);
      assert.deepEqual(configured.approver_user_ids, [f.actorIds.admin]);
    } else {
      await savePurchaseApprovalSettings({
        locationId, expectedVersion: 0, approvalLimit: "500", currency,
        approverUserIds: [f.actorIds.admin], approverRoles: [],
      }, adminContext(f));
    }
    return { configured: true };
  });
  const prices = await f.step("purchase-selling-policies", async () => {
    const saved = {};
    for (const [part, value] of Object.entries(sellingPrices)) {
      const { policy } = await writeSellingPolicy(f.parts[part].id, null, {
        method: "fixed",
        value,
        currency,
        expectedVersion: 0,
        reason: "DEMO selling price",
        idempotencyKey: f.key(`sale-price-${part}`),
      }, adminContext(f));
      saved[part] = policy.id;
    }
    return saved;
  });
  const supplierA = await f.step("purchase-supplier-a", () => createSupplier(f, "DEMO Fleet Parts Supply", "supplier-a"));
  const supplierB = await f.step("purchase-supplier-b", () => createSupplier(f, "DEMO Regional Truck Supply", "supplier-b"));
  const orderA = await f.step("purchase-order-a", () => placeOrder(f, supplierA, "purchase-a", "DEMO Chino preventive maintenance restock", [
    ["fuelFilter", 10, "18"], ["oilFilter", 12, "28"], ["airFilter", 4, "48"],
    ["oil", 20, "11.50"], ["tire", 3, "240"], ["brake", 4, "85"],
  ]));
  const deliveryA1 = await f.step("purchase-delivery-a1", () => postDelivery(f, orderA, orderA.version, "delivery-a1", "DEMO delivery A1 · partial", [
    ["fuelFilter", 6], ["oilFilter", 12], ["airFilter", 4], ["oil", 20], ["tire", 2, tireSerials.slice(0, 2)], ["brake", 4],
  ]));
  const deliveryA2 = await f.step("purchase-delivery-a2", async () => {
    const current = (await f.pool.query(
      "select version from inventory_purchase_orders where company_id=$1 and id=$2", [f.companyId, orderA.id],
    )).rows[0];
    assert.ok(current);
    return postDelivery(f, orderA, current.version, "delivery-a2", "DEMO delivery A2 · balance", [
      ["fuelFilter", 4], ["tire", 1, tireSerials.slice(2)],
    ]);
  });
  const orderB = await f.step("purchase-order-b", () => placeOrder(f, supplierB, "purchase-b", "DEMO second fuel-filter batch", [
    ["fuelFilter", 8, "22"],
  ]));
  const deliveryB = await f.step("purchase-delivery-b", () => postDelivery(f, orderB, orderB.version, "delivery-b", "DEMO delivery B1 · complete", [["fuelFilter", 8]]));
  const orderOpen = await f.step("purchase-order-open", () => placeOrder(f, supplierB, "purchase-open", "DEMO inbound order awaiting delivery", [
    ["fuelFilter", 6, "23"], ["brake", 4, "89"],
  ]));
  const tires = (await f.pool.query(
    `select unit.id, unit.serial_number
       from inventory_serialized_units unit
       join inventory_receipt_lines line on line.company_id=unit.company_id and line.id=unit.receipt_line_id
      where unit.company_id=$1 and unit.location_id=$2 and line.catalog_part_id=$3 and unit.serial_number=any($4)
      order by unit.serial_number`,
    [f.companyId, f.locations.chino.id, f.parts.tire.id, tireSerials],
  )).rows;
  assert.deepEqual(tires.map((unit) => unit.serial_number), tireSerials);
  return {
    prices,
    supplierIds: [supplierA, supplierB],
    orderIds: [orderA.id, orderB.id],
    deliveryIds: [deliveryA1, deliveryA2, deliveryB],
    openOrderId: orderOpen.id,
    tires,
    expected: {
      currency, postedTotal: 2174, postedLineCount: 9, deliveryCount: 3,
      supplierTotals: { [supplierA]: 1998, [supplierB]: 176 },
      openOrderTotal: 494,
    },
  };
}

async function savedTransferCommand(f, locationId, key) {
  const stored = (await f.pool.query(
    `select result from inventory_workflow_commands
      where company_id=$1 and location_id=$2 and actor_id=$3 and idempotency_key=$4`,
    [f.companyId, locationId, f.actorIds.admin, key],
  )).rows[0];
  return stored?.result;
}

async function transferFilters(f) {
  const { chino, pomona } = f.locations;
  const catalogPartId = f.parts.fuelFilter.id;
  const dispatched = await f.step("stock-transfer-send", async () => {
    const idempotencyKey = f.id("fuel-transfer-send");
    const saved = await savedTransferCommand(f, chino.id, idempotencyKey);
    if (saved) return saved.task;
    const context = adminContext(f);
    const snapshot = await getStockTaskSnapshot(new URLSearchParams({ locationId: chino.id, catalogPartId }), context);
    const { task } = await postStockTask({
      action: "transfer",
      locationId: chino.id,
      destinationId: pomona.id,
      catalogPartId,
      quantity: 3,
      expectedBalanceRevision: snapshot.revision,
      sourceAllocations: [{ positionId: chino.positionId, quantity: 3 }],
      holder: "DEMO shop shuttle",
      reason: "DEMO Chino to Pomona filter replenishment",
      idempotencyKey,
    }, context);
    return task;
  });
  const received = await f.step("stock-transfer-receive", async () => {
    const { task } = await postStockTask({
      action: "receive_transfer",
      locationId: pomona.id,
      taskId: dispatched.id,
      expectedVersion: dispatched.version,
      quantity: 3,
      targetPositionId: pomona.positionId,
      holder: "DEMO Pomona parts desk",
      reason: "DEMO shuttle delivery received at Pomona",
      idempotencyKey: f.id("fuel-transfer-receive"),
    }, adminContext(f, "pomona"));
    return task;
  });
  return received.id;
}

async function countFilters(f) {
  const { id, positionId } = f.locations.pomona;
  const context = adminContext(f, "pomona");
  const { count } = await startPositionCount(id, {
    positionId, idempotencyKey: f.key("pomona-fuel-count-start"),
  }, context);
  const line = count.lines.find((entry) => entry.partId === f.parts.fuelFilter.id);
  assert.ok(line, "The Pomona count must include the transferred filters");
  assert.equal(line.expectedQuantity, 3);
  const observed = await recordPositionCount(count.id, line.id, {
    expectedVersion: line.version,
    observedQuantity: 2,
    idempotencyKey: f.key("pomona-fuel-count-observe"),
  }, context);
  const submitted = await submitPositionCount(count.id, {
    expectedVersion: observed.count.version,
    idempotencyKey: f.key("pomona-fuel-count-submit"),
  }, context);
  const applied = await applyPositionCount(count.id, {
    expectedVersion: submitted.count.version,
    idempotencyKey: f.key("pomona-fuel-count-apply"),
  }, context);
  assert.equal(applied.count.status, "applied");
  return applied.count.id;
}

async function tireWorkorder(f, asset, concern) {
  const locationId = f.locations.chino.id;
  const existing = (await f.pool.query(
    `select id,status from operational_workorders
      where company_id=$1 and location_id=$2 and asset_id=$3 and concern=$4 and created_by_user_id=$5`,
    [f.companyId, locationId, asset.id, concern, f.actorIds.admin],
  )).rows;
  assert.ok(existing.length <= 1);
  const workorder = existing[0] ?? await createWorkorderRuntime(adminContext(f), {
    companyId: f.companyId,
    locationId,
    assetId: asset.id,
    concern,
    authorizationClassification: "internal_fleet",
    authorizationExceptionReason: "Synthetic DEMO stock and service scenario",
    formData: { unitNo: asset.unitNo, parts: [] },
  });
  if (workorder.status === "open") {
    const mechanic = actorContext(f, "mechanic");
    assert.ok(mechanic.locationIds.has(locationId));
    await acceptOperationalWorkorder(workorder.id, mechanic.actor.id);
  }
  return workorder.id;
}

async function closeTireWorkorder(f, workorderId, label, description) {
  const current = (await f.pool.query(
    "select status,form_data from operational_workorders where company_id=$1 and id=$2",
    [f.companyId, workorderId],
  )).rows[0];
  assert.ok(current);
  if (current.status === "closed") return workorderId;
  const context = adminContext(f);
  const office = { officeUserId: context.actor.id, authContext: context };
  if (current.status !== "mechanic_done") {
    if (Number(current.form_data.laborHours) !== 1 || current.form_data.laborProduct?.productId !== f.localLaborProductId) {
      await patchWorkorderModule(context, workorderId, "diagnosisRepair", {
        laborHours: "1",
        formData: { laborProduct: { productId: f.localLaborProductId } },
      });
    }
    await selectWorkorderLaborPrice(workorderId, {
      selection: "selling_price",
      reason: "DEMO tire service labor",
      idempotencyKey: f.key(`tire-${label}-labor`),
    }, context);
    await markOfficeWorkorderDone(workorderId, {
      ...office,
      diagnosis: "DEMO tire condition and custody verified",
      workPerformed: description,
      confirmationName: context.actor.name || "DEMO Admin",
    });
  }
  await closeOfficeWorkorder(workorderId, { ...office, note: "DEMO service approved" });
  return workorderId;
}

async function installTire(f, workorderId, unitId, label) {
  const context = adminContext(f);
  const idempotencyKey = f.key(`tire-${label}-issue`);
  const existing = (await f.pool.query(
    `select id,status from workorder_serialized_part_usages
      where company_id=$1 and workorder_id=$2 and unit_id=$3 and issue_idempotency_key=$4`,
    [f.companyId, workorderId, unitId, idempotencyKey],
  )).rows[0];
  const usage = existing ?? (await issueSerializedUnitForWorkorder(workorderId, { unitId, idempotencyKey }, context)).usage;
  if (["reserved", "issued"].includes(usage.status)) {
    const price = await previewWorkorderPartPricing(workorderId, { usageKind: "serialized", usageId: usage.id }, context);
    await selectWorkorderPartPrice(workorderId, {
      usageKind: "serialized",
      usageId: usage.id,
      selection: "selling_price",
      expectedFingerprint: price.fingerprint,
      reason: "DEMO tire selling price",
      idempotencyKey: f.key(`tire-${label}-price`),
    }, context);
    await finalizeSerializedUnitForWorkorder(workorderId, usage.id, {
      disposition: "installed",
      idempotencyKey: f.key(`tire-${label}-install`),
    }, context);
  } else {
    assert.ok(["installed_pending_approval", "installed", "removed"].includes(usage.status));
  }
  return usage.id;
}

async function reuseTire(f, originalWorkorderId, originalUsageId, unitId) {
  const scope = { companyId: f.companyId, locationId: f.locations.chino.id };
  const context = adminContext(f);
  const removerId = f.actorIds.admin;
  const reviewerId = f.actorIds.manager;
  assert.notEqual(removerId, reviewerId, "The tire release needs a separate demo reviewer");
  await f.step("stock-tire-custody-settings", async () => {
    for (const [userId, capabilities] of [[removerId, ["remove", "receive"]], [reviewerId, ["release"]]]) {
      const existing = (await f.pool.query(
        `select capability from inventory_reuse_capability_grants
          where company_id=$1 and location_id=$2 and user_id=$3 order by capability`,
        [scope.companyId, scope.locationId, userId],
      )).rows.map((grant) => grant.capability);
      if (existing.length) assert.deepEqual(existing, [...capabilities].sort());
      else await saveInventoryReuseConfiguration("grant", {
        ...scope, userId, capabilities, reason: "DEMO tire custody access",
      }, context);
    }
    const policy = (await f.pool.query(
      `select reuse_allowed,evidence from inventory_reuse_catalog_policies
        where company_id=$1 and location_id=$2 and catalog_part_id=$3`,
      [scope.companyId, scope.locationId, f.parts.tire.id],
    )).rows[0];
    const evidence = "DEMO tire inspection and reuse policy";
    if (policy) assert.deepEqual(policy, { reuse_allowed: true, evidence });
    else await saveInventoryReuseConfiguration("policy", {
      ...scope, catalogPartId: f.parts.tire.id, reuseAllowed: true, evidence,
    }, context);
    return true;
  });

  const removed = await f.step("stock-tire-remove", async () => {
    const idempotencyKey = f.key("tire-remove");
    const saved = (await f.pool.query(
      `select result from inventory_reuse_operations
        where company_id=$1 and location_id=$2 and actor_id=$3 and action='remove' and idempotency_key=$4`,
      [scope.companyId, scope.locationId, removerId, idempotencyKey],
    )).rows[0];
    if (saved) {
      assert.equal(saved.result.originalWorkorderId, originalWorkorderId);
      assert.equal(saved.result.unitId, unitId);
      return saved.result;
    }
    const unit = (await f.pool.query(
      "select custody_version from inventory_serialized_units where company_id=$1 and id=$2",
      [f.companyId, unitId],
    )).rows[0];
    const result = await commandInventoryReuse("remove", null, {
      ...scope, usageId: originalUsageId, expectedVersion: unit.custody_version,
      reason: "DEMO remove serviceable tire after scheduled rotation",
      ownership: "company",
      ownershipEvidence: "DEMO company-owned training tire; intake and installed serial verified",
      intendedRoute: "inspect_for_reuse",
      idempotencyKey,
    }, context);
    return result.case;
  });
  const received = await f.step("stock-tire-receive", async () => (await commandInventoryReuse("receive", removed.id, {
    ...scope, exactUnitId: unitId, expectedVersion: removed.caseVersion,
    evidence: "DEMO tire placed in inspection and serial confirmed",
    idempotencyKey: f.key("tire-receive"),
  }, context)).case);
  const released = await f.step("stock-tire-release", async () => (await commandInventoryReuse("release", removed.id, {
    ...scope, decision: "release", expectedVersion: received.caseVersion,
    inspectionEvidence: "DEMO tread and condition verified for reuse",
    targetPositionId: f.locations.chino.positionId,
    reason: "DEMO approved serviceable tire for stock",
    idempotencyKey: f.key("tire-release"),
  }, actorContext(f, "manager"))).case);
  assert.equal(released.status, "released");
  return released.id;
}

async function seedTireCustody(f) {
  const originalWorkorderId = await f.step("stock-tire-first-workorder", () =>
    tireWorkorder(f, f.assets.truck2, "DEMO install Chino tire before rotation"));
  // Keep purchased tires in stock while demonstrating a separately observed
  // used tire whose original acquisition cost is unknown.
  const unit = await f.step("stock-tire-custody-intake", async () => {
    const idempotencyKey = f.key("tire-custody-intake");
    const existing = (await f.pool.query(
      `select unit.id, unit.serial_number as "serialNumber"
         from inventory_serialization_batches batch
         join inventory_receipts receipt on receipt.company_id=batch.company_id and receipt.serialization_batch_id=batch.id
         join inventory_serialized_units unit on unit.company_id=receipt.company_id and unit.receipt_id=receipt.id
        where batch.company_id=$1 and batch.location_id=$2 and batch.catalog_part_id=$3
          and batch.created_by=$4 and batch.idempotency_key=$5`,
      [f.companyId, f.locations.chino.id, f.parts.tire.id, f.actorIds.admin, idempotencyKey],
    )).rows[0];
    if (existing) return existing;
    const result = await createSerializedUnitsForWorkorder(originalWorkorderId, {
      catalogPartId: f.parts.tire.id,
      quantity: 1,
      confirmation: "physically_present_at_location",
      conditionCode: "serviceable_used",
      conditionEvidence: "DEMO separately inventoried training tire; original acquisition cost unknown",
      idempotencyKey,
    }, adminContext(f));
    const { id, serialNumber } = result.units[0];
    return { id, serialNumber };
  });
  const originalUsageId = await f.step("stock-tire-first-install", () => installTire(f, originalWorkorderId, unit.id, "first"));
  await f.step("stock-tire-first-close", () => closeTireWorkorder(f, originalWorkorderId, "first", "DEMO installed and identified tire"));
  const caseId = await reuseTire(f, originalWorkorderId, originalUsageId, unit.id);
  const reissueWorkorderId = await f.step("stock-tire-reissue-workorder", () =>
    tireWorkorder(f, f.assets.truck3, "DEMO install released tire on second truck"));
  const reissueUsageId = await f.step("stock-tire-reissue-install", () => installTire(f, reissueWorkorderId, unit.id, "reissue"));
  await f.step("stock-tire-reissue-close", () => closeTireWorkorder(f, reissueWorkorderId, "reissue", "DEMO installed the released tire"));
  return { caseId, originalWorkorderId, originalUsageId, reissueWorkorderId, reissueUsageId, unitId: unit.id, serialNumber: unit.serialNumber, acquisitionCost: null };
}

export async function seedDemoStockFollowups(f) {
  const transferId = await transferFilters(f);
  const countId = await f.step("stock-pomona-filter-count", () => countFilters(f));
  const tire = await seedTireCustody(f);
  return {
    transferId, countId, tire,
    expected: { chinoFuelOnHand: 3, pomonaFuelOnHand: 2, pomonaUnitCost: 22, chinoTiresOnHand: 3 },
  };
}
