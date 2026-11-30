import { createHash, randomUUID } from "node:crypto";

function requireDisposableDatabase() {
  const configured = process.env.DATABASE_URL;
  if (!configured) throw new Error("Stock usage fixture requires DATABASE_URL for a disposable database.");
  const url = new URL(configured);
  if (!new Set(["localhost", "127.0.0.1", "[::1]", "::1"]).has(url.hostname)
    || !/^postgres(?:ql)?:$/.test(url.protocol)
    || !/^\/inspection_maintenance_test_[a-f0-9]{32}$/.test(url.pathname)
    || process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION !== "1") {
    throw new Error("Stock usage fixture requires the runner's disposable loopback PostgreSQL database.");
  }
}

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

export async function seedStockUsageAnalyticsFixture(pool, { companyId, locationId, assetId, officeId } = {}) {
  requireDisposableDatabase();
  if (!pool || ![companyId, locationId, assetId, officeId].every(Boolean)) {
    throw new Error("Stock usage fixture requires pool, company, location, asset, and Office actor.");
  }
  const client = await pool.connect();
  const token = randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase();
  const parts = {
    topUsedId: randomUUID(), highestCostId: randomUUID(), serializedId: randomUUID(),
    measuredId: randomUUID(), mixedCurrencyId: randomUUID(), uomMismatchId: randomUUID(),
    zeroCostId: randomUUID(), reversedId: randomUUID(),
  };
  const numbers = {
    topUsedId: `ZZZ-USAGE-TOP-${token}`, highestCostId: `ZZZ-USAGE-COST-${token}`,
    serializedId: `ZZZ-USAGE-SERIAL-${token}`, measuredId: `ZZZ-USAGE-FLUID-${token}`,
    mixedCurrencyId: `ZZZ-USAGE-CAD-${token}`, uomMismatchId: `ZZZ-USAGE-UOM-${token}`,
    zeroCostId: `ZZZ-USAGE-ZERO-${token}`,
    reversedId: `ZZZ-USAGE-REVERSED-${token}`,
  };
  const workorders = { topUsed: [], serializedRemovedId: null, pendingRemovedId: null, legacyRemovedId: null, legacyReusedId: null };
  const layerIds = {
    topKnown: randomUUID(), topUnknown: randomUUID(), highest: randomUUID(),
    measured: randomUUID(), mixed: randomUUID(), mixedUsd: randomUUID(), mismatch: randomUUID(),
    zero: randomUUID(), reversed: randomUUID(),
  };
  try {
    await client.query("begin");
    for (const [key, id] of Object.entries(parts)) {
      const trackingMode = key === "serializedId" ? "serialized" : key === "measuredId" ? "measured_bulk" : "quantity";
      const uom = key === "measuredId" ? "gal" : "ea";
      await client.query(`insert into parts_catalog
        (id,company_id,normalized_part_number,part_number,manufacturer,description,uom_code,tracking_mode)
        values($1,$2,$3,$4,'QA Analytics','Disposable stock usage analytics fixture',$5,$6)`,
      [id, companyId, numbers[key].replaceAll("-", ""), numbers[key], uom, trackingMode]);
    }
    await client.query(`insert into inventory_items
      (company_id,location_id,catalog_part_id,normalized_part_number,part_number,description,
       quantity_on_hand,quantity_reserved,uom_code,source_provider,external_id)
      values($1,$2,$3,$4,$5,'Late-page analytics fixture',0,0,'ea','local',$6)`,
    [companyId, locationId, parts.topUsedId, numbers.topUsedId.replaceAll("-", ""), numbers.topUsedId, `usage-fixture:${token}`]);

    const layerRows = [
      [layerIds.topKnown, parts.topUsedId, "ea", "10.0000", "USD"],
      [layerIds.topUnknown, parts.topUsedId, "ea", null, null],
      [layerIds.highest, parts.highestCostId, "ea", "500.0000", "USD"],
      [layerIds.measured, parts.measuredId, "gal", "12.0000", "USD"],
      [layerIds.mixed, parts.mixedCurrencyId, "ea", "30.0000", "CAD"],
      [layerIds.mixedUsd, parts.mixedCurrencyId, "ea", "40.0000", "USD"],
      [layerIds.mismatch, parts.uomMismatchId, "gal", "99.0000", "USD"],
      [layerIds.zero, parts.zeroCostId, "ea", "0.0000", "USD"],
      [layerIds.reversed, parts.reversedId, "ea", "900.0000", "USD"],
    ];
    for (const [id, partId, uom, unitCost, currency] of layerRows) await client.query(`insert into inventory_aggregate_cost_layers
      (id,company_id,location_id,catalog_part_id,source_kind,received_quantity,quantity_on_hand,uom_code,unit_cost,currency,cost_source,received_at)
      values($1,$2,$3,$4,'legacy_unassigned',100,0,$5,$6,$7,$8,'2026-10-01T12:00:00Z')`,
    [id, companyId, locationId, partId, uom, unitCost, currency, unitCost === null ? "unknown" : "qa_fixture"]);

    const createWorkorder = async (label, usedAt) => {
      const id = randomUUID();
      await client.query(`insert into operational_workorders
        (id,company_id,serial,asset_id,location_id,created_by_user_id,concern,status)
        values($1,$2,$3,$4,$5,$6,'Disposable usage analytics fixture','closed')`,
      [id, companyId, `WO-USAGE-${label}-${token}`, assetId, locationId, officeId]);
      return { id, usedAt };
    };
    const addAggregate = async ({ partId, layerId, allocations, label, usedAt, quantity = "1.000", status = "consumed", uom = "ea" }) => {
      const workorder = await createWorkorder(label, usedAt);
      const usageId = randomUUID();
      const reversed = status === "reversed";
      await client.query(`insert into workorder_aggregate_part_usages
        (id,company_id,workorder_id,location_id,catalog_part_id,quantity,uom_code,tracking_mode,status,created_by_user_id,
         finalized_by_user_id,idempotency_key,request_hash,reserved_at,pending_at,consumed_at,reversed_at)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11,$12,$13,$13,$13,$14)`,
      [usageId, companyId, workorder.id, locationId, partId, quantity, uom,
        uom === "gal" ? "measured_bulk" : "quantity", status, officeId,
        `usage-${usageId}`, digest(usageId), usedAt, reversed ? usedAt : null]);
      for (const allocation of allocations || [{ layerId, quantity }]) await client.query(`insert into inventory_aggregate_usage_cost_allocations
        (company_id,usage_id,cost_layer_id,quantity,status) values($1,$2,$3,$4,$5)`,
      [companyId, usageId, allocation.layerId, allocation.quantity, reversed ? "reversed" : "consumed"]);
      await client.query(`insert into inventory_stock_movements
        (company_id,location_id,catalog_part_id,movement_type,quantity_delta,uom_code,actor_id,reason,
         idempotency_key,aggregate_usage_id,workorder_id)
        values($1,$2,$3,'issue',-($4::numeric),$5,$6,'Consumed by disposable usage analytics fixture',$7,$8,$9)`,
      [companyId, locationId, partId, quantity, uom, officeId, `usage-issue:${usageId}`, usageId, workorder.id]);
      if (reversed) await client.query(`insert into inventory_stock_movements
        (company_id,location_id,catalog_part_id,movement_type,quantity_delta,uom_code,actor_id,reason,
         idempotency_key,aggregate_usage_id,workorder_id)
        values($1,$2,$3,'return',$4,$5,$6,'Reversed disposable usage analytics fixture',$7,$8,$9)`,
      [companyId, locationId, partId, quantity, uom, officeId, `usage-return:${usageId}`, usageId, workorder.id]);
      return workorder.id;
    };

    for (let index = 1; index <= 27; index += 1) {
      const day = String(index).padStart(2, "0");
      workorders.topUsed.push(await addAggregate({
        partId: parts.topUsedId, layerId: index <= 25 ? layerIds.topKnown : layerIds.topUnknown,
        label: `TOP-${day}`, usedAt: `2026-11-${day}T20:00:00Z`,
      }));
    }
    await addAggregate({ partId: parts.highestCostId, layerId: layerIds.highest, label: "COST-1", usedAt: "2026-11-10T18:00:00Z" });
    await addAggregate({ partId: parts.highestCostId, layerId: layerIds.highest, label: "COST-2", usedAt: "2026-11-11T18:00:00Z" });
    await addAggregate({ partId: parts.measuredId, layerId: layerIds.measured, label: "FLUID", usedAt: "2026-11-12T18:00:00Z", quantity: "0.500", uom: "gal" });
    await addAggregate({ partId: parts.mixedCurrencyId, label: "CAD-USD", usedAt: "2026-11-13T18:00:00Z", quantity: "2.000",
      allocations: [{ layerId: layerIds.mixed, quantity: "1.000" }, { layerId: layerIds.mixedUsd, quantity: "1.000" }] });
    await addAggregate({ partId: parts.uomMismatchId, label: "UOM", usedAt: "2026-11-14T17:00:00Z", quantity: "1.000",
      allocations: [{ layerId: layerIds.mismatch, quantity: "0.500" }] });
    await addAggregate({ partId: parts.zeroCostId, layerId: layerIds.zero, label: "ZERO", usedAt: "2026-11-14T17:30:00Z" });
    await addAggregate({ partId: parts.reversedId, layerId: layerIds.reversed, label: "REVERSED", usedAt: "2026-11-14T18:00:00Z", status: "reversed" });

    const receiptId = randomUUID();
    const receiptLineId = randomUUID();
    await client.query(`insert into inventory_receipts
      (id,company_id,location_id,created_by,idempotency_key,provider,provider_marker,status,confirmed_at)
      values($1,$2,$3,$4,$5,'local_direct',$6,'confirmed','2026-10-01T12:00:00Z')`,
    [receiptId, companyId, locationId, officeId, `usage-receipt-${token}`, `USAGE-DIRECT-${token}`]);
    await client.query(`insert into inventory_receipt_lines
      (id,company_id,receipt_id,line_index,catalog_part_id,product_external_id,part_number,description,quantity,
       uom_code,tracking_mode,catalog_tracking_mode,currency,unit_cost,cost_source)
      values($1,$2,$3,0,$4,$5,$6,'Serialized usage fixture',3,'ea','serial','serialized','USD',75,'manual')`,
    [receiptLineId, companyId, receiptId, parts.serializedId, `usage-serial-${token}`, numbers.serializedId]);
    for (const [index, disposition] of ["removed", "returned"].entries()) {
      const unitId = randomUUID();
      const workorder = await createWorkorder(`SERIAL-${disposition.toUpperCase()}`, `2026-11-${15 + index}T18:00:00Z`);
      const usageId = randomUUID();
      await client.query(`insert into inventory_serialized_units
        (id,company_id,location_id,receipt_id,receipt_line_id,unit_ordinal,serial_number,status,
         condition_code,custody_holder_type,custody_location_id)
        values($1,$2,$3,$4,$5,$6,$7,$8,'new','inventory_location',$3)`,
      [unitId, companyId, locationId, receiptId, receiptLineId, index + 1, `USAGE-SERIAL-${token}-${index + 1}`, disposition === "removed" ? "removed" : "returned"]);
      await client.query(`insert into workorder_serialized_part_usages
        (id,company_id,workorder_id,asset_id,location_id,unit_id,catalog_part_id,uom_code,status,
         issued_by_user_id,issued_at,issue_idempotency_key,issue_request_hash,finalized_by_user_id,finalized_at,
         finalize_idempotency_key,finalize_request_hash)
        values($1,$2,$3,$4,$5,$6,$7,'ea',$8,$9,$10,$11,$12,$9,$10,$13,$14)`,
      [usageId, companyId, workorder.id, assetId, locationId, unitId, parts.serializedId, disposition,
        officeId, workorder.usedAt, `usage-issue-${usageId}`, digest(`issue:${usageId}`),
        `usage-final-${usageId}`, digest(`final:${usageId}`)]);
      await client.query(`insert into inventory_unit_events
        (company_id,unit_id,event_type,actor_id,usage_id,workorder_id,asset_id,details,created_at)
        values($1,$2,$3,$4,$5,$6,$7,'{"source":"qa_fixture"}'::jsonb,$8)`,
      [companyId, unitId, disposition === "removed" ? "installed" : "returned", officeId, usageId, workorder.id, assetId, workorder.usedAt]);
      if (disposition === "removed") await client.query(`insert into inventory_stock_movements
        (company_id,location_id,catalog_part_id,movement_type,quantity_delta,uom_code,actor_id,reason,
         idempotency_key,unit_id,usage_id,workorder_id,asset_id)
        values($1,$2,$3,'issue',-1,'ea',$4,'Installed by disposable usage analytics fixture',$5,$6,$7,$8,$9)`,
      [companyId, locationId, parts.serializedId, officeId, `usage-serial-issue:${usageId}`, unitId, usageId, workorder.id, assetId]);
      if (disposition === "removed") workorders.serializedRemovedId = workorder.id;
    }

    const pendingUnitId = randomUUID();
    const pendingUsageId = randomUUID();
    const pendingWorkorder = await createWorkorder("SERIAL-PENDING-REMOVED", "2026-11-17T18:00:00Z");
    workorders.pendingRemovedId = pendingWorkorder.id;
    await client.query(`insert into inventory_serialized_units
      (id,company_id,location_id,receipt_id,receipt_line_id,unit_ordinal,serial_number,status,
       condition_code,custody_holder_type,custody_location_id)
      values($1,$2,$3,$4,$5,3,$6,'removed','unknown','handoff',$3)`,
    [pendingUnitId, companyId, locationId, receiptId, receiptLineId, `USAGE-SERIAL-${token}-3`]);
    await client.query(`insert into workorder_serialized_part_usages
      (id,company_id,workorder_id,asset_id,location_id,unit_id,catalog_part_id,uom_code,status,
       issued_by_user_id,issued_at,issue_idempotency_key,issue_request_hash,finalized_by_user_id,finalized_at,
       finalize_idempotency_key,finalize_request_hash)
      values($1,$2,$3,$4,$5,$6,$7,'ea','removed',$8,$9,$10,$11,$8,$9,$12,$13)`,
    [pendingUsageId, companyId, pendingWorkorder.id, assetId, locationId, pendingUnitId, parts.serializedId,
      officeId, pendingWorkorder.usedAt, `usage-issue-${pendingUsageId}`, digest(`issue:${pendingUsageId}`),
      `usage-final-${pendingUsageId}`, digest(`final:${pendingUsageId}`)]);
    await client.query(`insert into inventory_unit_events
      (company_id,unit_id,event_type,actor_id,usage_id,workorder_id,asset_id,details,created_at)
      values($1,$2,'installed_pending_approval',$3,$4,$5,$6,'{"source":"qa_fixture"}'::jsonb,$7),
            ($1,$2,'removed',$3,$4,$5,$6,'{"source":"unit_detail"}'::jsonb,$8)`,
    [companyId, pendingUnitId, officeId, pendingUsageId, pendingWorkorder.id, assetId,
      pendingWorkorder.usedAt, "2026-11-18T18:00:00Z"]);
    await client.query(`insert into inventory_stock_movements
      (company_id,location_id,catalog_part_id,movement_type,quantity_delta,uom_code,actor_id,reason,
       idempotency_key,unit_id,usage_id,workorder_id,asset_id,created_at)
      values($1,$2,$3,'issue',-1,'ea',$4,'Physically fitted pending part removed into custody hold',$5,$6,$7,$8,$9,$10)`,
    [companyId, locationId, parts.serializedId, officeId, `reuse-pending:${pendingUsageId}`,
      pendingUnitId, pendingUsageId, pendingWorkorder.id, assetId, "2026-11-18T18:00:00Z"]);
    await client.query(`insert into inventory_reuse_cases
      (company_id,location_id,unit_id,usage_id,asset_id,original_workorder_id,status,removed_by_user_id,
       reason,ownership,ownership_evidence,installation_status,intended_route)
      values($1,$2,$3,$4,$5,$6,'awaiting_handoff',$7,'QA pending removal','company','QA receipt',
       'installed_pending_approval','inspect_for_reuse')`,
    [companyId, locationId, pendingUnitId, pendingUsageId, assetId, pendingWorkorder.id, officeId]);

    const legacyReceiptId = randomUUID();
    const legacyLineId = randomUUID();
    const legacyUnitId = randomUUID();
    const legacyUsageId = randomUUID();
    const legacyWorkorder = await createWorkorder("SERIAL-LEGACY-REMOVED", "2026-11-19T18:00:00Z");
    workorders.legacyRemovedId = legacyWorkorder.id;
    await client.query(`insert into inventory_receipts
      (id,company_id,location_id,created_by,idempotency_key,provider,provider_marker,status,confirmed_at)
      values($1,$2,$3,$4,$5,'legacy_tracking',$6,'confirmed','2026-11-19T18:00:00Z')`,
    [legacyReceiptId, companyId, locationId, officeId, `usage-legacy-${token}`, `USAGE-LEGACY-${token}`]);
    await client.query(`insert into inventory_receipt_lines
      (id,company_id,receipt_id,line_index,catalog_part_id,product_external_id,part_number,description,quantity,
       uom_code,tracking_mode,catalog_tracking_mode,cost_source)
      values($1,$2,$3,0,$4,$5,$6,'Legacy removal only',1,'ea','serial','serialized','unknown')`,
    [legacyLineId, companyId, legacyReceiptId, parts.serializedId, `usage-legacy-${token}`, numbers.serializedId]);
    await client.query(`insert into inventory_serialized_units
      (id,company_id,location_id,receipt_id,receipt_line_id,unit_ordinal,serial_number,status,
       condition_code,custody_holder_type,custody_location_id)
      values($1,$2,$3,$4,$5,1,$6,'removed','unknown','handoff',$3)`,
    [legacyUnitId, companyId, locationId, legacyReceiptId, legacyLineId, `USAGE-LEGACY-${token}`]);
    await client.query(`insert into workorder_serialized_part_usages
      (id,company_id,workorder_id,asset_id,location_id,unit_id,catalog_part_id,uom_code,status,
       issued_by_user_id,issued_at,issue_idempotency_key,issue_request_hash,finalized_by_user_id,finalized_at,
       finalize_idempotency_key,finalize_request_hash)
      values($1,$2,$3,$4,$5,$6,$7,'ea','removed',$8,$9,$10,$11,$8,$9,$10,$11)`,
    [legacyUsageId, companyId, legacyWorkorder.id, assetId, locationId, legacyUnitId, parts.serializedId,
      officeId, legacyWorkorder.usedAt, `usage-legacy-${legacyUsageId}`, digest(`legacy:${legacyUsageId}`)]);
    await client.query(`insert into inventory_unit_events
      (company_id,unit_id,event_type,actor_id,usage_id,workorder_id,asset_id,details,created_at)
      values($1,$2,'removed',$3,$4,$5,$6,$7::jsonb,$8)`,
    [companyId, legacyUnitId, officeId, legacyUsageId, legacyWorkorder.id, assetId,
      JSON.stringify({ origin: "legacy_tracking_started_at_removal", earlierPhysicalHistoryUnavailable: true }), legacyWorkorder.usedAt]);

    const reusedLegacyUnitId = randomUUID();
    const reusedLegacyUsageId = randomUUID();
    const reusedLegacyWorkorder = await createWorkorder("SERIAL-LEGACY-REUSED", "2026-10-25T18:00:00Z");
    workorders.legacyReusedId = reusedLegacyWorkorder.id;
    await client.query(`update inventory_receipt_lines set quantity=2 where company_id=$1 and id=$2`, [companyId, legacyLineId]);
    await client.query(`insert into inventory_serialized_units
      (id,company_id,location_id,receipt_id,receipt_line_id,unit_ordinal,serial_number,status,
       condition_code,custody_holder_type,custody_location_id)
      values($1,$2,$3,$4,$5,2,$6,'removed','unknown','handoff',$3)`,
    [reusedLegacyUnitId, companyId, locationId, legacyReceiptId, legacyLineId, `USAGE-LEGACY-REUSED-${token}`]);
    await client.query(`insert into workorder_serialized_part_usages
      (id,company_id,workorder_id,asset_id,location_id,unit_id,catalog_part_id,uom_code,status,
       issued_by_user_id,issued_at,issue_idempotency_key,issue_request_hash,finalized_by_user_id,finalized_at,
       finalize_idempotency_key,finalize_request_hash)
      values($1,$2,$3,$4,$5,$6,$7,'ea','removed',$8,$9,$10,$11,$8,$9,$12,$13)`,
    [reusedLegacyUsageId, companyId, reusedLegacyWorkorder.id, assetId, locationId, reusedLegacyUnitId,
      parts.serializedId, officeId, reusedLegacyWorkorder.usedAt, `usage-reused-${reusedLegacyUsageId}`,
      digest(`issue:${reusedLegacyUsageId}`), `usage-reused-final-${reusedLegacyUsageId}`, digest(`final:${reusedLegacyUsageId}`)]);
    await client.query(`insert into inventory_unit_events
      (company_id,unit_id,event_type,actor_id,usage_id,workorder_id,asset_id,details,created_at)
      values($1,$2,'installed',$3,$4,$5,$6,'{"source":"qa_fixture_reused_legacy"}'::jsonb,$7),
            ($1,$2,'removed',$3,$4,$5,$6,'{"source":"unit_detail"}'::jsonb,$8)`,
    [companyId, reusedLegacyUnitId, officeId, reusedLegacyUsageId, reusedLegacyWorkorder.id, assetId,
      reusedLegacyWorkorder.usedAt, "2026-11-21T18:00:00Z"]);
    await client.query("commit");
    return {
      period: { from: "2026-11-01", to: "2026-11-30", timezone: "America/Los_Angeles", currency: "USD" },
      parts, partNumbers: numbers, workorders,
      expected: {
        topUsedWorkorderCount: 27, topUsedEvidenceTotal: 27, topUsedPageCount: 2,
        highestCostTotal: "1000.0000000", serializedRemovedCount: 2,
        pendingRemovedSource: "serialized_pending_removed_consumed", legacyRemovalWithoutInstallEvidenceCount: 1,
        usageCount: 35, workorderCount: 35, knownCostUsageCount: 32,
        unknownCostUsageCount: 3, partialCostUsageCount: 1, otherCurrencyUsageCount: 1,
        zeroCostTotal: "0.0000000",
        topUsedSelectedIssueQuantity: "27.000", currencies: ["CAD", "USD"],
      },
    };
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
