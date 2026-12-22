import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PRODUCT_FAMILIES } from '../../../../shared/product-families.js';
import { readPurchaseReceiptRows } from '../reports/purchase-receipts.repo.js';
import { executeAskPurchasePricingPlan } from './ask-purchase-pricing.service.js';
import { ASK_CAPABILITIES, executeAskPlan } from './ask-analytics.service.js';

const database=process.env.ASK_TEST_DATABASE_URL;
test('purchase price and non-PO receipt capabilities remain explicit fixed sources',()=>{
 for(const metric of ['received_unit_cost','received_min_unit_cost','received_max_unit_cost','direct_received_quantity','direct_received_value']) assert.ok(ASK_CAPABILITIES[metric],metric);
 assert.equal(ASK_CAPABILITIES.direct_received_quantity.dimensions.includes('supplier'),false);
});

test('recorded unit prices weight quantities, preserve SKU and units, and exclude non-purchase stock', {skip:!database}, async()=>{
 const url=new URL(database);assert.ok(['localhost','127.0.0.1','[::1]'].includes(url.hostname) && /^\/ask_build_test_[a-f0-9]{32}$/.test(url.pathname));
 const db=new pg.Client({connectionString:database});await db.connect();
 const id=n=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
 const company=id(1),yard=id(2),otherYard=id(3),part=id(4),otherPart=id(5),supplier=id(6),otherSupplier=id(7),actor=id(8),foreign=id(9);
 const scope={companyId:company,locationIds:[yard,otherYard]};
 const context={actor:{id:actor},companyIds:new Set([company]),companyRoles:new Map([[company,'office']]),locationIds:new Set([yard,otherYard]),permissions:new Set(['inventory:cost-read']),sessionMode:'standard'};
 try {
  await db.query('begin');
  await db.query("set local statement_timeout='5s'");
  await db.query(`create temporary table inventory_purchase_delivery_lines(id uuid,company_id uuid,delivery_id uuid,purchase_line_id uuid,receipt_line_id uuid,outcome text,usable_quantity numeric,held_quantity numeric default 0,rejected_quantity numeric default 0,expected_quantity numeric default 0,uom_code text,reason text default '');
   create temporary table inventory_purchase_deliveries(id uuid,company_id uuid,order_id uuid,invoice_run_id uuid,location_id uuid,received_at timestamptz,reference text,status text,voided_at timestamptz);
   create temporary table inventory_purchase_lines(id uuid,company_id uuid,order_id uuid,catalog_part_id uuid,part_number text,description text,unit_price numeric);
   create temporary table inventory_purchase_orders(id uuid,company_id uuid,supplier_id uuid,number text,currency text,created_by uuid,location_id uuid);
   create temporary table inventory_suppliers(id uuid,company_id uuid,name text);
   create temporary table locations(id uuid,company_id uuid,name text);
   create temporary table parts_catalog(id uuid,company_id uuid,part_number text,manufacturer text,tracking_mode text);
   create temporary table user_profiles(id uuid,display_name text);
   create temporary table inventory_receipt_lines(id uuid,company_id uuid,receipt_id uuid,catalog_part_id uuid,quantity numeric,uom_code text,currency text,unit_cost numeric,line_total numeric,cost_source text);
   create temporary table local_inventory_receipts(id uuid,company_id uuid,location_id uuid,source_type text,status text,disposition text,posted_at timestamptz);
   create temporary table inventory_receipts(id uuid,company_id uuid,provider text,status text);
   create temporary table parts_catalog_reporting_families(company_id uuid,catalog_part_id uuid,family_code text);`);
  // Mirror the canonical identity indexes so large unrelated cohorts exercise
  // scope filtering rather than an artificial unindexed join workload.
  for(const table of ['inventory_purchase_deliveries','inventory_purchase_lines','inventory_purchase_orders','inventory_suppliers','locations','parts_catalog','inventory_receipt_lines','local_inventory_receipts','inventory_receipts']) await db.query(`create index on ${table}(company_id,id)`);
  await db.query('create index on inventory_purchase_delivery_lines(company_id,receipt_line_id); create index on user_profiles(id)');

  await db.query("insert into locations values($1,$3,'First yard'),($2,$3,'Second yard')",[yard,otherYard,company]);
  await db.query("insert into user_profiles values($1,'QA')",[actor]);
  await db.query("insert into parts_catalog values($1,$3,'OIL','Brand A','measured_bulk'),($2,$3,'COOLANT','Brand B','measured_bulk')",[part,otherPart,company]);
  await db.query("insert into inventory_suppliers values($1,$3,'First supplier'),($2,$3,'Second supplier')",[supplier,otherSupplier,company]);
  let counter=20;
  async function receipt({quantity,cost,currency='USD',uom='gal',receiptUom=uom,sku=part,shop=yard,vendor=supplier,date='2026-12-31T20:00:00Z',tenant=company}) {
   const order=id(counter++),line=id(counter++),delivery=id(counter++),receiptLine=id(counter++),deliveryLine=id(counter++);
   await db.query("insert into inventory_purchase_orders values($1,$2,$3,$4,'USD',$5,$6)",[order,tenant,vendor,order,actor,shop]);
   await db.query("insert into inventory_purchase_lines values($1,$2,$3,$4,$5,'QA product',1)",[line,tenant,order,sku,sku===part?'OIL':'COOLANT']);
   await db.query("insert into inventory_purchase_deliveries values($1,$2,$3,null,$4,$5,'QA receipt','posted')",[delivery,tenant,order,shop,date]);
   await db.query("insert into inventory_receipt_lines values($1,$2,$1,$3,$4,$5,$6,$7,null,'invoice_line')",[receiptLine,tenant,sku,quantity,receiptUom,currency,cost]);
   await db.query("insert into inventory_purchase_delivery_lines(id,company_id,delivery_id,purchase_line_id,receipt_line_id,outcome,usable_quantity,uom_code) values($1,$2,$3,$4,$5,'accepted',$6,$7)",[deliveryLine,tenant,delivery,line,receiptLine,quantity,uom]);
   return receiptLine;
  }
  await receipt({quantity:10,cost:2});await receipt({quantity:1,cost:9,date:'2027-01-01T20:00:00Z'});
  await receipt({quantity:5,cost:3,shop:otherYard,vendor:otherSupplier});
  await receipt({quantity:2,cost:null});await receipt({quantity:100,cost:100,receiptUom:'L'});
  await receipt({quantity:5,cost:1,sku:otherPart});await receipt({quantity:10,cost:50,currency:'EUR'});
  await receipt({quantity:1000,cost:999,tenant:foreign});
  const client={query:(sql,params)=>sql.includes('from companies')?Promise.resolve({rows:[{id:company,name:'QA'}]}):sql.includes('from locations')?Promise.resolve({rows:[{id:yard,company_id:company,name:'First yard'},{id:otherYard,company_id:company,name:'Second yard'}]}):db.query(sql,params)};
  const plan={metric:'received_unit_cost',groupBy:['supplier'],filters:{partId:part},period:{from:'2026-12-01',to:'2027-01-02'},timezone:'America/Los_Angeles',currency:'USD',order:'value_asc'};
  const run=overrides=>executeAskPlan({...plan,...overrides},scope,context,{client});
  const average=await run({});
  assert.deepEqual(average.tables?.[0].rows.map(row=>[row.supplier,row.value,row.unknownCount]),[['First supplier','2.6364','2'],['Second supplier','3.0000','0']]);
  assert.equal(average.metrics[0].value,'2.7500','Summary weights source quantities rather than supplier averages');
  assert.equal(average.metrics[0].unknownCount,'2');
  assert.equal(average.charts.find(chart=>chart.title.includes('by supplier')).points[0].filter.supplierId,supplier);
  assert.equal((await run({metric:'received_min_unit_cost'})).metrics[0].value,'2.0000');
  assert.equal((await run({metric:'received_max_unit_cost'})).metrics[0].value,'9.0000');
  const products=await run({groupBy:['part'],filters:{}});assert.equal(products.metrics.length,2,'Different SKU prices never form one average');
  const monthly=await run({groupBy:['month']});assert.deepEqual(monthly.tables[0].rows.map(row=>[row.month,row.value]),[['2026-12-01','2.3333'],['2027-01-01','9.0000']]);
  assert.deepEqual(monthly.charts[0].points[0].filter.period,{from:'2026-12-01',to:'2026-12-31'});
  assert.equal((await run({groupBy:['supplier'],filters:{}})).type,'unavailable','Price identity must be explicit');
  assert.equal((await run({currency:null})).type,'unavailable');
  const family=PRODUCT_FAMILIES.find(item=>item.code==='engine_oil');
  await db.query('insert into parts_catalog_reporting_families values($1,$2,$3)',[company,part,family.code]);
  const familyPrices=await run({groupBy:['part','supplier','week'],filters:{partFamilyId:family.id}});
  assert.equal(familyPrices.metrics.length,1);
  assert.equal(familyPrices.metrics[0].value,'2.7500');
  assert.ok(familyPrices.notices.some(notice=>notice.includes('Assigned catalog parts in scope: OIL')));
  const groupedFamily=await run({groupBy:['partFamily']});
  assert.deepEqual(groupedFamily.tables[0].rows.map(row=>[row.partFamilyId,row.value]),[[family.id,'2.7500']]);

  async function direct({quantity=3,cost=4,status='posted',disposition='accepted',provider='local_direct',source='direct',duplicate=false,shop=yard,tenant=company}) {
   const rid=id(counter++),rlid=id(counter++);
   await db.query("insert into local_inventory_receipts values($1,$2,$3,$4,$5,$6,'2026-12-15Z')",[rid,tenant,shop,source,status,disposition]);
   await db.query("insert into inventory_receipts values($1,$2,$3,'confirmed')",[rid,tenant,provider]);
   await db.query("insert into inventory_receipt_lines values($1,$2,$3,$4,$5,'gal','USD',$6,null,'manual')",[rlid,tenant,rid,part,quantity,cost]);
   if(duplicate) await db.query("insert into inventory_purchase_delivery_lines(id,company_id,delivery_id,receipt_line_id,usable_quantity,uom_code) select $1,$2,id,$3,3,'gal' from inventory_purchase_deliveries where company_id=$2 limit 1",[id(counter++),tenant,rlid]);
  }
  await direct({});await direct({quantity:2,cost:null});await direct({quantity:100,disposition:'held'});await direct({quantity:100,status:'reversed'});await direct({quantity:100,source:'invoice'});await direct({quantity:100,provider:'local_count'});await direct({quantity:100,duplicate:true});await direct({quantity:100,tenant:foreign});
  const physical=await run({metric:'direct_received_quantity',groupBy:['yard','month'],order:null});assert.deepEqual(physical.tables?.[0].rows.map(row=>[row.yardId,row.month,row.value]),[[yard,'2026-12-01','5']]);
  const known=await run({metric:'direct_received_value',groupBy:[],order:null});assert.deepEqual([known.metrics[0].value,known.metrics[0].unknownCount],['12.00','1']);
  assert.equal((await run({metric:'direct_received_quantity',filters:{supplierId:supplier},groupBy:[]})).type,'unavailable');
  const denied={...context,companyIds:new Set([foreign]),companyRoles:new Map([[foreign,'office']])};
  await assert.rejects(executeAskPlan(plan,scope,denied,{client}),error=>error.statusCode===404);
  await db.query(`with added as (
    insert into inventory_receipt_lines(id,company_id,receipt_id,catalog_part_id,quantity,uom_code,currency,unit_cost)
    select gen_random_uuid(),$1,gen_random_uuid(),$2,1,'gal','USD',1 from generate_series(1,5100) returning id
   ) insert into inventory_purchase_delivery_lines(id,company_id,delivery_id,purchase_line_id,receipt_line_id,outcome,usable_quantity,uom_code)
   select gen_random_uuid(),$1,template.delivery_id,template.purchase_line_id,added.id,'accepted',1,'gal'
   from added cross join (select dl.delivery_id,dl.purchase_line_id from inventory_purchase_delivery_lines dl
     join inventory_purchase_lines pl on pl.id=dl.purchase_line_id where pl.catalog_part_id=$2 limit 1) template`,[company,otherPart]);
  const narrowFamily=await run({groupBy:['part'],filters:{partFamilyId:family.id}});
  assert.equal(narrowFamily.metrics?.[0].value,'2.7500','Unrelated products cannot exhaust a narrow reviewed-family query before filtering');
  await db.query(`with added as (
    insert into inventory_receipt_lines(id,company_id,receipt_id,catalog_part_id,quantity,uom_code,currency,unit_cost)
    select gen_random_uuid(),$1,gen_random_uuid(),$2,1,'gal','EUR',50 from generate_series(1,5100) returning id
   ) insert into inventory_purchase_delivery_lines(id,company_id,delivery_id,purchase_line_id,receipt_line_id,outcome,usable_quantity,uom_code)
   select gen_random_uuid(),$1,template.delivery_id,template.purchase_line_id,added.id,'accepted',1,'gal'
   from added cross join (select dl.delivery_id,dl.purchase_line_id from inventory_purchase_delivery_lines dl
     join inventory_purchase_lines pl on pl.id=dl.purchase_line_id where pl.catalog_part_id=$2 limit 1) template`,[company,part]);
  assert.equal((await run({})).metrics?.[0].value,'2.7500','Other currencies cannot exhaust the selected USD price query');
  await db.query("insert into local_inventory_receipts values($1,$2,$3,'direct','posted','accepted','2026-12-15Z');",[id(998),company,yard]);
  await db.query("insert into inventory_receipts values($1,$2,'local_direct','confirmed')",[id(998),company]);
  await db.query("insert into inventory_receipt_lines values($1,$2,$3,$4,7,'gal','EUR',2,null,'manual')",[id(999),company,id(998),part]);
  assert.equal((await run({metric:'direct_received_quantity',groupBy:[],order:null})).metrics[0].value,'12','Physical stock quantity does not depend on inherited cost currency');
  const emptySet=await readPurchaseReceiptRows(client,{period:plan.period,timezone:plan.timezone,filters:{}},{companyId:company,locationIds:[yard,otherYard]},{catalogPartIds:[]});
  assert.deepEqual(emptySet.rows,[],'Empty membership cannot broaden to all parts');
  await receipt({quantity:1,cost:2,currency:null});
  const unknownCurrency=await run({});
  const unknownGroup=unknownCurrency.metrics.find(metric=>metric.unit==='Unknown currency / gal');
  assert.equal(unknownGroup.value,null);assert.equal(unknownGroup.unknownCount,'1');
  assert.equal(unknownCurrency.tables[0].rows.at(-1).value,null,'Missing currency cannot sort ahead of comparable prices');


 } finally {await db.query('rollback');await db.end();}
});


test('new receipt reports reject unsupported currency and malformed filters before reading source rows',async()=>{
 const base={metric:'received_unit_cost',groupBy:['part'],filters:{},period:{from:'2026-12-01',to:'2026-12-31'},timezone:'UTC',currency:'USD'};
 const dependencies={client:{query:()=>assert.fail('Invalid plan cannot read receipt data')}};
 for(const invalid of [{...base,currency:'usd'},{...base,filters:[]},{...base,timezone:'bad-zone'},{...base,groupBy:['day','month']}]) assert.equal((await executeAskPurchasePricingPlan(invalid,{},null,dependencies)).type,'unavailable');
});

test('currency clarification retains the newly requested report instead of falling back to an older day report', {skip:!database || process.env.DATABASE_URL!==database}, async()=>{
 const url=new URL(database);assert.ok(['localhost','127.0.0.1','[::1]'].includes(url.hostname) && /^\/ask_build_test_[a-f0-9]{32}$/.test(url.pathname));
 const {randomUUID}=await import('node:crypto');
 const {handleAskApi}=await import('../../routes/ask.routes.js');
 const {currentAskContext}=await import('./ask-access.js');
 const {askWorkerDependencies}=await import('./ask-service.js');
 const {processAskRun}=await import('./ask-worker.js');
 const {claimAskRun}=await import('../../db/repositories/ask.repo.js');
 const {closePool}=await import('../../db/pool.js');
 const pool=new pg.Pool({connectionString:database});
 const suffix=randomUUID(),authId=`currency-${suffix}`;
 const seed=async(sql,params)=>(await pool.query(sql,params)).rows[0].id;
 async function request(method,path,body,context) {
  const result={},res={setHeader(){},writeHead(status,headers){result.status=status;result.headers=headers;},end(bytes){result.bytes=bytes;}};
  const helpers={requestContext:context,readBody:async()=>body,sendJson(_res,status,payload){result.status=status;result.body=payload;}};
  assert.equal(await handleAskApi({method},res,new URL('http://localhost'+path),helpers,{pool}),true);return result;
 }
 try {
  await pool.query('insert into auth_user(id,name,email) values($1,$2,$3)',[authId,'Currency QA',`${suffix}@example.test`]);
  const actor=await seed('insert into user_profiles(auth_user_id,display_name) values($1,$2) returning id',[authId,'Currency QA']);
  const company=await seed('insert into companies(slug,name) values($1,$2) returning id',[`currency-${suffix}`,'Currency QA']);
  const shop=await seed('insert into locations(company_id,name) values($1,$2) returning id',[company,'First currency yard']);
  const shop2=await seed('insert into locations(company_id,name) values($1,$2) returning id',[company,'Second currency yard']);
  await pool.query("insert into user_company_memberships(user_id,company_id,role) values($1,$2,'office')",[actor,company]);
  await pool.query('insert into user_location_memberships(user_id,company_id,location_id) values($1,$2,$3),($1,$2,$4)',[actor,company,shop,shop2]);
  const oil=await seed("insert into parts_catalog(company_id,normalized_part_number,part_number,description,uom_code,tracking_mode) values($1,'CURRENCYOIL','CURRENCY-OIL','Engine oil','gal','measured_bulk') returning id",[company]);
  const def=await seed("insert into parts_catalog(company_id,normalized_part_number,part_number,description,uom_code,tracking_mode) values($1,'CURRENCYDEF','CURRENCY-DEF','DEF','gal','measured_bulk') returning id",[company]);
  const supplier=await seed("insert into inventory_suppliers(company_id,name) values($1,'Currency supplier') returning id",[company]);
  for(const [index,location,cost] of [[0,shop,2],[1,shop2,3]]) {
   const order=await seed("insert into inventory_purchase_orders(company_id,location_id,supplier_id,created_by,number,currency) values($1,$2,$3,$4,$5,'USD') returning id",[company,location,supplier,actor,`CURRENCY-${index}-${suffix}`]);
   const line=await seed("insert into inventory_purchase_lines(company_id,order_id,catalog_part_id,part_number,description,uom_code,quantity,unit_price) values($1,$2,$3,'CURRENCY-OIL','Oil','gal',2,$4) returning id",[company,order,oil,cost]);
   const receipt=await seed("insert into inventory_receipts(company_id,location_id,provider,idempotency_key,provider_marker,created_by,status,confirmed_at) values($1,$2,'local_direct',$3,$3,$4,'confirmed','2026-12-15Z') returning id",[company,location,randomUUID(),actor]);
   const receiptLine=await seed("insert into inventory_receipt_lines(company_id,receipt_id,line_index,catalog_part_id,product_external_id,part_number,quantity,uom_code,tracking_mode,currency,unit_cost) values($1,$2,0,$3,'local:currency','CURRENCY-OIL',2,'gal','aggregate','USD',$4) returning id",[company,receipt,oil,cost]);
   const delivery=await seed("insert into inventory_purchase_deliveries(company_id,order_id,location_id,received_by,idempotency_key,request_hash,received_at) values($1,$2,$3,$4,$5,repeat('a',64),'2026-12-15Z') returning id",[company,order,location,actor,randomUUID()]);
   await pool.query("insert into inventory_purchase_delivery_lines(company_id,delivery_id,purchase_line_id,receipt_line_id,outcome,expected_quantity,actual_quantity,usable_quantity,uom_code) values($1,$2,$3,$4,'accepted',2,2,2,'gal')",[company,delivery,line,receiptLine]);
  }
  let context=await currentAskContext(actor,pool);
  const create=async()=>{const result=await request('POST','/api/ask/conversations',{companyId:company,locationIds:[shop],timezone:'UTC',period:{from:'2026-12-01',to:'2026-12-31'}},context);assert.equal(result.status,201);return result.body.conversation.id;};
  async function ask(conversation,text,interpret) {
   const post=await request('POST',`/api/ask/conversations/${conversation}/messages`,{text,clientMessageId:randomUUID()},context);assert.equal(post.status,202);
   await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret}));
   return request('GET',`/api/ask/runs/${post.body.run.id}`,null,context);
  }
  const conversation=await create();
  const old={metrics:['received_quantity'],groupBy:['day'],entitySearch:[{kind:'part',text:'CURRENCY-DEF'}],period:{from:'2026-12-03',to:'2026-12-03'},currency:null,clarification:null};
  const prior=await ask(conversation,'Show CURRENCY-DEF received on 2026-12-03.',async()=>old);assert.equal(prior.body.run.result.plan.filters.partId,def);
  const requested={metrics:['received_min_unit_cost'],groupBy:['yard','supplier'],entitySearch:[{kind:'part',text:'CURRENCY-OIL'}],period:{from:'2026-12-01',to:'2026-12-31'},currency:null,clarification:null,order:'value_asc'};
  const question='For exact part CURRENCY-OIL, show lowest recorded received unit price by yard and supplier, cheapest first, from 2026-12-01 to 2026-12-31 across every yard.';
  const prompt=await ask(conversation,question,async()=>requested);
  assert.equal(prompt.body.run.result.type,'clarification');
  assert.equal(prompt.body.run.result.pending.requiredField,'currency');
  assert.equal(prompt.body.run.result.pending.accessPlan.filters.partId,oil);
  assert.deepEqual(new Set(prompt.body.run.result.pending.accessPlan.locationIds),new Set([shop,shop2]));
  const invalid=await ask(conversation,'XYZ',()=>assert.fail('A currency answer must not re-plan the older report'));
  assert.equal(invalid.body.run.result.type,'clarification');assert.deepEqual(invalid.body.run.result.pending.accessPlan,prompt.body.run.result.pending.accessPlan);
  const answer=await ask(conversation,'USD',()=>assert.fail('An ISO currency answer must reuse the pending report'));
  const result=answer.body.run.result;assert.equal(result.type,'report');assert.equal(result.plan.metric,'received_min_unit_cost');assert.equal(result.plan.currency,'USD');assert.equal(result.plan.filters.partId,oil);assert.deepEqual(result.plan.period,requested.period);assert.deepEqual(new Set(result.plan.locationIds),new Set([shop,shop2]));assert.deepEqual(result.report.tables[0].rows.map(row=>row.value),['2.0000','3.0000']);
  const csv=await request('GET',`/api/ask/runs/${answer.body.run.id}/export?format=csv`,null,context);assert.equal(csv.status,200);assert.match(csv.bytes.toString(),/2026-12-01/);assert.match(csv.bytes.toString(),/3\.0000/);
  for(const metric of ['repair_known_parts_cost','consumed_known_cost']) {
   const costConversation=await create();
   const interpretation={...requested,metrics:[metric],groupBy:['yard','vehicle'],entitySearch:metric==='consumed_known_cost'?[{kind:'part',text:'CURRENCY-OIL'}]:[],order:null};
   const missing=await ask(costConversation,'Show recorded repair or usage cost for every yard.',async()=>interpretation);
   assert.equal(missing.body.run.result.type,'clarification',metric);assert.equal(missing.body.run.result.pending.requiredField,'currency');
   const resumed=await ask(costConversation,'Use USD please',()=>assert.fail('Required cost currency should not call the provider'));
   assert.equal(resumed.body.run.result.type,'report',metric);assert.equal(resumed.body.run.result.plan.metric,metric);assert.equal(resumed.body.run.result.plan.currency,'USD');assert.deepEqual(new Set(resumed.body.run.result.plan.locationIds),new Set([shop,shop2]));
  }
  const revokedConversation=await create();const pending=await ask(revokedConversation,question,async()=>requested);assert.equal(pending.body.run.result.type,'clarification');
  await pool.query('update user_location_memberships set active=false where user_id=$1 and location_id=$2',[actor,shop2]);context=await currentAskContext(actor,pool);
  assert.equal((await request('GET',`/api/ask/runs/${pending.body.run.id}`,null,context)).status,404);
  const denied=await ask(revokedConversation,'USD',()=>assert.fail('Revoked pending scope cannot call the provider'));assert.equal(denied.body.run.status,'failed');assert.equal(denied.body.run.result,null);
  await pool.query('update user_location_memberships set active=true where user_id=$1 and location_id=$2',[actor,shop2]);
  await pool.query("update user_company_memberships set role='mechanic' where user_id=$1 and company_id=$2",[actor,company]);context=await currentAskContext(actor,pool);
  assert.equal((await request('GET',`/api/ask/runs/${pending.body.run.id}`,null,context)).status,403);
  const roleDenied=await ask(revokedConversation,'USD',()=>assert.fail('Revoked financial role cannot call the provider'));assert.equal(roleDenied.body.run.status,'failed');assert.equal(roleDenied.body.run.result,null);
 } finally {await pool.end();await closePool();}
});
