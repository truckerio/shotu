import { createHash, randomUUID } from "node:crypto";
import { appendLaborRateVersion, saveWorkorderLaborPriceSnapshot } from "../../src/server/db/repositories/workorder-labor-pricing.repo.js";
import { query } from "../../src/server/db/pool.js";

export async function seedFitmentWorkorder({ companyId, locationId, assetId, actorId, installedPartId, reservedPartId }) {
  const workorderId = randomUUID();
  const productId = randomUUID();
  const installId = randomUUID();
  const reserveId = randomUUID();
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  await query(
    `insert into local_labor_products(id,company_id,name,normalized_name,code,normalized_code,uom_code,created_by_user_id)
     values($1,$2,$3,$3,$3,$3,'hr',$4)`,
    [productId, companyId, `fitment-${productId}`, actorId],
  );
  await query(
    `insert into operational_workorders(id,company_id,serial,asset_id,location_id,created_by_user_id,concern,status,form_data)
     values($1,$2,$3,$4,$5,$6,'Parts fitment test','in_progress',$7)`,
    [workorderId, companyId, `FIT-${workorderId.slice(0, 8)}`, assetId, locationId, actorId,
      JSON.stringify({ laborHours: "1", laborProduct: { productId, uomCode: "hr" }, parts: [] })],
  );
  await query(
    `insert into workorder_part_requests(id,workorder_id,catalog_part_id,raw_query,approval_status)
     values($1,$3,$4,'Installed valve','approved'),($2,$3,$5,'Reserved valve','approved')`,
    [installId, reserveId, workorderId, installedPartId, reservedPartId],
  );
  const allocation = await query(
    `insert into part_allocations(part_request_id,source_type,status,quantity)
     values($1,'customer_supplied','installed',1),($2,'inventory','reserved',1) returning id`,
    [installId, reserveId],
  );
  const rate = await appendLaborRateVersion({
    companyId, locationId, productId, priceKind: "internal_cost", expectedVersion: 0,
    amount: "25", currency: "USD", reason: "Fitment integration", actorId,
    idempotencyKey: `fitment-rate-${workorderId}`, requestHash: digest(workorderId),
  });
  const labor = await saveWorkorderLaborPriceSnapshot({
    workorderId, actorId, companyIds: [companyId], locationIds: [locationId], isAdmin: false,
    selection: "internal_cost", expectedRateVersionId: rate.rate.id, reason: "Fitment integration",
    idempotencyKey: `fitment-price-${workorderId}`, requestHash: digest(workorderId),
  });
  if (labor.kind !== "saved") throw new Error(`Fixture labor snapshot failed: ${labor.kind}`);
  await query("update operational_workorders set status='mechanic_done',mechanic_done_at=now() where id=$1", [workorderId]);
  return { workorderId, installedAllocationId: allocation.rows[0].id };
}
