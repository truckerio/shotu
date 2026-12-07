import { createHash } from "node:crypto";
import { AuthError, resourceNotFound } from "../../auth/errors.js";
import { getPool, query } from "../pool.js";

const OPEN_STATES = ["open", "linked"];
export const SERVICE_PLAN_LINKABLE_WORKORDERS = ["open", "accepted", "in_progress"];
export const SERVICE_PLAN_PERFORMED_WORKORDERS = ["closed", "odoo_entered"];

export function servicePlanConflict(code, message) {
  return new AuthError(409, code, message);
}

export async function readServicePlanAsset({ companyId, assetId }, execute = query, lock = false) {
  const { rows } = await execute(`
    select asset.id, asset.company_id "companyId", asset.location_id "locationId",
      asset.customer_account_id "customerId", asset.unit_type "unitType",
      coalesce(nullif(asset.unit_no, ''), asset.name) "unitName"
    from assets asset
    where asset.company_id=$1 and asset.id=$2
    ${lock ? "for update" : ""}`, [companyId, assetId]);
  return rows[0] || null;
}

export async function readServicePlanCustomer({ companyId, customerId }, execute = query) {
  if (!customerId) return null;
  const { rows } = await execute(
    'select id, name from customer_directory_customers where company_id=$1 and id::text=$2',
    [companyId, customerId],
  );
  return rows[0] || null;
}

export async function listServicePlans({
  companyId, assetId, customerId, locationIds, inspectionLocationIds = [], workorderId = null,
}, execute = query) {
  if (!locationIds.length) return [];
  const { rows } = await execute(`
    select plan.*, origin.serial origin_serial, target.status linked_status,
      target.location_id linked_location_id, target.serial linked_serial,
      visit.started_at visit_started_at
    from vehicle_service_plans plan
    join assets asset on asset.company_id=plan.company_id and asset.id=plan.asset_id
    join operational_workorders origin on origin.company_id=plan.company_id and origin.id=plan.origin_workorder_id
    left join operational_workorders target on target.company_id=plan.company_id and target.id=plan.linked_workorder_id
      and target.asset_id=plan.asset_id
      and coalesce(nullif(target.form_data->>'customerAccountId',''), asset.customer_account_id::text)
          is not distinct from plan.customer_id::text
    left join lateral (
      select max(repair.started_at) started_at
      from (
        select job.started_at from operational_workorders job
        where job.company_id=plan.company_id and job.asset_id=plan.asset_id
          and job.location_id=any($4::uuid[]) and job.id<>plan.origin_workorder_id
          and job.status <> 'cancelled'
          and coalesce(nullif(job.form_data->>'customerAccountId',''), asset.customer_account_id::text)
              is not distinct from plan.customer_id::text
        union all
        select inspection.started_at from inspections inspection
        where inspection.company_id=plan.company_id and inspection.asset_id=plan.asset_id
          and inspection.location_id=any($7::uuid[]) and inspection.status <> 'cancelled'
          and asset.customer_account_id is not distinct from plan.customer_id
      ) repair
    ) visit on plan.state=any($5::text[])
    where plan.company_id=$1 and plan.asset_id=$2 and plan.customer_id is not distinct from $3::uuid
      and (asset.customer_account_id is null or asset.customer_account_id=plan.customer_id)
      and plan.origin_location_id=any($4::uuid[])
      and (plan.state=any($5::text[]) or $6 in (plan.origin_workorder_id,plan.linked_workorder_id))
    order by plan.created_at,plan.id`, [companyId, assetId, customerId, locationIds, OPEN_STATES, workorderId, inspectionLocationIds]);
  return rows;
}

export async function readServicePlanContextWorkorder(scope, execute, lock = false) {
  const { rows } = await execute(`
    select id, asset_id, location_id, status, form_data->>'customerAccountId' customer_id, started_at
    from operational_workorders where company_id=$1 and id=$2
    ${lock ? "for update" : ""}`, [scope.companyId, scope.workorderId]);
  return rows[0] || null;
}

export function assertServicePlanContext(workorder, asset, scope) {
  const workorderCustomerId = workorder?.customer_id || asset?.customerId || null;
  if (!asset || !workorder || workorder.asset_id !== scope.assetId || workorder.location_id !== scope.locationId
    || workorderCustomerId !== scope.customerId || (asset.customerId && asset.customerId !== scope.customerId)) {
    throw servicePlanConflict("SERVICE_PLAN_CONTEXT_CHANGED", "This workorder's vehicle or customer changed. Reload before saving.");
  }
}

function requestDigest(scope, command) {
  return createHash("sha256").update(JSON.stringify({
    workorderId:scope.workorderId, assetId:scope.assetId, customerId:scope.customerId, ...command,
  })).digest("hex");
}

export async function writeServicePlan(scope, command, prepare, { pool = getPool() } = {}) {
  const client = await pool.connect();
  const execute = client.query.bind(client);
  const requestHash = requestDigest(scope, command);
  const { companyId, workorderId, locationId, assetId, customerId, actorId } = scope;
  const { action, idempotencyKey, planId, expectedVersion, reason = null } = command;
  try {
    await execute("begin");
    await execute("select pg_advisory_xact_lock(hashtextextended($1,0))", [`vehicle-service-plan:${companyId}:${actorId}:${idempotencyKey}`]);
    const asset = await readServicePlanAsset(scope, execute, true);
    const workorder = await readServicePlanContextWorkorder(scope, execute, true);
    assertServicePlanContext(workorder, asset, scope);

    const { rows:[previous] } = await execute(`
      select request_sha256,plan_snapshot
      from vehicle_service_plan_events where company_id=$1 and actor_id=$2 and idempotency_key=$3`,
    [companyId, actorId, idempotencyKey]);
    if (previous) {
      if (previous.request_sha256 !== requestHash) {
        throw servicePlanConflict("SERVICE_PLAN_IDEMPOTENCY_CONFLICT", "This save was already used for different plan details.");
      }
      await execute("commit");
      return { plan:previous.plan_snapshot, replayed:true };
    }

    let updated;
    if (action === "create") {
      if (workorder.status === "cancelled") {
        throw servicePlanConflict("SERVICE_PLAN_ORIGIN_CANCELLED", "Use a workorder that has not been cancelled to plan service.");
      }
      const { description, policy, preset } = await prepare({ execute, client, workorder, asset });
      const { rows } = await execute(`
        insert into vehicle_service_plans
          (company_id,asset_id,customer_id,origin_location_id,origin_workorder_id,work_description,
           preset_version_id,preset_label,preset_version_number,due_policy,created_by_user_id,updated_by_user_id)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) returning *`,
      [companyId, assetId, customerId, locationId, workorderId, description, preset?.id,
        preset?.label, preset?.versionNumber, policy, actorId]);
      updated = rows[0];
    } else {
      const { rows:[plan] } = await execute(`
        select * from vehicle_service_plans
        where company_id=$1 and asset_id=$2 and customer_id is not distinct from $3::uuid and id=$4
          and origin_location_id=any($5::uuid[])
        for update`, [companyId, assetId, customerId, planId, scope.writableOriginLocations]);
      if (!plan) throw resourceNotFound("Service plan");
      const linked = !plan.linked_workorder_id || plan.linked_workorder_id === workorderId
        ? (plan.linked_workorder_id ? workorder : null)
        : await readServicePlanContextWorkorder({ companyId, workorderId:plan.linked_workorder_id }, execute, true);
      const activeLink = linked && linked.status !== "cancelled" && linked.asset_id === assetId
        && (linked.customer_id || asset.customerId || null) === customerId;
      if (plan.state === "linked" && activeLink && !scope.writableOriginLocations.includes(linked.location_id)) {
        throw resourceNotFound("Service plan");
      }
      if (plan.version !== expectedVersion) {
        throw servicePlanConflict("SERVICE_PLAN_STALE", "This plan changed. Reload it before applying your change.");
      }
      const change = await prepare({ execute, client, workorder, asset, plan, linked, activeLink });
      const { rows } = await execute(`
        update vehicle_service_plans
        set state=$3,linked_workorder_id=$4,due_policy=$5,version=version+1,updated_by_user_id=$6,updated_at=now()
        where company_id=$1 and id=$2 returning *`,
      [companyId, plan.id, change.state, change.linkedWorkorderId, change.policy || plan.due_policy, actorId]);
      updated = rows[0];
    }
    await execute(`
      insert into vehicle_service_plan_events
        (company_id,plan_id,version,actor_id,workorder_id,action,reason,idempotency_key,request_sha256,plan_snapshot)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [companyId, updated.id, updated.version, actorId, workorderId, action, reason, idempotencyKey, requestHash, updated]);
    await execute("commit");
    return { plan:updated, replayed:false };
  } catch (err) {
    await execute("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
