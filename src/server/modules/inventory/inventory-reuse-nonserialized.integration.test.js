import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { closePool, query } from "../../db/pool.js";
import { configureInventoryReuse, mutateInventoryReuse, readInventoryReuse } from "../../db/repositories/inventory-reuse.repo.js";
import { createInventoryReuseFixture, reuseDigest } from "./inventory-reuse.fixture.js";
import { createInventoryQrToken } from "./inventory-qr.js";

const run = process.env.RUN_POSTGRES_INTEGRATION === "1";
after(async () => { if (run) await closePool(); });
const command = (base,action,actorId,extra={}) => ({...base,action,capability:({legacy_track:"remove",repair_start:"repair",repair_complete:"repair",core_return:"disposition",scrap:"disposition"})[action] || action,actorId,idempotencyKey:randomUUID(),requestHash:reuseDigest(randomUUID()),...extra});

async function cleanupTakeoffs(companyId) {
  for (const table of ["inventory_reuse_takeoff_events","inventory_aggregate_cost_layer_positions","inventory_aggregate_cost_layers","inventory_position_reconciliation_exceptions","inventory_position_balances","inventory_reuse_operations","inventory_reuse_audit_events","inventory_reuse_repairs","inventory_reuse_cases","inventory_reuse_catalog_policies","inventory_stock_movements","inventory_reuse_takeoff_items"]) {
    await query(`delete from ${table} where company_id=$1`,[companyId]);
  }
}

test("PostgreSQL quantity take-off uses custody identity, scans, and releases aggregate stock without fabricated receipt or cost", {skip:!run}, async () => {
  const f=await createInventoryReuseFixture({installed:false});
  const partId=randomUUID(),base={companyId:f.companyId,locationId:f.locationId};
  try {
    await query(`insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode)
      values($1,$2,$3,$4,'Quantity take-off QA','ea','quantity')`,[partId,f.companyId,`QTO${f.suffix}`,`QTO-${f.suffix}`]);
    await configureInventoryReuse({...base,actorId:f.adminId,kind:"grant",userId:f.adminId,capabilities:["remove","receive","release","route","repair","disposition"],reason:"aggregate take-off QA"});
    await configureInventoryReuse({...base,actorId:f.adminId,kind:"policy",catalogPartId:partId,reuseAllowed:true,repairAllowed:true,coreReturnAllowed:true,scrapAllowed:true,evidence:"aggregate take-off QA"});
    const before=(await query(`select
      (select count(*)::int from inventory_receipts where company_id=$1) receipts,
      (select count(*)::int from inventory_receipt_lines where company_id=$1) receipt_lines,
      (select count(*)::int from inventory_serialized_units where company_id=$1) units,
      (select count(*)::int from workorder_serialized_part_usages where company_id=$1) usages,
      (select count(*)::int from inventory_aggregate_cost_layers where company_id=$1) layers`,[f.companyId])).rows[0];
    const removed=(await mutateInventoryReuse(command(base,"legacy_track",f.adminId,{assetId:f.assetId,catalogPartId:partId,removalWorkorderId:f.workorderId,reason:"Removed physical brake shoe",ownership:"company",ownershipEvidence:"Fleet-owned component",intendedRoute:"inspect_for_reuse"}))).case;
    assert.equal(removed.identityKind,"aggregate_takeoff");
    assert.equal(removed.trackingMode,"quantity");
    assert.equal(Number(removed.takeoffQuantity),1);
    assert.equal(removed.unitId,null);
    assert.ok(removed.takeoffItemId);
    const afterRemoval=(await query(`select
      (select count(*)::int from inventory_receipts where company_id=$1) receipts,
      (select count(*)::int from inventory_receipt_lines where company_id=$1) receipt_lines,
      (select count(*)::int from inventory_serialized_units where company_id=$1) units,
      (select count(*)::int from workorder_serialized_part_usages where company_id=$1) usages,
      (select count(*)::int from inventory_aggregate_cost_layers where company_id=$1) layers`,[f.companyId])).rows[0];
    assert.deepEqual(afterRemoval,before);
    const scanned=await readInventoryReuse({...base,actorId:f.adminId,view:"scan",code:createInventoryQrToken(removed.takeoffItemId),limit:10,q:""});
    assert.equal(scanned.unit.id,removed.takeoffItemId);
    assert.equal(scanned.case.id,removed.id);
    const received=(await mutateInventoryReuse(command(base,"receive",f.adminId,{caseId:removed.id,exactUnitId:removed.takeoffItemId,evidence:"Matched QR and physical component",expectedVersion:removed.caseVersion}))).case;
    const releaseInput=command(base,"release",f.adminId,{caseId:removed.id,decision:"release",inspectionEvidence:"Serviceable take-off inspected",reason:"Approved for reuse",targetPositionId:f.storagePositionId,expectedVersion:received.caseVersion});
    const released=(await mutateInventoryReuse(releaseInput)).case;
    assert.equal((await mutateInventoryReuse(releaseInput)).replayed,true);
    await assert.rejects(mutateInventoryReuse(command(base,"release",f.adminId,{caseId:removed.id,decision:"release",inspectionEvidence:"Duplicate",reason:"Stale duplicate",targetPositionId:f.storagePositionId,expectedVersion:received.caseVersion})),{code:"INVENTORY_REUSE_CHANGED"});
    assert.equal(released.status,"released");
    assert.equal(Number((await query("select quantity_on_hand from inventory_items where company_id=$1 and catalog_part_id=$2",[f.companyId,partId])).rows[0].quantity_on_hand),1);
    assert.equal(Number((await query("select quantity from inventory_position_balances where company_id=$1 and catalog_part_id=$2",[f.companyId,partId])).rows[0].quantity),1);
    assert.equal(Number((await query("select quantity_delta from inventory_stock_movements where company_id=$1 and catalog_part_id=$2 and movement_type='return'",[f.companyId,partId])).rows[0].quantity_delta),1);
    const layer=(await query("select source_kind,quantity_on_hand,unit_cost,currency,cost_source from inventory_aggregate_cost_layers where company_id=$1 and catalog_part_id=$2",[f.companyId,partId])).rows[0];
    assert.deepEqual(layer,{source_kind:"reuse_return",quantity_on_hand:"1.000",unit_cost:null,currency:null,cost_source:"unknown"});
    assert.equal(Number((await query("select quantity_on_hand from inventory_aggregate_cost_layer_positions where company_id=$1 and cost_layer_id=(select id from inventory_aggregate_cost_layers where company_id=$1 and catalog_part_id=$2)",[f.companyId,partId])).rows[0].quantity_on_hand),1);
  } finally { await cleanupTakeoffs(f.companyId); await f.cleanup(); }
});

test("PostgreSQL measured take-off requires explicit canonical quantity and releases that fractional amount", {skip:!run}, async () => {
  const f=await createInventoryReuseFixture({installed:false});
  const partId=randomUUID(),noStockId=randomUUID(),base={companyId:f.companyId,locationId:f.locationId};
  try {
    await query(`insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode)
      values($1,$2,$3,$4,'Measured take-off QA','gal','measured_bulk')`,[partId,f.companyId,`MTO${f.suffix}`,`MTO-${f.suffix}`]);
    await query(`insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode)
      values($1,$2,$3,$4,'No-stock take-off QA','ea','no_stock')`,[noStockId,f.companyId,`NST${f.suffix}`,`NST-${f.suffix}`]);
    await configureInventoryReuse({...base,actorId:f.adminId,kind:"grant",userId:f.adminId,capabilities:["remove","receive","release"],reason:"measured take-off QA"});
    await configureInventoryReuse({...base,actorId:f.adminId,kind:"policy",catalogPartId:partId,reuseAllowed:true,repairAllowed:false,coreReturnAllowed:false,scrapAllowed:true,evidence:"measured take-off QA"});
    await assert.rejects(mutateInventoryReuse(command(base,"legacy_track",f.adminId,{assetId:f.assetId,catalogPartId:noStockId,removalWorkorderId:f.workorderId,reason:"Invalid non-stock take-off",ownership:"company",ownershipEvidence:"Fleet-owned",intendedRoute:"scrap"})),{code:"INVENTORY_REUSE_TRACKING_REQUIRED"});
    await assert.rejects(mutateInventoryReuse(command(base,"legacy_track",f.adminId,{assetId:f.assetId,catalogPartId:partId,removalWorkorderId:f.workorderId,reason:"Drain fluid",ownership:"company",ownershipEvidence:"Fleet-owned fluid",intendedRoute:"scrap"})),{code:"INVENTORY_REUSE_QUANTITY_REQUIRED"});
    const removed=(await mutateInventoryReuse(command(base,"legacy_track",f.adminId,{assetId:f.assetId,catalogPartId:partId,removalWorkorderId:f.workorderId,quantity:0.625,reason:"Drain fluid",ownership:"company",ownershipEvidence:"Fleet-owned fluid",intendedRoute:"scrap"}))).case;
    assert.equal(Number(removed.takeoffQuantity),0.625);
    const received=(await mutateInventoryReuse(command(base,"receive",f.adminId,{caseId:removed.id,exactUnitId:removed.takeoffItemId,evidence:"Measured container and QR matched",expectedVersion:removed.caseVersion}))).case;
    const released=(await mutateInventoryReuse(command(base,"release",f.adminId,{caseId:removed.id,decision:"release",inspectionEvidence:"Measured return is serviceable",reason:"Approved measured return",targetPositionId:f.storagePositionId,expectedVersion:received.caseVersion}))).case;
    assert.equal(released.status,"released");
    assert.equal(Number((await query("select quantity_on_hand from inventory_items where company_id=$1 and catalog_part_id=$2",[f.companyId,partId])).rows[0].quantity_on_hand),0.625);
    assert.equal(Number((await query("select quantity_on_hand from inventory_aggregate_cost_layers where company_id=$1 and catalog_part_id=$2 and source_kind='reuse_return'",[f.companyId,partId])).rows[0].quantity_on_hand),0.625);
  } finally { await cleanupTakeoffs(f.companyId); await f.cleanup(); }
});

test("PostgreSQL aggregate take-offs preserve identity through repair release and core return", {skip:!run}, async () => {
  const f=await createInventoryReuseFixture({installed:false});
  const partId=randomUUID(),base={companyId:f.companyId,locationId:f.locationId};
  try {
    await query(`insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode)
      values($1,$2,$3,$4,'Repairable take-off QA','ea','quantity')`,[partId,f.companyId,`RTO${f.suffix}`,`RTO-${f.suffix}`]);
    await configureInventoryReuse({...base,actorId:f.adminId,kind:"grant",userId:f.adminId,capabilities:["remove","receive","release","route","repair","disposition"],reason:"aggregate lifecycle QA"});
    await configureInventoryReuse({...base,actorId:f.adminId,kind:"policy",catalogPartId:partId,reuseAllowed:true,repairAllowed:true,coreReturnAllowed:true,scrapAllowed:true,evidence:"aggregate lifecycle QA"});
    const remove=async(reason)=>(await mutateInventoryReuse(command(base,"legacy_track",f.adminId,{assetId:f.assetId,catalogPartId:partId,removalWorkorderId:f.workorderId,reason,ownership:"company",ownershipEvidence:"Fleet-owned component",intendedRoute:"not_sure"}))).case;
    const receive=async(item)=>(await mutateInventoryReuse(command(base,"receive",f.adminId,{caseId:item.id,exactUnitId:item.takeoffItemId,evidence:"Physical identity matched",expectedVersion:item.caseVersion}))).case;

    const repairRemoved=await remove("Repair candidate");
    const repairReceived=await receive(repairRemoved);
    const routed=(await mutateInventoryReuse(command(base,"route",f.adminId,{caseId:repairRemoved.id,route:"repair",evidence:"Bench inspection requires repair",expectedVersion:repairReceived.caseVersion}))).case;
    const started=(await mutateInventoryReuse(command(base,"repair_start",f.adminId,{caseId:repairRemoved.id,handlerType:"internal",handlerReference:"Bench 1",evidence:"Repair started",expectedVersion:routed.caseVersion}))).case;
    const completed=(await mutateInventoryReuse(command(base,"repair_complete",f.adminId,{caseId:repairRemoved.id,exactUnitId:repairRemoved.takeoffItemId,evidence:"Repair passed",receiptEvidence:"Returned from bench",binLocation:"",release:false,inspectionEvidence:"",expectedVersion:started.caseVersion}))).case;
    const released=(await mutateInventoryReuse(command(base,"release",f.adminId,{caseId:repairRemoved.id,decision:"release",inspectionEvidence:"Post-repair inspection passed",reason:"Approved refurbished take-off",targetPositionId:f.storagePositionId,expectedVersion:completed.caseVersion}))).case;
    assert.equal(released.status,"released");

    const coreRemoved=await remove("Core candidate");
    const coreReceived=await receive(coreRemoved);
    const coreRouted=(await mutateInventoryReuse(command(base,"route",f.adminId,{caseId:coreRemoved.id,route:"core_return",evidence:"Vendor core eligible",expectedVersion:coreReceived.caseVersion}))).case;
    const returned=(await mutateInventoryReuse(command(base,"core_return",f.adminId,{caseId:coreRemoved.id,evidence:"Vendor accepted physical core",externalReference:"CORE-AGG-1",dispositionDate:"2026-11-29",expectedVersion:coreRouted.caseVersion}))).case;
    assert.equal(returned.status,"core_returned");
    assert.equal((await query("select status from inventory_reuse_takeoff_items where company_id=$1 and id=$2",[f.companyId,coreRemoved.takeoffItemId])).rows[0].status,"core_returned");
    assert.equal((await query("select count(*)::int n from inventory_stock_movements where company_id=$1 and catalog_part_id=$2 and movement_type='return'",[f.companyId,partId])).rows[0].n,1);
  } finally { await cleanupTakeoffs(f.companyId); await f.cleanup(); }
});

test("PostgreSQL pre-migration nonserialized legacy shell can receive and release without becoming serialized stock", {skip:!run}, async () => {
  const f=await createInventoryReuseFixture({installed:false});
  const ids=Object.fromEntries(["part","receipt","line","unit","usage","case"].map((key)=>[key,randomUUID()]));
  const base={companyId:f.companyId,locationId:f.locationId};
  try {
    await query(`insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode)
      values($1,$2,$3,$4,'Blocked legacy shell QA','ea','quantity')`,[ids.part,f.companyId,`LTO${f.suffix}`,`LTO-${f.suffix}`]);
    await query(`insert into inventory_receipts(id,company_id,location_id,created_by,idempotency_key,provider,provider_marker,provider_picking_name,status,confirmed_at)
      values($1,$2,$3,$4,$5,'legacy_tracking',$5,'Tracking began at removal; earlier physical history unavailable','confirmed',now())`,[ids.receipt,f.companyId,f.locationId,f.adminId,`legacy-shell-${f.suffix}`]);
    await query(`insert into inventory_receipt_lines(id,company_id,receipt_id,line_index,catalog_part_id,product_external_id,part_number,description,quantity,uom_code,tracking_mode)
      values($1,$2,$3,0,$4,$5,$6,'Blocked legacy shell QA',1,'ea','serial')`,[ids.line,f.companyId,ids.receipt,ids.part,`legacy_tracking:${ids.part}`,`LTO-${f.suffix}`]);
    await query(`insert into inventory_serialized_units(id,company_id,location_id,receipt_id,receipt_line_id,unit_ordinal,serial_number,status,condition_code,custody_holder_type,custody_location_id,custody_legacy_available)
      values($1,$2,$3,$4,$5,1,$6,'removed','unknown','handoff',$3,false)`,[ids.unit,f.companyId,f.locationId,ids.receipt,ids.line,`LEGACY-${f.suffix.slice(0,16)}`]);
    await query(`insert into workorder_serialized_part_usages(id,company_id,workorder_id,asset_id,location_id,unit_id,catalog_part_id,uom_code,repair_order,status,issued_by_user_id,issue_idempotency_key,issue_request_hash,finalized_by_user_id,finalized_at,finalize_idempotency_key,finalize_request_hash)
      values($1,$2,$3,$4,$5,$6,$7,'ea','','removed',$8,$9,$10,$8,now(),$9,$10)`,[ids.usage,f.companyId,f.workorderId,f.assetId,f.locationId,ids.unit,ids.part,f.adminId,`legacy-usage-${f.suffix}`,reuseDigest(`legacy-usage-${f.suffix}`)]);
    await query(`insert into inventory_reuse_cases(id,company_id,location_id,unit_id,usage_id,asset_id,original_workorder_id,removal_workorder_id,installation_status,status,removed_by_user_id,reason,ownership,ownership_evidence,intended_route)
      values($1,$2,$3,$4,$5,$6,$7,$7,'installed_pending_approval','awaiting_handoff',$8,'Existing blocked take-off','company','Fleet-owned component','inspect_for_reuse')`,[ids.case,f.companyId,f.locationId,ids.unit,ids.usage,f.assetId,f.workorderId,f.adminId]);
    await configureInventoryReuse({...base,actorId:f.adminId,kind:"grant",userId:f.adminId,capabilities:["receive","release"],reason:"legacy shell recovery QA"});
    await configureInventoryReuse({...base,actorId:f.adminId,kind:"policy",catalogPartId:ids.part,reuseAllowed:true,repairAllowed:false,coreReturnAllowed:false,scrapAllowed:true,evidence:"legacy shell recovery QA"});
    const received=(await mutateInventoryReuse(command(base,"receive",f.adminId,{caseId:ids.case,exactUnitId:ids.unit,evidence:"Existing QR and physical part matched",expectedVersion:1}))).case;
    assert.equal(received.identityKind,"legacy_aggregate_shell");
    const released=(await mutateInventoryReuse(command(base,"release",f.adminId,{caseId:ids.case,decision:"release",inspectionEvidence:"Existing take-off inspected",reason:"Approved aggregate recovery",targetPositionId:f.storagePositionId,expectedVersion:received.caseVersion}))).case;
    assert.equal(released.status,"released");
    assert.equal(Number((await query("select quantity_on_hand from inventory_items where company_id=$1 and catalog_part_id=$2",[f.companyId,ids.part])).rows[0].quantity_on_hand),1);
    assert.deepEqual((await query("select status,current_position_id from inventory_serialized_units where company_id=$1 and id=$2",[f.companyId,ids.unit])).rows[0],{status:"removed",current_position_id:null});
    assert.equal((await query("select source_kind from inventory_aggregate_cost_layers where company_id=$1 and catalog_part_id=$2",[f.companyId,ids.part])).rows[0].source_kind,"reuse_return");
  } finally { await cleanupTakeoffs(f.companyId); await f.cleanup(); }
});
