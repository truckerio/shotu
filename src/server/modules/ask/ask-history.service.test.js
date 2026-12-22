import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {authorizeAskHistoryAccess,executeAskHistoryPlan} from './ask-history.service.js';

const database = process.env.ASK_TEST_DATABASE_URL;

test('unattributed Odoo archive requires current company Admin and all active yards', async () => {
  const plan = {metric:'odoo_service_order_count'};
  const authorized = {companyId:'company',role:'admin',locations:[{id:'a'}]};
  const dependencies = {client:{query:async()=>({rows:[{count:2}]})}};
  await assert.rejects(()=>authorizeAskHistoryAccess(plan,{...authorized,role:'office'},null,dependencies),{code:'ASK_HISTORY_FORBIDDEN'});
  await assert.rejects(()=>authorizeAskHistoryAccess(plan,authorized,null,dependencies),{code:'ASK_HISTORY_SCOPE_REQUIRED'});
  await authorizeAskHistoryAccess(plan,{...authorized,locations:[{id:'a'},{id:'b'}]},null,dependencies);
});

test('migrated archive counts saved records separately by date proof and lists only ordered goods quantities', {skip:!database}, async () => {
  const candidate = new URL(database);
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(candidate.hostname) && /^\/ask_build_test_[a-f0-9]{32}$/.test(candidate.pathname));
  const client = new pg.Client({connectionString:database});
  await client.connect();
  const companyId = randomUUID(), otherCompanyId = randomUUID(), locationId = randomUUID();
  const actorId = randomUUID(), workorderId = randomUUID(), otherLocationId = randomUUID();
  try {
    await client.query('begin');
    await client.query("insert into companies(id,slug,name) values($1,$2,'Odoo QA'),($3,$4,'Other Odoo QA')",[companyId,`odoo-${companyId}`,otherCompanyId,`odoo-${otherCompanyId}`]);
    await client.query("insert into locations(id,company_id,name) values($1,$2,'Odoo fixture yard'),($3,$4,'Second yard')",[locationId,companyId,otherLocationId,companyId]);
    await client.query("insert into user_profiles(id,display_name) values ($1,'Odoo history QA')",[actorId]);
    await client.query("insert into operational_workorders(id,company_id,serial,location_id,created_by_user_id) values($1,$2,$3,$4,$5)",[workorderId,companyId,`ODOO-${workorderId}`,locationId,actorId]);
    await client.query("insert into odoo_entry_status(workorder_id,external_id) values($1,'already-native')",[workorderId]);
    const {rows:[completed,recorded]} = await client.query(`insert into service_history_orders(company_id,source_provider,external_id,reference,status,completed_at,recorded_at,completion_date_kind)
      values($1,'odoo','completed','S1','sale','2026-12-02Z','2026-12-01Z','verified_completed'),
      ($1,'odoo','recorded','S2','sale',null,'2026-12-03Z','recorded'),
      ($1,'odoo','already-native','S3','done','2026-12-03Z','2026-12-03Z','verified_completed'),
      ($2,'odoo','recorded','Other tenant','sale',null,'2026-12-03Z','recorded')
      returning id`,[companyId,otherCompanyId]);
    await client.query(`insert into service_history_lines(company_id,service_order_id,external_id,line_kind,quantity,uom)
      values($1,$2,'1','goods',3.25,'gal'),($1,$3,'2','goods',2,'ea'),($1,$3,'3','service',99,'hr'),($1,$3,'4','goods',null,'ea'),($1,$3,'5','goods',400,'')`,
    [companyId,completed.id,recorded.id]);
    const authorized = {companyId,company:{name:'Odoo QA'},role:'admin',locations:[{id:locationId},{id:otherLocationId}]};
    const baseline = {groupBy:['day'],filters:{},period:{from:'2026-12-01',to:'2026-12-31'},timezone:'UTC'};
    const count = await executeAskHistoryPlan({...baseline,metric:'odoo_service_order_count'},authorized,null,{client});
    assert.deepEqual(count.scope.locations,[]);
    assert.deepEqual(count.recordLinks.map(x=>[x.label,x.target.id,x.target.assetId]),[['S1',completed.id,null],['S2',recorded.id,null]]);
    assert.deepEqual(count.tables[0].rows.map(row=>[row.day,row.value,row.completedCount,row.recordedCount]),[
      ['2026-12-02','1','1','0'],['2026-12-03','1','0','1'],
    ]);
    const parts = await executeAskHistoryPlan({...baseline,metric:'odoo_listed_part_quantity'},authorized,null,{client});
    assert.deepEqual(Object.fromEntries(parts.tables[0].rows.map(row=>[row.unit,[row.value,row.unknownCount]])),{gal:['3.2500','0'],ea:['2.0000','1'],'Unknown unit':[null,'1']});
    assert.deepEqual(parts.recordLinks.map(x=>x.target.id),[completed.id,recorded.id]);
    assert.deepEqual(parts.recordLinks[0].target.serviceLines,['Part · 3.25 gal']);
    await client.query(`insert into service_history_lines(company_id,service_order_id,external_id,line_kind,quantity,uom)
      select $1,$2,'extra-'||n,'goods',1,'gal' from generate_series(1,9) n`,[companyId,completed.id]);
    const extended=await executeAskHistoryPlan({...baseline,metric:'odoo_service_order_count'},authorized,null,{client});
    assert.equal(extended.recordLinks[0].target.serviceLines.length,10);
    assert.match(parts.notices.join(' '),/do not establish part installation, consumption, or cost/);
  } finally {
    await client.query('rollback');
    await client.end();
  }
});
