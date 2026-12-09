import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const target = new URL(process.env.DATABASE_URL || "");
if (!["postgres:", "postgresql:"].includes(target.protocol)
    || !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)
    || !/^\/inspection_maintenance_test_[a-f0-9]{32}$/.test(target.pathname)
    || process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION !== "1") {
  throw new Error("Repair cost browser checks require the inspection runner's disposable loopback PostgreSQL database.");
}

const listener = createServer();
listener.listen(0, "127.0.0.1");
await once(listener, "listening");
const { port } = listener.address();
listener.close();
await once(listener, "close");
const base = `http://127.0.0.1:${port}`;
const storage = await mkdtemp(join(tmpdir(), "workorder-repair-costs-browser-"));
const blankEnvironment = join(storage, "empty.env");
await writeFile(blankEnvironment, "");
Object.assign(process.env, {
  HOST: "127.0.0.1", PORT: String(port), BETTER_AUTH_URL: base, AUTH_TRUSTED_ORIGINS: base,
  BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), NODE_ENV: "development",
  DOTENV_CONFIG_PATH: blankEnvironment, SAMSARA_SYNC_ON_STARTUP: "false", WORKORDER_STORAGE_DIR: storage,
});
const { seedInspectionMaintenanceBase } = await import("./inspection-maintenance-fixture.js");
const { getPool, closePool } = await import("../../src/server/db/pool.js");
const { auth } = await import("../../src/server/auth/auth.js");
const { currentAskContext } = await import("../../src/server/modules/ask/ask-access.js");
const { executeAskPlan } = await import("../../src/server/modules/ask/ask-analytics.service.js");
const pool = getPool();

const workorderId = randomUUID();
const laborId = randomUUID();
const laborRevisionId = randomUUID();
const partId = randomUUID();
const layerId = randomUUID();
const usageId = randomUUID();
const endpoint = `/api/workorders/${workorderId}/repair-costs`;
const workorderUrl = `${base}/?workorder=${workorderId}&section=parts`;
let app, browser, serverLog = "";

async function createCredential(profileId, role) {
  const username = `repairqa${role}${randomUUID().slice(0,8)}`;
  const password = randomBytes(24).toString("base64url");
  const email = `${username}@example.invalid`;
  const account = await auth.api.signUpEmail({
    body:{ username, displayUsername:username, name:`QA repair ${role}`, email, password },
  });
  await pool.query("update user_profiles set auth_user_id=$2,contact_email=$3 where id=$1",
    [profileId,account.user.id,email]);
  return { username,password };
}

async function seedWorkorder(fixture) {
  const {companyId,locationId,assetId,officeId,mechanicId} = fixture;
  await pool.query(`insert into operational_workorders(id,company_id,location_id,asset_id,serial,created_by_user_id,status,concern,closed_at,form_data)
    values($1,$2,$3,$4,'WO-REPAIR-COST-QA',$5,'closed','QA repair cost evidence','2026-12-03T18:00:00Z','{}')`,
  [workorderId,companyId,locationId,assetId,officeId]);
  await pool.query(`insert into workorder_mechanic_assignments(workorder_id,mechanic_user_id,assignment_role,assigned_by_user_id)
    values($1,$2,'primary',$3)`,[workorderId,mechanicId,officeId]);
  await pool.query(`insert into workorder_labor_entries(id,company_id,workorder_id,mechanic_user_id,minutes,work_date,created_by_user_id,request_hash)
    values($1,$2,$3,$4,90,'2026-12-02',$4,repeat('a',64))`,[laborId,companyId,workorderId,mechanicId]);
  await pool.query(`insert into workorder_labor_entry_revisions(id,company_id,workorder_id,entry_id,version,minutes,work_date,correction_reason,changed_by_user_id)
    values($1,$2,$3,$4,1,90,'2026-12-02','',$5)`,[laborRevisionId,companyId,workorderId,laborId,mechanicId]);
  await pool.query(`insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode)
    values($1,$2,'QAREPAIROIL','QA-REPAIR-OIL','QA repair oil','gal','quantity')`,[partId,companyId]);
  await pool.query(`insert into workorder_aggregate_part_usages(id,company_id,workorder_id,location_id,catalog_part_id,quantity,uom_code,tracking_mode,status,created_by_user_id,idempotency_key,request_hash,pending_at,consumed_at)
    values($1,$2,$3,$4,$5,2,'gal','quantity','consumed',$6,'qa-repair',repeat('a',64),'2026-12-02T18:00:00Z','2026-12-02T18:00:00Z')`,
  [usageId,companyId,workorderId,locationId,partId,officeId]);
  await pool.query(`insert into inventory_aggregate_cost_layers(id,company_id,location_id,catalog_part_id,source_kind,received_quantity,quantity_on_hand,uom_code,unit_cost,currency,received_at)
    values($1,$2,$3,$4,'reconciliation',2,0,'gal',4,'USD','2026-12-01T18:00:00Z')`,[layerId,companyId,locationId,partId]);
  await pool.query("insert into inventory_aggregate_usage_cost_allocations(company_id,usage_id,cost_layer_id,quantity,status) values($1,$2,$3,2,'consumed')",
    [companyId,usageId,layerId]);
}

async function waitForApp() {
  for (let n=0; n<120; n+=1) {
    if (app.exitCode!==null) throw new Error(`Disposable app exited: ${serverLog.slice(-2000)}`);
    try { if ((await fetch(`${base}/health/ready`)).ok) return; } catch {}
    await delay(100);
  }
  throw new Error(`Disposable app unavailable: ${serverLog.slice(-2000)}`);
}

async function signIn(credential,width) {
  const context = await browser.newContext({viewport:{width,height:900},locale:"en-US"});
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  await page.goto(base);
  await page.getByLabel("Username or email",{exact:true}).fill(credential.username);
  await page.locator("#login-password").fill(credential.password);
  const response = page.waitForResponse(result=>new URL(result.url()).pathname==="/api/auth/sign-in/username");
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  assert.equal((await response).status(),200);
  await page.locator("#login-password").waitFor({state:"hidden"});
  return page;
}

async function openPanel(page) {
  await page.goto(workorderUrl);
  const summary = page.getByText("Actual repair costs",{exact:true});
  await summary.waitFor();
  await summary.click();
  await page.getByRole("button",{name:"Cost evidence action"}).waitFor();
}

async function pick(page,label,option) {
  await page.getByRole("button",{name:label}).click();
  await page.getByRole("option",{name:option}).click();
}

async function submit(page,label,expectedStatus=200) {
  const response = page.waitForResponse(result=>new URL(result.url()).pathname===endpoint && result.request().method()==="POST");
  await page.getByRole("button",{name:label,exact:true}).click();
  const result = await response;
  const body = await result.json();
  assert.equal(result.status(),expectedStatus,JSON.stringify(body));
  return body;
}

async function fillAmount(page,label,amount,reference) {
  await page.getByLabel(label,{exact:true}).fill(amount);
  await page.getByLabel("Currency",{exact:true}).fill("USD");
  await page.getByLabel("Supporting document reference",{exact:true}).fill(reference);
}

const partsReviewed = "All parts use is accounted for in actual inventory records.";

async function fillReview(page) {
  await pick(page,"Cost evidence action","Review cost coverage");
  assert.equal(await page.getByLabel(partsReviewed).isChecked(),false);
  await page.getByLabel(partsReviewed).check();
  await page.getByLabel("All internal labor is accounted for in the work log and cost evidence.").check();
  await page.getByLabel("All outside repair bill lines and reversals are accounted for.").check();
  await page.getByLabel("Review reference or reason").fill("QA complete cost review");
}

async function report(fixture, metric="repair_cost_coverage") {
  const context = await currentAskContext(fixture.officeId,pool);
  const client = await pool.connect();
  try {
    await client.query("begin isolation level repeatable read read only");
    const result = await executeAskPlan({
      metric,groupBy:["vehicle"],filters:{vehicleId:fixture.assetId},currency:"USD",timezone:"UTC",
      period:{from:"2026-12-01",to:"2026-12-31"},
    },{companyId:fixture.companyId,locationIds:[fixture.locationId]},context,{client});
    assert.equal(result.tables?.length,1,JSON.stringify(result));
    return result.tables[0].rows[0];
  } finally {
    await client.query("rollback");
    client.release();
  }
}

async function stockSnapshot() {
  return (await pool.query(`select (select to_jsonb(u) from workorder_aggregate_part_usages u where id=$1) as usage,
    (select to_jsonb(l) from inventory_aggregate_cost_layers l where id=$2) as layer,
    (select to_jsonb(a) from inventory_aggregate_usage_cost_allocations a where usage_id=$1 and cost_layer_id=$2) as allocation,
    (select count(*)::integer from inventory_stock_movements) as movements`,[usageId,layerId])).rows[0];
}

async function checkWidth(page) {
  const width = await page.evaluate(()=>({
    viewport:document.documentElement.clientWidth,
    document:document.documentElement.scrollWidth,
    overflow:[...document.querySelectorAll('body *')].map(element=>({
      tag:element.tagName, className:typeof element.className==='string' ? element.className : '',
      right:Math.round(element.getBoundingClientRect().right),
    })).filter(element=>element.right>document.documentElement.clientWidth+1).slice(0,20),
  }));
  assert.ok(width.document<=width.viewport+1,JSON.stringify(width));
}

try {
  const fixture = await seedInspectionMaintenanceBase(pool);
  await seedWorkorder(fixture);
  const stockBefore = await stockSnapshot();
  const office = await createCredential(fixture.officeId,"office");
  const mechanic = await createCredential(fixture.mechanicId,"mechanic");
  app = spawn(process.execPath,["server.js"],{env:process.env,stdio:["ignore","pipe","pipe"]});
  app.stdout.on("data",chunk=>{serverLog+=chunk;});
  app.stderr.on("data",chunk=>{serverLog+=chunk;});
  await waitForApp();
  browser = await chromium.launch({headless:true});

  const original = await report(fixture);
  assert.deepEqual([original.value,original.knownSubtotal,original.laborMinutes],[null,"8.00","90"]);
  assert.equal((await report(fixture,"actual_labor_minutes")).value,"90");
  const desktop = await signIn(office,1440);
  await openPanel(desktop);
  await pick(desktop,"Cost evidence action","Record internal labor cost");
  await pick(desktop,"Actual work-log entry",/90 minutes/);
  await fillAmount(desktop,"Verified actual labor amount","45","QA verified labor payroll reference");
  assert.equal((await submit(desktop,"Save evidence")).version,1);

  await pick(desktop,"Cost evidence action","Record outside repair bill line");
  await desktop.getByLabel("Vendor",{exact:true}).fill("QA repair vendor");
  await desktop.getByLabel("Posted bill number").fill("QA-BILL-17");
  await desktop.getByLabel("Bill line identifier").fill("1");
  await desktop.getByLabel("This line covers outsourced repair services and excludes stock purchases.").check();
  await fillAmount(desktop,"Net bill line amount before tax","20","QA original vendor statement");
  const bill = (await submit(desktop,"Save evidence")).events[0];
  assert.equal((await report(fixture)).knownSubtotal,"73.00");
  await checkWidth(desktop);

  const mobile = await signIn(office,390);
  await openPanel(mobile);
  await mobile.getByText("QA-BILL-17",{exact:false}).waitFor();
  await pick(mobile,"Cost evidence action","Correct outside repair bill line");
  await pick(mobile,"Bill line to correct",/QA-BILL-17/);
  await fillAmount(mobile,"Corrected net amount before tax","31.25","QA reviewed vendor statement");
  await checkWidth(mobile);
  const fieldsetRight = await mobile.locator('.workorder-repair-costs fieldset').evaluate(element=>element.getBoundingClientRect().right);
  assert.ok(fieldsetRight<=390+1,`Repair cost correction fieldset extends to ${fieldsetRight}px`);
  assert.equal((await submit(mobile,"Save evidence")).events[0].correctsId,bill.id);
  assert.equal((await report(fixture)).knownSubtotal,"84.25");

  await pick(mobile,"Cost evidence action","Reverse outside repair bill line");
  await pick(mobile,"Bill line to reverse in full",/QA-BILL-17/);
  await mobile.getByLabel("Supporting document reference").fill("QA posted cancellation notice");
  const reverse = (await submit(mobile,"Save evidence")).events[0];
  assert.deepEqual([reverse.reversesId,reverse.amount],[bill.id,"31.2500"]);
  const pendingReview = await report(fixture);
  assert.deepEqual([pendingReview.value,pendingReview.knownSubtotal],[null,"53.00"]);

  await fillReview(mobile);
  // A second writer corrects the allocated batch cost without touching the
  // repair ledger version the Office form loaded.
  await pool.query(`insert into inventory_aggregate_cost_layer_revisions(company_id,cost_layer_id,version,unit_cost,currency,reason,created_by,idempotency_key,request_hash)
    values($1,$2,1,4.25,'USD','QA verified late source correction',$3,'qa-repair-price-revision',repeat('c',64))`,
  [fixture.companyId,layerId,fixture.officeId]);
  const conflict = await submit(mobile,"Save coverage review",409);
  assert.equal(conflict.code,"REPAIR_COST_SOURCE_CHANGED");
  await mobile.getByRole("alert").getByText("Repair cost evidence changed.",{exact:false}).waitFor();
  assert.equal(await mobile.getByRole("button",{name:"Save coverage review",exact:true}).isDisabled(),true);
  await pick(mobile,"Cost evidence action","Record outside repair bill line");
  await pick(mobile,"Cost evidence action","Review cost coverage");
  assert.equal(await mobile.getByRole("button",{name:"Save coverage review",exact:true}).isDisabled(),true);
  await mobile.getByRole("button",{name:"Reload evidence",exact:true}).click();
  await mobile.getByRole("button",{name:"Cost evidence action"}).waitFor({state:"visible"});
  await fillReview(mobile);
  assert.equal((await submit(mobile,"Save coverage review")).version,5);
  await openPanel(mobile);
  await mobile.getByText("QA complete cost review",{exact:false}).waitFor();
  await checkWidth(mobile);
  const complete = await report(fixture,"repair_total_cost");
  assert.deepEqual([complete.value,complete.partsAmount,complete.laborAmount,complete.vendorAmount,complete.completeJobs],
    ["53.50","8.50","45.00","0.00","1"]);

  await pool.query(`insert into workorder_manual_part_evidence(evidence_id,company_id,workorder_id,source_ordinal,original_part,original_hash)
    values($1,$2,$3,0,'{"partNo":"QA legacy actual use","qty":"1","uomCode":"ea"}',repeat('b',64))`,
  [randomUUID(),fixture.companyId,workorderId]);
  const incomplete = await report(fixture);
  assert.deepEqual([incomplete.value,incomplete.knownSubtotal,incomplete.partsUnknown],[null,"53.50","1"]);

  const mechanicPage = await signIn(mechanic,390);
  await mechanicPage.goto(workorderUrl);
  await mechanicPage.locator(".detail-context-bar").waitFor();
  assert.equal(await mechanicPage.getByText("Actual repair costs",{exact:true}).count(),0);
  const denied = await mechanicPage.request.get(`${base}${endpoint}`);
  assert.ok([403,404].includes(denied.status()), `mechanic cost-read returned ${denied.status()}`);
  const anonymous = await browser.newPage({viewport:{width:390,height:900}});
  await anonymous.goto(workorderUrl);
  await anonymous.getByRole("button",{name:"Sign in",exact:true}).waitFor();
  assert.equal(await anonymous.getByText("Actual repair costs",{exact:true}).count(),0);
  assert.equal((await anonymous.request.get(`${base}${endpoint}`)).status(),401);
  assert.deepEqual(await stockSnapshot(),stockBefore);
  console.log("Repair costs browser passed at 1440px and 390px. Office evidence survived reload, saved correction reversed the latest amount, stale source rejected with 409 until explicit re-review, Ask matched $53.50 and partial coverage, mechanic/anonymous cost access denied, physical stock fingerprint unchanged.");
} finally {
  await browser?.close();
  if (app && app.exitCode===null) {
    const closed=once(app,"exit");
    app.kill();
    await closed;
  }
  await closePool();
  await rm(storage,{recursive:true,force:true});
}
