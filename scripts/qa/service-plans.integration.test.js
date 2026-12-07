import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { closePool, getPool } from "../../src/server/db/pool.js";
import { handleServicePlansApi } from "../../src/server/routes/service-plans.routes.js";
import { listDueVehicleServicePlans } from "../../src/server/modules/service-plans/service-plans.service.js";
import { seedVehicleServicePlans } from "./service-plans.fixture.js";

const runIntegration = process.env.RUN_VEHICLE_SERVICE_PLANS_INTEGRATION === "1";
const key = () => randomUUID();
const workorderPath = id => `/api/service-plans/workorders/${id}`;
const planPath = (workorderId, planId, action) => `${workorderPath(workorderId)}/${planId}/${action}`;
const vehiclePath = (assetId, locationId, customerId) => {
  const query = new URLSearchParams({ locationId });
  if (customerId) query.set("customerId", customerId);
  return `/api/service-plans/vehicles/${assetId}?${query}`;
};

async function request(context, method, path, body, now) {
  let response;
  try {
    const handled = await handleServicePlansApi({ method }, {}, new URL(path, "http://loopback.test"), {
      requestContext:context,
      readBody:async () => body,
      sendJson:(_res, status, result) => { response = { status, result }; },
    }, now ? { now:() => now } : {});
    assert.equal(handled, true);
  } catch (error) {
    if (!error.statusCode) throw error;
    response = { status:error.statusCode, result:{ code:error.code } };
  }
  return response;
}

test("vehicle service plans use canonical scope, persistence, policy and audit", { skip:!runIntegration }, async t => {
  const url = new URL(process.env.DATABASE_URL);
  assert.match(url.pathname, /^\/vehicle_service_plans_test_[a-f\d]{32}$/);
  assert.ok(["localhost","127.0.0.1","[::1]"].includes(url.hostname));
  const pool = getPool();
  t.after(closePool);
  const fixture = await seedVehicleServicePlans(pool);
  const { companyId, assetId, locationId, officeContext, mechanicContext, otherTenantContext, originId, unrelatedId, openId, customerId, otherCustomerId, presetVersionId } = fixture;
  const get = (id, context = officeContext) => request(context, "GET", workorderPath(id));
  const expectedScope = { assetId, customerId, locationId };
  const post = (id, body, context = officeContext, now) => request(context, "POST", workorderPath(id), { expectedScope, ...body }, now);
  const command = (id, plan, action, extra = {}, context = officeContext) => request(context, "POST", planPath(id, plan.id, action), {
    expectedVersion:plan.version, idempotencyKey:key(), expectedScope, ...extra,
  });

  async function legacyRows() {
    const { rows } = await pool.query(`
      select (select jsonb_agg(to_jsonb(job) order by id) from operational_workorders job where company_id=$1) jobs,
        (select jsonb_agg(to_jsonb(follow_up) order by id) from inspection_finding_follow_ups follow_up where company_id=$1) follow_ups,
        (select count(*)::int from customer_documents where company_id=$1) documents,
        (select count(*)::int from workorder_serialized_part_usages where company_id=$1) serialized,
        (select count(*)::int from workorder_aggregate_part_usages where company_id=$1) aggregate,
        (select count(*)::int from inventory_stock_movements where company_id=$1) movements`,
    [companyId]);
    return rows[0];
  }

  const before = await legacyRows();
  const replaySql = await readFile(new URL("../../src/server/db/migrations/226_vehicle_service_plans.sql", import.meta.url), "utf8");
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(replaySql);
    await client.query("commit");
  } finally {
    client.release();
  }
  assert.deepEqual(await legacyRows(), before);
  assert.deepEqual((await get(originId)).result.items, []);
  assert.equal((await get(originId)).result.canCreate, true);

  await t.test("auth, source and customer checks reject out-of-scope requests", async () => {
    const valid = { idempotencyKey:key(), policy:{ nextVisit:true }, description:"Test work" };
    assert.equal((await post(originId, valid, mechanicContext)).status, 404);
    assert.equal((await post(openId, valid, mechanicContext)).status, 403);
    assert.equal((await post(originId, valid, { ...officeContext, companyRoles:new Map(), sessionMode:"standard" })).status, 404);
    assert.equal((await get(originId, otherTenantContext)).status, 404);
    assert.equal((await get(originId, { ...officeContext, sessionMode:"kiosk" })).status, 403);
    assert.equal((await get(originId, { ...officeContext, locationIds:new Set([fixture.secondLocationId]) })).status, 404);
    const outside = await request(officeContext, "GET", vehiclePath(assetId, locationId, otherCustomerId));
    assert.equal(outside.status, 404);
    assert.equal((await post(originId, { ...valid, customerId:otherCustomerId })).status, 400);
    assert.equal((await post(originId, { ...valid, expectedScope:{ ...expectedScope, customerId:otherCustomerId } })).result.code, "SERVICE_PLAN_CONTEXT_CHANGED");
    assert.equal((await post(originId, { ...valid, policy:{ nextVisit:false, dueDate:"2026-02-30" } })).status, 400);
    assert.equal((await post(originId, { ...valid, presetVersionId:randomUUID() })).status, 409);
  });

  let saved;
  await t.test("closed-origin plan and pinned preset save once without changing legacy records", async () => {
    const presets = await request(officeContext, "GET", `${workorderPath(originId)}/presets`);
    assert.deepEqual(presets.result.items.map(item => item.id), [presetVersionId]);
    const input = { idempotencyKey:key(), policy:{ nextVisit:true }, presetVersionId };
    const requests = await Promise.all([post(originId, input), post(originId, input)]);
    assert.deepEqual(requests.map(response => response.status).sort(), [200,201]);
    saved = requests.find(response => response.status === 201).result.plan;
    assert.equal(saved.description, "QA saved service");
    assert.equal(saved.preset.versionNumber, 1);
    assert.equal(saved.version, 1);
    assert.equal(requests.find(response => response.status === 200).result.plan.id, saved.id);
    assert.equal((await post(originId, { ...input, description:"Changed content" })).result.code, "SERVICE_PLAN_IDEMPOTENCY_CONFLICT");
    const read = await get(openId);
    assert.equal(read.result.items[0].dueState, "upcoming");
    assert.equal(read.result.items[0].source.id, originId);
    assert.deepEqual(read.result.items[0].actions, ["link","defer","resolve","cancel"]);
    const mechanic = await get(openId, mechanicContext);
    assert.equal(mechanic.result.canCreate, false);
    assert.deepEqual(mechanic.result.items[0].actions, []);
    assert.equal(mechanic.result.items[0].source, null);
    const byVehicle = await request(officeContext, "GET", vehiclePath(assetId, locationId, customerId));
    assert.equal(byVehicle.result.items[0].id, saved.id);
    assert.deepEqual(await legacyRows(), before);
  });

  await t.test("only later confirmed visits are due, and a customer transfer hides old plans", async () => {
    const scope = { companyId, assetId, locationIds:[locationId], now:new Date("2030-08-02T12:00:00Z") };
    assert.deepEqual(await listDueVehicleServicePlans(scope), []);
    const [due] = await listDueVehicleServicePlans({ ...scope, visitStartedAt:"2030-08-02T12:00:00Z" });
    assert.equal(due.id, saved.id);
    assert.equal(due.dueState, "due");
    await pool.query("update assets set customer_account_id=$2 where id=$1", [assetId, otherCustomerId]);
    assert.equal((await get(openId)).result.unavailable, true);
    assert.deepEqual(await listDueVehicleServicePlans({ ...scope, customerId, visitStartedAt:"2030-08-02T12:00:00Z" }), []);
    await pool.query("update assets set customer_account_id=$2 where id=$1", [assetId, customerId]);
  });

  await t.test("link, cancel, verification, deferred mileage and audit keep source identity", async () => {
    assert.equal((await command(originId, saved, "link")).status, 409);
    assert.equal((await command(unrelatedId, saved, "link")).status, 409);
    const idem = key();
    const linked = await command(openId, saved, "link", { idempotencyKey:idem });
    assert.equal(linked.result.plan.status, "linked");
    assert.equal((await command(openId, saved, "link", { idempotencyKey:idem })).result.replayed, true);
    assert.equal((await command(openId, saved, "link")).result.code, "SERVICE_PLAN_STALE");
    assert.equal((await get(openId)).result.items[0].dueState, "repair_planned");
    assert.equal((await command(unrelatedId, linked.result.plan, "resolve", { reason:"Closed a different task" })).result.code, "SERVICE_PLAN_PERFORMANCE_UNCONFIRMED");
    assert.deepEqual(await legacyRows(), before);

    await pool.query(`update operational_workorders set status='cancelled',cancelled_at=now(),cancelled_by_user_id=$2,
      cancel_reason='QA cancellation' where id=$1`, [openId, fixture.officeId]);
    const cancelledRepair = (await get(originId)).result.items[0];
    assert.equal(cancelledRepair.status, "open");
    assert.equal(cancelledRepair.id, saved.id);
    assert.equal((await command(openId, linked.result.plan, "resolve", { reason:"Cancelled work" })).status, 409);

    const deferred = await command(originId, linked.result.plan, "defer", {
      reason:"Service interval extended",
      policy:{ nextVisit:false, additionalMiles:500, baselineMiles:9800, mileageVersion:fixture.mileage.version },
    });
    assert.equal(deferred.status, 200);
    assert.equal(deferred.result.plan.policy.dueMiles, 10300);
    assert.equal(deferred.result.plan.policy.baselineObservedAt, fixture.mileage.observedAt);
    const rejected = await command(originId, deferred.result.plan, "defer", {
      reason:"Wrong mileage version",
      policy:{ nextVisit:false, additionalMiles:200, baselineMiles:9800, mileageVersion:999 },
    });
    assert.equal(rejected.result.code, "SERVICE_PLAN_MILEAGE_CHANGED");
    const cancelled = (await command(originId, deferred.result.plan, "cancel", { reason:"QA cancellation" })).result.plan;
    assert.equal(cancelled.status, "cancelled");
    const reopened = (await command(originId, cancelled, "reopen", { reason:"Repair now needed" })).result.plan;
    assert.equal(reopened.status, "open");

    const nextWorkorderId = randomUUID();
    await pool.query(`insert into operational_workorders(id,company_id,serial,asset_id,location_id,created_by_user_id,status,started_at,form_data)
      values($1,$2,'QA-PLAN-NEXT-' || $1::uuid::text,$3,$4,$5,'in_progress',now(),jsonb_build_object('customerAccountId',$6::text))`,
    [nextWorkorderId, companyId, assetId, locationId, fixture.officeId, customerId]);
    const relinked = (await command(nextWorkorderId, reopened, "link")).result.plan;
    assert.equal(relinked.status, "linked");
    await pool.query("update operational_workorders set status='closed',closed_at=now() where id=$1", [nextWorkorderId]);
    assert.equal((await get(nextWorkorderId)).result.items[0].dueState, "verification_required");
    assert.equal((await command(unrelatedId, relinked, "resolve", { reason:"Wrong workorder" })).status, 409);
    const resolved = (await command(nextWorkorderId, relinked, "resolve", { reason:"Staff confirmed saved service performed" })).result.plan;
    assert.equal(resolved.status, "resolved");
    assert.deepEqual((await request(officeContext, "GET", vehiclePath(assetId, locationId))).result.items, []);

    const result = await pool.query("select version,actor_id,action,plan_snapshot from vehicle_service_plan_events where plan_id=$1 order by version", [saved.id]);
    assert.deepEqual(result.rows.map(event => event.action), ["create","link","defer","cancel","reopen","link","resolve"]);
    assert.equal(result.rows.at(-1).plan_snapshot.linked_workorder_id, nextWorkorderId);
    assert.ok(result.rows.every(event => event.actor_id === fixture.officeId));
    assert.deepEqual((await legacyRows()).follow_ups, before.follow_ups);
  });
  await t.test("only staff with write access to both shops can change an active cross-shop link", async () => {
    const otherLocationId = fixture.secondLocationId;
    const otherWorkorderId = randomUUID();
    const bothShopsOfficeId = randomUUID();
    await pool.query("insert into user_profiles(id,display_name) values($1,'QA office with both shops')", [bothShopsOfficeId]);
    await pool.query("insert into user_company_memberships(user_id,company_id,role) values($1,$2,'office')", [bothShopsOfficeId, companyId]);
    await pool.query("insert into user_location_memberships(user_id,company_id,location_id) values($1,$2,$3),($1,$2,$4)", [bothShopsOfficeId, companyId, locationId, otherLocationId]);
    const bothShops = {
      ...officeContext,
      actor:{ id:bothShopsOfficeId, role:"office" },
      locationIds:new Set([locationId, otherLocationId]),
    };
    await pool.query(`
      insert into operational_workorders(id,company_id,serial,asset_id,location_id,created_by_user_id,status,form_data)
      values($1,$2,'QA-PLAN-CROSS-SHOP-' || $1::uuid::text,$3,$4,$5,'open',jsonb_build_object('customerAccountId',$6::text))`,
    [otherWorkorderId, companyId, assetId, otherLocationId, bothShopsOfficeId, customerId]);
    const otherScope = { ...expectedScope, locationId:otherLocationId };
    async function saveAndLink(description) {
      const created = await post(originId, { idempotencyKey:key(), policy:{ nextVisit:true }, description });
      assert.equal(created.status, 201);
      const link = await command(otherWorkorderId, created.result.plan, "link", { expectedScope:otherScope }, bothShops);
      assert.equal(link.status, 200);
      return link.result.plan;
    }
    const linked = await saveAndLink("Cross-shop service to defer");
    const linkedForCancellation = await saveAndLink("Cross-shop service to cancel");
    const deferral = { reason:"Leave work until next visit", policy:{ nextVisit:true } };

    const hidden = (await get(originId)).result.items.find(item => item.id === linked.id);
    assert.equal(hidden.linkedWorkorder, null);
    const denied = await Promise.all([
      command(originId, linked, "defer", deferral),
      command(originId, linkedForCancellation, "cancel", { reason:"Cancel planned work" }),
    ]);
    assert.deepEqual(denied.map(response => response.status), [404,404]);
    assert.deepEqual(hidden.actions, []);
    const accessible = (await get(originId, bothShops)).result.items.find(item => item.id === linked.id);
    assert.equal(accessible.linkedWorkorder.id, otherWorkorderId);
    assert.equal(accessible.version, linked.version);
    assert.deepEqual(accessible.actions, ["defer","cancel"]);

    const deferred = await command(originId, linked, "defer", deferral, bothShops);
    assert.equal(deferred.status, 200);
    assert.equal(deferred.result.plan.status, "open");
    const cancelled = await command(originId, linkedForCancellation, "cancel", { reason:"Cancel planned work" }, bothShops);
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.result.plan.status, "cancelled");
  });

});
