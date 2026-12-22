import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { operationalRecordSources, searchOperationalRecords } from './ask-operational-record-sources.js';
import { lookupAskRecords, authorizeAskRecordResult } from './ask-record-lookup.js';
import { explicitRecordQuery } from './ask-record-query.js';
import { currentAskContext } from './ask-access.js';
import { handleAskApi } from '../../routes/ask.routes.js';
import { askWorkerDependencies, executeAskQuestion } from './ask-service.js';
import { processAskRun } from './ask-worker.js';
import { claimAskRun } from '../../db/repositories/ask.repo.js';
import { saveLocationWorkorderPolicy } from '../../db/repositories/workorder-policies.repo.js';
import { readInbound } from '../../db/repositories/inventory-inbound.repo.js';
import { closePool } from '../../db/pool.js';

const url = process.env.ASK_TEST_DATABASE_URL;
function safe() { try { const u = new URL(url); return ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) && /^\/ask_build_test_[a-f0-9]{32}$/.test(u.pathname) && process.env.DATABASE_URL === url; } catch { return false; } }

test('operational record projections never spread internal source fields', () => {
  const row = { id: randomUUID(), companyId: randomUUID(), locationId: randomUUID(), partId: randomUUID(), revisionId: randomUUID(), documentId: randomUUID(), occurred: '2026-12-06', actor_id: 'private actor', request_hash: 'private hash', source_provenance: { secret: 'private provenance' } };
  for (const source of Object.values(operationalRecordSources)) {
    const publicRow = source.project(row);
    assert.doesNotMatch(JSON.stringify(publicRow), /private actor|private hash|private provenance/);
  }
});

test('operational record lookups use scoped stored evidence and reauthorize snapshots', { skip: !safe() }, async t => {
  const pool = new pg.Pool({ connectionString: url });
  const seed = async (sql, values = []) => (await pool.query(sql, values)).rows[0]?.id;
  const suffix = randomUUID().slice(0, 8);
  const now = '2026-12-06T18:00:00Z';
  let context;
  const request = async (method, path, body) => {
    const result = {};
    const res = { setHeader() {}, writeHead(status) { result.status = status; }, end(bytes) { result.bytes = bytes; } };
    const helpers = { requestContext: context, readBody: async () => body, sendJson(_res, status, payload) { result.status = status; result.body = payload; } };
    assert.equal(await handleAskApi({ method }, res, new URL('http://localhost' + path), helpers, { pool }), true);
    return result;
  };
  try {
    const company = await seed("insert into companies(slug,name) values($1,'Operational Ask QA') returning id", ['ask-ops-' + suffix]);
    const foreign = await seed("insert into companies(slug,name) values($1,'Foreign operational QA') returning id", ['ask-ops-other-' + suffix]);
    const auth = 'ask-ops-' + suffix;
    await pool.query("insert into auth_user(id,name,email) values($1,'Operational Ask QA',$2)", [auth, auth + '@example.test']);
    const profile = await seed("insert into user_profiles(auth_user_id,display_name) values($1,'Operational Ask QA') returning id", [auth]);
    const shop = await seed("insert into locations(company_id,name) values($1,'Operational visible shop') returning id", [company]);
    const outside = await seed("insert into locations(company_id,name) values($1,'Operational excluded shop') returning id", [company]);
    const foreignShop = await seed("insert into locations(company_id,name) values($1,'Foreign secret shop') returning id", [foreign]);
    await pool.query("insert into user_company_memberships(user_id,company_id,role) values($1,$2,'office')", [profile, company]);
    await pool.query('insert into user_location_memberships(user_id,company_id,location_id) values($1,$2,$3)', [profile, company, shop]);
    context = await currentAskContext(profile, pool);
    const customer = await seed("insert into customer_directory_customers(company_id,name,created_by_user_id,updated_by_user_id) values($1,'Operational Fleet',$2,$2) returning id", [company, profile]);
    const asset = await seed("insert into assets(company_id,location_id,unit_type,unit_no,customer_account_id) values($1,$2,'Truck','OPS-TRUCK',$3) returning id", [company, shop, customer]);
    const fillAsset = await seed("insert into assets(company_id,location_id,unit_type,unit_no) values($1,$2,'Truck','OPS-FILL') returning id", [company, shop]);
    const trailer = await seed("insert into assets(company_id,location_id,unit_type,unit_no) values($1,$2,'Trailer','OPS-TRAILER') returning id", [company, shop]);
    const workorder = await seed("insert into operational_workorders(company_id,location_id,serial,asset_id,concern,created_by_user_id) values($1,$2,$3,$4,'Recorded concern',$5) returning id", [company, shop, 'OPS-WO-' + suffix, asset, profile]);
    const supplier = await seed("insert into inventory_suppliers(company_id,name,contact) values($1,'Operational supplier','Office contact') returning id", [company]);
    await seed("insert into inventory_suppliers(company_id,name) values($1,'Foreign supplier secret') returning id", [foreign]);
    const part = await seed("insert into parts_catalog(company_id,normalized_part_number,part_number,description,tracking_mode,uom_code) values($1,'ops-part','OPS-PART','Operational fixture','serialized','ea') returning id", [company]);
    const liquid = await seed("insert into parts_catalog(company_id,normalized_part_number,part_number,description,tracking_mode,uom_code) values($1,'ops-def','OPS-DEF','Explicit fill fixture','measured_bulk','gal') returning id", [company]);
    await pool.query("update operational_workorders set diagnosis='Verified split hose',work_performed='Replaced recorded hose' where id=$1", [workorder]);
    await pool.query("insert into workorder_aggregate_part_usages(company_id,workorder_id,location_id,catalog_part_id,quantity,uom_code,status,repair_order,created_by_user_id,idempotency_key,request_hash,tracking_mode) values($1,$2,$3,$4,2,'gal','reserved','Recorded reserved supply',$5,$6,repeat('a',64),'measured_bulk')", [company,workorder,shop,liquid,profile,'ops-usage-'+suffix]);
    const plan = await seed("insert into vehicle_service_plans(company_id,asset_id,customer_id,origin_location_id,origin_workorder_id,work_description,due_policy,created_by_user_id,updated_by_user_id,created_at) values($1,$2,$3,$4,$5,'Inspect recorded air leak','{\"trigger\":\"next_visit\"}',$6,$6,$7) returning id", [company, asset, customer, shop, workorder, profile, now]);
    await seed("insert into vehicle_service_plans(company_id,asset_id,origin_location_id,origin_workorder_id,work_description,due_policy,created_by_user_id,updated_by_user_id,created_at) values($1,$2,$3,$4,'Trailer service','{\"trigger\":\"next_visit\"}',$5,$5,$6) returning id", [company, trailer, shop, workorder, profile, now]);
    const task = await seed("insert into inventory_stock_tasks(company_id,location_id,destination_id,catalog_part_id,kind,status,quantity,uom_code,reason,created_by,blind_receiving,created_at) values($1,$2,$3,$4,'transfer','in_transit',7,'ea','SECRET-EXPECTED-SERIAL-7777',$5,true,$6) returning id", [company, outside, shop, part, profile, now]);
    const hiddenTask = await seed("insert into inventory_stock_tasks(company_id,location_id,catalog_part_id,kind,status,quantity,uom_code,reason,created_by) values($1,$2,$3,'damage','inspection',1,'ea','Excluded task secret',$4) returning id", [company, outside, part, profile]);
    const genericReceipt = await seed("insert into inventory_receipts(company_id,location_id,created_by,idempotency_key,provider,provider_marker,status,confirmed_at) values($1,$2,$3,$4,'local_direct',$4,'confirmed',$5) returning id", [company, shop, profile, 'ops-generic-receipt-' + suffix, now]);
    const receipt = await seed("insert into local_inventory_receipts(id,company_id,location_id,created_by,idempotency_key,request_hash,line_count,total_quantity,source_type,source_reference,physical_confirmation,confirmation_hash,posted_at) values($6,$1,$2,$3,$4,repeat('a',64),1,1,'direct','OPS-RECEIPT','physically_received',repeat('a',64),$5) returning id", [company, shop, profile, 'ops-receipt-' + suffix, now, genericReceipt]);
    const serialReceipt = await seed("insert into inventory_receipts(company_id,location_id,created_by,idempotency_key,provider,provider_marker,status,confirmed_at) values($1,$2,$3,$4,'local_direct',$4,'confirmed',$5) returning id", [company, shop, profile, 'ops-serial-receipt-' + suffix, now]);
    const receiptLine = await seed("insert into inventory_receipt_lines(company_id,receipt_id,line_index,catalog_part_id,product_external_id,part_number,quantity,uom_code,tracking_mode,catalog_tracking_mode) values($1,$2,0,$3,'','OPS-PART',1,'ea','serial','serialized') returning id", [company, serialReceipt, part]);
    const serialized = await seed("insert into inventory_serialized_units(company_id,location_id,receipt_id,receipt_line_id,unit_ordinal,serial_number,status,created_at) values($1,$2,$3,$4,1,'OPS-SERIAL-12345','in_stock',$5) returning id", [company, shop, serialReceipt, receiptLine, now]);
    const position = await seed("insert into inventory_positions(company_id,location_id,code,name,kind,usage,can_store,is_pickable) values($1,$2,'OPS-STORAGE','Operational storage','area','storage',true,true) returning id", [company, shop]);
    assert.ok(position);
    const fill = await seed("insert into inventory_bulk_fill_events(company_id,location_id,asset_id,catalog_part_id,source_position_id,quantity,uom_code,occurred_at,actor_id,idempotency_key,request_hash) values($1,$2,$3,$4,$5,2,'gal',$6,$7,$8,repeat('a',64)) returning id", [company, shop, fillAsset, liquid, position, now, profile, 'ops-fill-' + suffix]);
    await pool.query("insert into inventory_stock_movements(company_id,location_id,catalog_part_id,movement_type,quantity_delta,uom_code,actor_id,reason,idempotency_key,asset_id,fill_event_id) values($1,$2,$3,'issue',-2,'gal',$4,'Explicit fixture fill',$5,$6,$7)", [company, shop, liquid, profile, 'ops-fill-issue-' + suffix, fillAsset, fill]);
    const tax = await seed('insert into inventory_tax_profiles(company_id) values($1) returning id', [company]);
    const taxVersion = await seed("insert into inventory_tax_profile_versions(company_id,profile_id,version,name,currency,jurisdiction,components,state,reason,created_by,idempotency_key,request_hash) values($1,$2,1,'Ops QA tax','USD','QA','[{\"name\":\"QA\",\"rate\":\"0\",\"compound\":false}]','active','Fixture',$3,$4,repeat('a',64)) returning id", [company, tax, profile, 'ops-tax-' + suffix]);
    const docProfile = await seed('insert into customer_document_profiles(company_id,created_by_user_id) values($1,$2) returning id', [company, profile]);
    const profileVersion = await seed("insert into customer_document_profile_versions(company_id,profile_id,version,shop_identity,document_terms,authorization_text,discount_policy,default_currency,tax_profile_version_id,published_by_user_id,idempotency_key,request_hash,line_tax_policy) values($1,$2,1,'{}','{}','QA','{}','USD',$3,$4,$5,repeat('a',64),$6) returning id", [company, docProfile, taxVersion, profile, 'ops-profile-' + suffix, JSON.stringify({ labor: 'zero_rated', part: 'zero_rated', shop_supply: 'zero_rated', fee: 'zero_rated', core_charge: 'zero_rated', credit: 'out_of_scope' })]);
    const createDoc = async type => {
      const series = await seed('insert into customer_document_number_series(company_id,document_type,prefix) values($1,$2,$3) returning id', [company, type, type === 'invoice' ? 'OPS-INV-' : 'OPS-EST-']);
      const document = await seed('insert into customer_documents(company_id,location_id,workorder_id,document_type,number_series_id,number_value,document_number,created_by_user_id) values($1,$2,$3,$4,$5,1,$6,$7) returning id', [company, shop, workorder, type, series, 'OPS-' + type.toUpperCase() + '-' + suffix, profile]);
      const revision = await seed("insert into customer_document_revisions(company_id,location_id,document_id,revision_number,profile_version_id,snapshot,content_hash,financial_fingerprint,recipient_snapshot,currency,subtotal,discount_total,tax_total,total_amount,issued_by_user_id,idempotency_key,request_hash,invoice_readiness,issued_at) values($1,$2,$3,1,$4,'{}',repeat('a',64),repeat('b',64),$5,'USD',100,0,0,100,$6,$7,repeat('a',64),$8,$9) returning id", [company, shop, document, profileVersion, JSON.stringify({ company: 'Operational Fleet', customerId: customer }), profile, 'ops-' + type + '-' + suffix, type === 'invoice' ? JSON.stringify({ workorderVersion: 1, reconciliationHash: '0'.repeat(64), authorizationBasis: 'fixture' }) : null, now]);
      return { document, revision };
    };
    const estimate = await createDoc('estimate');
    const invoice = await createDoc('invoice');
    const payment = await seed("insert into customer_invoice_payment_events(company_id,location_id,document_id,revision_id,customer_key,currency,version,kind,amount,payer,method,occurred_on,actor_id,idempotency_key,request_hash) values($1,$2,$3,$4,$5,'USD',1,'receipt',40,'Fleet payer','cash','2026-12-06',$6,$7,repeat('a',64)) returning id", [company, shop, invoice.document, invoice.revision, 'directory:' + customer, profile, 'ops-payment-' + suffix]);
    const scope = { companyId: company, locationIds: [shop], timezone: 'America/Los_Angeles' };
    const deps = { pool };
    const run = kind => lookupAskRecords({ kind, query: '', mode: 'list', customer: null }, scope, context, deps);

    await t.test('all eight sources expose their saved identity and appropriate evidence', async () => {
      for (const [kind, id] of [['supplier', supplier], ['estimate', estimate.revision], ['payment', payment], ['service_plan', plan], ['stock_task', task], ['receipt', receipt], ['fill', fill], ['serialized_unit', serialized]]) {
        const result = await run(kind);
        assert.equal(result.type, 'record_lookup', kind);
        assert.ok(result.recordAccess.ids.includes(id), kind);
        assert.ok(result.report.tables[0].rows.length, kind);
        await authorizeAskRecordResult(result.recordAccess, scope, context, deps);
      }
    });
    await t.test('all eight operational list phrases reach stored records without provider interpretation', async () => {
      for(const [noun,kind,id] of [['suppliers','supplier',supplier],['estimates','estimate',estimate.revision],['invoice payment records','payment',payment],['planned services','service_plan',plan],['stock tasks','stock_task',task],['stock receipts','receipt',receipt],['fill entries','fill',fill],['serialized units','serialized_unit',serialized]]) {
        const result=await executeAskQuestion({companyId:company,locationIds:[shop],text:`Show all ${noun}.`},context,{...deps,interpret:()=>assert.fail('plain record lists must not call provider')});
        assert.equal(result.type,'record_lookup',noun);assert.equal(result.recordQuery.kind,kind,noun);assert.equal(result.recordQuery.query,'',noun);assert.ok(result.recordAccess.ids.includes(id),noun);
      }
    });
    await t.test('blind destination tasks hide source details and link only to a selected shop', async () => {
      const result = await run('stock_task');
      const row = result.report.tables[0].rows.find(item => item.id === task);
      assert.equal(row.quantity, null);
      assert.equal(row.reason, null);
      assert.equal(new URL(row.href, 'http://localhost').searchParams.get('taskLocation'), shop);
      assert.doesNotMatch(JSON.stringify(result), /SECRET-EXPECTED|Excluded task secret/);
      assert.equal(result.recordAccess.ids.includes(hiddenTask), false);
      const searched = await searchOperationalRecords('stock_task', { ...scope, text: 'SECRET-EXPECTED', limit: 11 }, context, deps);
      assert.deepEqual(searched, []);
    });
    await t.test('period, exact-unit and customer relations stay independent from identity search', async () => {
      const date = { from: '2026-12-06', to: '2026-12-06' };
      for (const kind of ['estimate', 'payment', 'service_plan', 'stock_task', 'receipt', 'fill', 'serialized_unit']) {
        const result = await lookupAskRecords({ kind, query: '', mode: 'list', customer: null, filters: { status: null, period: date, unit: null } }, scope, context, deps);
        assert.ok(result.report.tables[0].rows.length, kind);
        assert.ok(result.report.notices.some(notice => /Date filter uses/.test(notice)), kind);
      }
      const plans = await lookupAskRecords(explicitRecordQuery('List planned services for truck OPS-TRUCK'), scope, context, deps);
      assert.deepEqual(plans.recordAccess.ids, [plan]);
      const fills = await lookupAskRecords(explicitRecordQuery('List fill entries for truck OPS-FILL'), scope, context, deps);
      assert.deepEqual(fills.recordAccess.ids, [fill]);
      for (const kind of ['estimate', 'payment', 'service_plan']) {
        const result = await lookupAskRecords({ kind, query: '', mode: 'list', customer: 'Operational Fleet' }, scope, context, deps);
        assert.match(result.report.title, /Operational Fleet/);
        assert.doesNotMatch(result.report.title, /Units linked/);
        await authorizeAskRecordResult(result.recordAccess, scope, context, deps);
      }
    });
    await t.test('record lookups do not invent sources or reveal excluded locations and companies', async () => {
      assert.equal((await searchOperationalRecords('supplier', { ...scope, text: 'Foreign supplier' }, context, deps)).length, 0);
      await assert.rejects(searchOperationalRecords('receipt', { ...scope, locationIds: [outside] }, context, deps), { statusCode: 404 });
      await assert.rejects(searchOperationalRecords('receipt', { ...scope, companyId: foreign, locationIds: [foreignShop] }, context, deps), { statusCode: 404 });
      const mechanic = { ...context, actor: { ...context.actor, role: 'mechanic' }, companyRoles: new Map([[company, 'mechanic']]) };
      await assert.rejects(searchOperationalRecords('supplier', scope, mechanic, deps), { statusCode: 403 });
      const noDocuments = { ...context, permissions: new Set([...context.permissions].filter(permission => permission !== 'customer-document:read')) };
      await assert.rejects(searchOperationalRecords('estimate', scope, noDocuments, deps), { statusCode: 403 });
      const noCosts = { ...context, permissions: new Set([...context.permissions].filter(permission => permission !== 'inventory:cost-read')) };
      assert.equal((await searchOperationalRecords('supplier', scope, noCosts, deps)).length, 1);
    });

    const created = await request('POST', '/api/ask/conversations', { companyId: company, locationIds: [shop] });
    assert.equal(created.status, 201);
    const conversation = created.body.conversation.id;
    const worker = askWorkerDependencies({ pool, interpret: () => assert.fail('direct operational queries should not call a provider') });
    const ask = async (text, choiceId) => {
      const queued = await request('POST', `/api/ask/conversations/${conversation}/messages`, { text, choiceId, clientMessageId: randomUUID() });
      assert.equal(queued.status, 202);
      await processAskRun(await claimAskRun(pool), worker);
      return request('GET', `/api/ask/runs/${queued.body.run.id}`);
    };
    await t.test('refund events stay separate from payments and physical receipts', async () => {
      const refund=await seed("insert into customer_invoice_payment_events(company_id,location_id,document_id,revision_id,customer_key,currency,version,kind,amount,receipt_id,method,occurred_on,reason,actor_id,idempotency_key,request_hash) values($1,$2,$3,$4,$5,'USD',2,'refund',10,$6,'cash','2026-12-06','Fixture refund',$7,$8,repeat('a',64)) returning id",[company,shop,invoice.document,invoice.revision,'directory:'+customer,payment,profile,'ops-refund-'+suffix]);
      const result=await run('payment');
      const row=result.report.tables[0].rows.find(item=>item.id===refund);
      assert.equal(row.kind,'Refund');
      assert.equal(Number(row.amount),10);
      assert.match(result.report.notices.join(' '),/reduce collections/);
      assert.equal((await run('receipt')).report.tables[0].rows.some(item=>item.id===refund),false);
    });
    await t.test('latest voided estimates and voided fills remain labeled and payments preserve event dates', async () => {
      const latest=await seed("insert into customer_document_revisions(company_id,location_id,document_id,revision_number,profile_version_id,snapshot,content_hash,financial_fingerprint,recipient_snapshot,currency,subtotal,discount_total,tax_total,total_amount,issued_by_user_id,idempotency_key,request_hash,issued_at) select company_id,location_id,document_id,2,profile_version_id,snapshot,content_hash,financial_fingerprint,recipient_snapshot,currency,subtotal,discount_total,tax_total,total_amount,issued_by_user_id,$2,request_hash,'2026-12-07T18:00:00Z' from customer_document_revisions where id=$1 returning id",[estimate.revision,'ops-estimate-latest-'+suffix]);
      await pool.query("insert into customer_document_events(company_id,location_id,document_id,revision_id,revision_hash,event_type,actor_type,actor_user_id,idempotency_key,request_hash) values($1,$2,$3,$4,repeat('a',64),'voided','staff',$5,$6,repeat('a',64))",[company,shop,estimate.document,latest,profile,'ops-estimate-void-'+suffix]);
      const estimates=await run('estimate');
      assert.deepEqual(estimates.recordAccess.ids,[latest]);
      assert.equal(estimates.report.tables[0].rows[0].revision,2);
      assert.equal(estimates.report.tables[0].rows[0].status,'Voided');
      await pool.query("insert into inventory_bulk_fill_voids(company_id,fill_event_id,reason,actor_id,idempotency_key,request_hash) values($1,$2,'Fixture void',$3,$4,repeat('a',64))",[company,fill,profile,'ops-fill-void-'+suffix]);
      const fills=await run('fill');
      assert.equal(fills.report.tables[0].rows.find(row=>row.id===fill).status,'Voided');
      const second=await seed("insert into customer_invoice_payment_events(company_id,location_id,document_id,revision_id,customer_key,currency,version,kind,amount,payer,method,occurred_on,actor_id,idempotency_key,request_hash) values($1,$2,$3,$4,$5,'USD',3,'receipt',20,'Fleet payer','cash','2026-12-07',$6,$7,repeat('a',64)) returning id",[company,shop,invoice.document,invoice.revision,'directory:'+customer,profile,'ops-second-payment-'+suffix]);
      const reversal=await seed("insert into customer_invoice_payment_events(company_id,location_id,document_id,revision_id,customer_key,currency,version,kind,amount,receipt_id,method,occurred_on,reason,actor_id,idempotency_key,request_hash) values($1,$2,$3,$4,$5,'USD',4,'reversal',20,$6,'cash','2026-12-08','Fixture reversal',$7,$8,repeat('a',64)) returning id",[company,shop,invoice.document,invoice.revision,'directory:'+customer,second,profile,'ops-payment-reversal-'+suffix]);
      const payments=await run('payment');
      const row=payments.report.tables[0].rows.find(item=>item.id===reversal);
      assert.equal(row.kind,'Reversal');assert.equal(Number(row.amount),20);assert.equal(row.occurred,'2026-12-08');
      const filtered=await lookupAskRecords({kind:'payment',query:'',mode:'list',customer:null,filters:{status:'reversal',period:{from:'2026-12-08',to:'2026-12-08'},unit:null}},scope,context,deps);
      assert.deepEqual(filtered.recordAccess.ids,[reversal]);
    });
    await t.test('ambiguous supplier choices are scoped and reject stale authorization', async () => {
      await seed("insert into inventory_suppliers(company_id,name) values($1,'Operational supplier second') returning id",[company]);
      const choices=await lookupAskRecords({kind:'supplier',query:'Operational',mode:'single',customer:null},scope,context,deps);
      assert.equal(choices.type,'clarification');
      assert.equal(choices.choices.length,2);
      const picked=await lookupAskRecords(choices.recordPending.query,scope,context,deps,{stage:'record',id:supplier});
      assert.deepEqual(picked.recordAccess.ids,[supplier]);
      await assert.rejects(authorizeAskRecordResult(choices.recordAccess,scope,{...context,companyRoles:new Map([[company,'mechanic']])},deps),{statusCode:404});
    });
    await t.test('contextual operational follow-ups retain selected customer and unit IDs', async () => {
      const directCustomer = await lookupAskRecords({kind:'customer',query:'Operational Fleet',mode:'single',customer:null},scope,context,deps);
      const previousUnit = await lookupAskRecords({kind:'vehicle',query:'OPS-FILL',mode:'single',customer:null},scope,context,deps);
      const previousCustomer = await lookupAskRecords({kind:'vehicle',query:'',mode:'list',customer:'Operational Fleet'},scope,context,deps);
      await seed("insert into assets(company_id,location_id,unit_type,unit_no) values($1,$2,'Truck','OPS-FILL') returning id",[company,shop]);
      await seed("insert into customer_directory_customers(company_id,name,created_by_user_id,updated_by_user_id) values($1,'Operational Fleet',$2,$2) returning id",[company,profile]);
      for(const kind of ['service_plan','fill']) {
        const query={kind,query:'',mode:'list',customer:null};
        const result=await executeAskQuestion({companyId:company,locationIds:[shop],timezone:scope.timezone,text:'Show planned entries for that unit',input_context:{latest:previousUnit}},context,{...deps,interpret:async()=>({intent:'record',...query})});
        assert.equal(result.recordAccess?.vehicleId,fillAsset,kind);
      }
      for(const kind of ['estimate','payment','service_plan']) {
        const query={kind,query:'',mode:'list',customer:null};
        const result=await executeAskQuestion({companyId:company,locationIds:[shop],timezone:scope.timezone,text:'Show their entries',input_context:{latest:directCustomer}},context,{...deps,interpret:async()=>({intent:'record',...query})});
        assert.equal(result.recordAccess?.customerId,customer,'selected customer '+kind);
      }
      const otherCustomer=await seed("insert into customer_directory_customers(company_id,name,created_by_user_id,updated_by_user_id) values($1,'Different Fleet',$2,$2) returning id",[company,profile]);
      const explicitOther=await executeAskQuestion({companyId:company,locationIds:[shop],text:'Use Different Fleet instead',input_context:{latest:directCustomer}},context,{...deps,interpret:async()=>({intent:'record',kind:'payment',query:'',mode:'list',customer:'Different Fleet'})});
      assert.equal(explicitOther.recordAccess.customerId,otherCustomer);
      const revoked={...context,companyIds:new Set(),companyRoles:new Map()};
      await assert.rejects(executeAskQuestion({companyId:company,locationIds:[shop],text:'Show their payments',input_context:{latest:directCustomer}},revoked,{...deps,interpret:async()=>({intent:'record',kind:'payment',query:'',mode:'list',customer:null})}),{statusCode:404});
      for(const kind of ['estimate','payment','service_plan']) {
        const query={kind,query:'',mode:'list',customer:'Operational Fleet'};
        const result=await executeAskQuestion({companyId:company,locationIds:[shop],timezone:scope.timezone,text:'Show entries for that customer',input_context:{latest:previousCustomer}},context,{...deps,interpret:async()=>({intent:'record',...query})});
        assert.equal(result.recordAccess?.customerId,customer,kind);
      }
    });
    await t.test('explicit all-yard and named-shop record requests change only the requested record scope', async () => {
      await pool.query('insert into user_location_memberships(user_id,company_id,location_id) values($1,$2,$3)',[profile,company,outside]);
      context=await currentAskContext(profile,pool);
      const externalJob=await seed("insert into operational_workorders(company_id,location_id,serial,concern,created_by_user_id) values($1,$2,$3,'Other shop fixture',$4) returning id",[company,outside,'OPS-OTHER-'+suffix,profile]);
      const execute=text=>executeAskQuestion({companyId:company,locationIds:[shop],timezone:scope.timezone,text},context,{...deps,interpret:async()=>({intent:'record',kind:'workorder',query:'',mode:'list',customer:null})});
      const literal=await execute('Find workorder \"All yards\"');
      assert.deepEqual(literal.recordAccess.locationIds,[shop],'quoted identity is not a scope instruction');
      const all=await execute('Show all workorders in every yard.');
      assert.ok(all.recordAccess.ids.includes(externalJob));
      assert.deepEqual(new Set(all.recordAccess.locationIds),new Set([shop,outside]));
      await authorizeAskRecordResult(all.recordAccess,scope,context,deps);
      const saved=await ask('Show all workorders in every yard.');
      assert.equal(saved.body.run.result?.type,'record_lookup');
      assert.equal((await request('GET',`/api/ask/runs/${saved.body.run.id}/export?format=csv`)).status,200);
      const refreshed=await ask('Refresh all yards',`record-refresh:${saved.body.run.id}`);
      assert.ok(refreshed.body.run.result?.recordAccess.ids.includes(externalJob));
      const named=await execute('Show workorders at Operational excluded shop.');
      assert.deepEqual(named.recordAccess.ids,[externalJob]);
      assert.deepEqual(named.recordAccess.locationIds,[outside]);
      const unchanged=await execute('Show workorders');
      assert.deepEqual(unchanged.recordAccess.locationIds,[shop]);
      assert.equal(unchanged.recordAccess.ids.includes(externalJob),false);
      const estimates=await executeAskQuestion({companyId:company,locationIds:[shop],text:'Show all estimates in every yard.'},context,{...deps,interpret:async()=>({intent:'record',kind:'estimate',query:'',mode:'list',customer:null})});
      assert.deepEqual(new Set(estimates.report.scope.locations.map(item=>item.id)),new Set([shop,outside]));
      await pool.query('update user_location_memberships set active=false where user_id=$1 and location_id=$2',[profile,outside]);
      context=await currentAskContext(profile,pool);
      await assert.rejects(authorizeAskRecordResult(all.recordAccess,scope,context,deps),{statusCode:404});
      const restricted=await execute('Show all workorders in every yard.');
      assert.deepEqual(restricted.recordAccess.locationIds,[shop]);
      assert.equal(restricted.recordAccess.ids.includes(externalJob),false);
      assert.equal((await request('GET',`/api/ask/runs/${saved.body.run.id}/export?format=csv`)).status,404);
      await pool.query('update user_location_memberships set active=true where user_id=$1 and location_id=$2',[profile,outside]);
      context=await currentAskContext(profile,pool);
    });
    await t.test('selected workorder exposes protected recorded service and usage and rechecks each module', async () => {
      const first = await ask('Find workorder OPS-WO-' + suffix);
      assert.equal(first.body.run.result?.type, 'record_lookup', JSON.stringify(first.body.run.error));
      const result = first.body.run.result;
      const service = result.report.tables.find(table => table.id === 'workorder_service');
      assert.ok(service, 'selected workorder must include canonical recorded service');
      assert.match(JSON.stringify(service.rows), /Verified split hose|Replaced recorded hose/);
      const parts = result.report.tables.find(table => table.id === 'workorder_parts');
      assert.ok(parts, 'selected workorder must include actual protected usage');
      assert.equal(parts.rows[0].quantity, '2');
      assert.equal(parts.rows[0].status, 'Reserved (not used)');
      assert.doesNotMatch(JSON.stringify(parts), /unitPrice|cost|subtotal/);
      const runId = first.body.run.id;
      for (const module of ['parts', 'diagnosisRepair']) {
        await saveLocationWorkorderPolicy({companyId:company,locationId:shop,moduleAccess:{office:{detail:{[module]:'hidden'}}},actorId:profile});
        assert.equal((await request('GET', `/api/ask/runs/${runId}`)).status,404,module);
        assert.equal((await request('GET', `/api/ask/conversations/${conversation}`)).status,404,module);
        assert.equal((await request('GET', `/api/ask/runs/${runId}/export?format=csv`)).status,404,module);
        await saveLocationWorkorderPolicy({companyId:company,locationId:shop,moduleAccess:{},actorId:profile});
      }
      assert.equal((await request('GET', `/api/ask/runs/${runId}`)).status,200);
      await assert.rejects(authorizeAskRecordResult({...result.recordAccess,kind:'supplier'},scope,context,deps),{statusCode:404});
    });
    await t.test('saved operational results and choices are reauthorized on history, refresh and export', async () => {
      const first = await ask('Find stock receipt OPS-RECEIPT');
      assert.equal(first.status, 200);
      assert.equal(first.body.run.result?.type, 'record_lookup', JSON.stringify(first.body.run.error));
      const runId = first.body.run.id;
      assert.equal((await request('GET', `/api/ask/runs/${runId}/export?format=csv`)).status, 200);
      await pool.query('update user_location_memberships set active=false where user_id=$1 and location_id=$2', [profile, shop]);
      context = await currentAskContext(profile, pool);
      assert.equal((await request('GET', `/api/ask/conversations/${conversation}`)).status, 404);
      assert.equal((await request('GET', `/api/ask/runs/${runId}`)).status, 404);
      assert.equal((await request('GET', `/api/ask/runs/${runId}/export?format=csv`)).status, 404);
      await pool.query('update user_location_memberships set active=true where user_id=$1 and location_id=$2', [profile, shop]);
      context = await currentAskContext(profile, pool);
      const refreshed = await ask('Refresh receipt', `record-refresh:${runId}`);
      assert.equal(refreshed.body.run.result?.type, 'record_lookup');
    });
    await t.test('only invoice-backed stock receipts expose their authorized supplier invoice',async()=>{
      const runId=await seed(`insert into invoice_extraction_runs(company_id,location_id,created_by,document_hash,file_name,mime_type,byte_size,idempotency_key,status,provider,model,prompt_version,extracted_draft)
       values($1,$2,$3,repeat('c',64),'receipt.pdf','application/pdf',42,$4,'needs_review','qa','qa','qa','{}') returning id`,[company,shop,profile,'link-'+suffix]);
      const physical=await seed(`insert into inventory_receipts(company_id,location_id,created_by,idempotency_key,provider,provider_marker,status,confirmed_at,invoice_run_id)
        values($1,$2,$3,$4,'local',$4,'confirmed',now(),$5) returning id`,[company,shop,profile,'linked-physical-'+suffix,runId]);
      await pool.query(`insert into local_inventory_receipts(id,company_id,location_id,created_by,idempotency_key,request_hash,line_count,total_quantity,source_type,source_reference,physical_confirmation,confirmation_hash,invoice_run_id,reviewed_run_version,posting_route)
        values($1,$2,$3,$4,$5,repeat('a',64),1,1,'invoice','Supplier receipt','physically_received',repeat('a',64),$6,1,'purchase_order')`,[physical,company,shop,profile,'linked-receipt-'+suffix,runId]);
      const order=await seed("insert into inventory_purchase_orders(company_id,location_id,supplier_id,created_by,number,currency,status) values($1,$2,$3,$4,$5,'USD','received') returning id",[company,shop,supplier,profile,'PO-'+suffix]);
      const line=await seed("insert into inventory_purchase_lines(company_id,order_id,catalog_part_id,part_number,description,uom_code,quantity,unit_price) values($1,$2,$3,'OPS-PART','Test','ea',1,10) returning id",[company,order,part]);
      const delivery=await seed("insert into inventory_purchase_deliveries(company_id,order_id,invoice_run_id,location_id,received_by,idempotency_key,request_hash) values($1,$2,$3,$4,$5,$6,repeat('a',64)) returning id",[company,order,runId,shop,profile,'link-delivery-'+suffix]);
      const receivedLine=await seed("insert into inventory_receipt_lines(company_id,receipt_id,line_index,catalog_part_id,product_external_id,part_number,quantity,uom_code,tracking_mode,catalog_tracking_mode) values($1,$2,0,$3,'','OPS-PART',1,'ea','serial','serialized') returning id",[company,physical,part]);
      await pool.query("insert into inventory_purchase_delivery_lines(company_id,delivery_id,purchase_line_id,receipt_line_id,outcome,actual_quantity,usable_quantity,uom_code) values($1,$2,$3,$4,'accepted',1,1,'ea')",[company,delivery,line,receivedLine]);
      const result=await run('receipt');
      const rows=result.report.tables[0].rows;
      assert.equal(rows.find(row=>row.id===receipt).invoiceLinks,undefined);
      assert.ok(rows.find(row=>row.id===physical).invoiceLinks?.[0].href.includes('invoiceRun='+runId));
      const source = id => new URL(rows.find(row=>row.id===id).href,'https://example.test').searchParams;
      const inbound = (id,location=shop) => readInbound({companyIds:[company],locationIds:[location],id});
      const direct = await inbound(source(receipt).get('receiptId'));
      assert.equal(direct.id,receipt);
      assert.equal(direct.reference,'OPS-RECEIPT');
      assert.equal(direct.status,'posted');
      assert.equal(await inbound(physical),null,'PO receipts are not standalone inbound records');
      assert.equal(source(physical).get('deliveryId'),delivery);
      const target = await inbound(source(physical).get('deliveryId'));
      assert.equal(target.selectedDelivery.id,delivery);
      assert.equal(target.poId,order);
      assert.equal(await inbound(delivery,outside),null);
      const linkedOrder=rows.find(row=>row.id===physical).purchaseOrders[0];
      assert.equal(linkedOrder.id,order);
      assert.ok(linkedOrder.href.includes('purchaseOrderId='+order));
      assert.deepEqual(linkedOrder.invoiceLinks,[],'do not duplicate the receipt invoice');
      assert.deepEqual(result.recordRelatedAccess[1].ids,[order]);
      assert.deepEqual(result.recordRelatedAccess[0].ids,[runId]);
      await authorizeAskRecordResult(result.recordRelatedAccess[0],scope,context,deps);
    });
  } finally { await pool.end(); await closePool(); }
});
