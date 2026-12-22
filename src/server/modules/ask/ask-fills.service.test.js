import test from 'node:test';
import assert from 'node:assert/strict';
import { executeAskFillPlan, readAskFillConsumptionRows } from './ask-fills.service.js';

const company = '11111111-1111-4111-8111-111111111111';
const yard = '22222222-2222-4222-8222-222222222222';
const part = '33333333-3333-4333-8333-333333333333';
const asset = '44444444-4444-4444-8444-444444444444';
const plan = { metric: 'fill_quantity', groupBy: ['yard', 'day', 'part', 'vehicle'], period: { from: '2026-11-01', to: '2026-11-30' }, timezone: 'America/Los_Angeles', filters: { partId: part } };
const authorized = { companyId: company, company: { name: 'QA' }, locations: [{ id: yard, name: 'QA yard' }] };
const deps = rows => ({ authorizeFillAccess: async () => authorized, authorizeScope: async () => authorized, authorizeModule: async () => {}, client: { query: async () => ({ rows }) } });

test('fill quantities retain exact units and occurrence scope in chart actions and evidence links', async () => {
  const result = await executeAskFillPlan(plan, {}, {}, deps([{ part_id: part, group_part: 'DEF', vehicle_id: asset, group_vehicle: 'QA truck', day_id: '2026-11-01', group_day: '2026-11-01', unit: 'gal', value: '9007199254.123' }]));
  assert.equal(result.metrics[0].value, '9007199254.123');
  assert.equal(result.metrics[0].unit, 'gal');
  assert.equal(result.charts[0].points[0].filter.vehicleId, asset);
  const link = new URL(result.tables[0].rows[0].href, 'https://test.invalid');
  assert.equal(link.searchParams.get('fillLocation'), yard);
  assert.equal(link.searchParams.get('fillPart'), part);
  assert.equal(link.searchParams.get('fillVehicle'), asset);
  assert.equal(link.searchParams.get('fillFrom'), '2026-11-01');
  assert.equal(link.searchParams.get('fillTo'), '2026-11-01');
  assert.equal(link.searchParams.get('fillTimezone'), plan.timezone);
  assert.equal(link.searchParams.get('fillUom'), 'gal');
  assert.match(result.notices.join(' '), /not inferred|not establish/);
});

test('fill SQL counts event identities and excludes corrections and non-issued evidence', async () => {
  const d = deps([]); let captured;
  d.client.query = async (sql, values) => { if(sql.includes('as needs_review')) return {rows:[{needs_review:false}]}; captured = { sql, values }; return { rows: [{ unit: 'fills', value: '0' }] }; };
  const result = await executeAskFillPlan({ ...plan, metric: 'fill_events', groupBy: [] }, {}, {}, d);
  assert.equal(result.metrics[0].value, '0');
  assert.match(captured.sql, /count\(distinct \(e.source_kind,e.id\)\)/);
  assert.match(captured.sql, /inventory_confirmed_bulk_fill_events/);
  assert.doesNotMatch(captured.sql, /workorder|consumed_at|current_location/);
  assert.deepEqual(captured.values, [company, yard, plan.period.from, plan.period.to, plan.timezone, part, null, null, null]);
  await readAskFillConsumptionRows({...plan,metric:'consumed_quantity'},company,yard,d.client);
  assert.match(captured.sql,/m.quantity_delta=-e.quantity/);
  assert.match(captured.sql,/not exists\(select 1 from inventory_bulk_fill_voids/);
  assert.doesNotMatch(captured.sql,/inventory_confirmed_bulk_fill_events/,'Annotation cannot become duplicate consumption');
});

test('fill reports reject unsupported inputs before authorization or SQL', async () => {
  const d = { client: { query: () => assert.fail('query') }, authorizeScope: () => assert.fail('authorization') };
  for (const invalid of [{ ...plan, groupBy: ['supplier'] }, { ...plan, groupBy: ['day', 'day'] }, { ...plan, filters: { supplierId: part } }, { ...plan, filters: { partId: "' OR true" } }, { ...plan, period: { from: '2026-02-30', to: '2026-12-31' } }, { ...plan, timezone: 'invalid' }]) {
    assert.equal((await executeAskFillPlan(invalid, {}, {}, d)).type, 'unavailable');
  }
});

test('fill reports keep quantities separate and never link all-yard aggregates to a single yard', async () => {
  const d = deps([{ unit: 'gal', value: '2' }, { unit: 'l', value: '3' }]);
  d.authorizeFillAccess = async () => ({ ...authorized, locations: [authorized.locations[0], { id: asset, name: 'Other yard' }] });
  const result = await executeAskFillPlan({ ...plan, groupBy: [] }, {}, {}, d);
  assert.deepEqual(result.metrics.map(metric => [metric.unit, metric.value]), [['gal', '4'], ['l', '6']]);
  assert.equal(result.tables[0].rows[0].href, undefined);
  assert.equal(result.sources.length, 2);
  assert.equal(new URL(result.sources[1].href, 'https://test.invalid').searchParams.get('fillLocation'), asset);
});

test('fill authorization denial and shared result budget cannot return partial success', async () => {
  const d = deps([]); d.authorizeFillAccess = async () => { throw Error('denied'); };
  await assert.rejects(executeAskFillPlan(plan, {}, {}, d), /denied/);
  const capped = deps([{ unit: 'gal', value: '1' }]); capped.budget = { remainingRows: 0 };
  assert.equal((await executeAskFillPlan(plan, {}, {}, capped)).type, 'unavailable');
});

test('fill reader reconciles real SQL at local midnight, across vehicles/units and correction exclusion', { skip: !process.env.ASK_ANALYTICS_DATABASE_CONFIG }, async () => {
  const { readFile } = await import('node:fs/promises'); const { default: pg } = await import('pg');
  const config = JSON.parse(await readFile(process.env.ASK_ANALYTICS_DATABASE_CONFIG, 'utf8'));
  const url = new URL(config.DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && /^\/ask_build_test_[a-f0-9]{32}$/.test(url.pathname));
  const client = new pg.Client({ connectionString: url.href }); await client.connect();
  try {
    await client.query('begin');
    await client.query(`create temporary table inventory_bulk_fill_events(id uuid,company_id uuid,location_id uuid,catalog_part_id uuid,asset_id uuid,quantity numeric,uom_code text,occurred_at timestamptz);
      create temporary table inventory_stock_movements(company_id uuid,fill_event_id uuid,movement_type text,quantity_delta numeric);
      create temporary table inventory_bulk_fill_voids(company_id uuid,fill_event_id uuid);
      create temporary table parts_catalog(company_id uuid,id uuid,part_number text);
      create temporary table assets(company_id uuid,id uuid,unit_no text,unit_type text);`);
    await client.query(`create temporary view inventory_bulk_fill_evidence as
      select e.*,'standalone'::text as source_kind,case when v.fill_event_id is null then 'confirmed' else 'voided' end as evidence_status
      from inventory_bulk_fill_events e join inventory_stock_movements m on m.company_id=e.company_id and m.fill_event_id=e.id and m.movement_type='issue' and m.quantity_delta=-e.quantity
      left join inventory_bulk_fill_voids v on v.company_id=e.company_id and v.fill_event_id=e.id;
      create temporary view inventory_confirmed_bulk_fill_events as select * from inventory_bulk_fill_evidence where evidence_status='confirmed';`);
    const { randomUUID } = await import('node:crypto');
    const otherPart = randomUUID(), otherAsset = randomUUID(), otherCompany = randomUUID(), otherYard = randomUUID();
    await client.query("insert into parts_catalog values($1,$2,'QA fluid'),($1,$3,'QA liters'),($4,$2,'Foreign fluid')", [company, part, otherPart, otherCompany]);
    await client.query("insert into assets values($1,$2,'Same label','Truck'),($1,$3,'Same label','Trailer'),($4,$2,'Foreign truck','Truck')", [company, asset, otherAsset, otherCompany]);
    const ids = Array.from({ length: 8 }, () => randomUUID());
    const data = [
      [ids[0], company, yard, part, asset, '2.001', 'gal', '2026-11-01T07:00:00Z'],
      [ids[1], company, yard, part, otherAsset, '3.002', 'gal', '2026-11-02T07:59:59Z'],
      [ids[2], company, yard, part, asset, '100', 'gal', '2026-11-02T08:00:00Z'],
      [ids[3], company, yard, part, asset, '200', 'gal', '2026-11-01T20:00:00Z'],
      [ids[4], company, yard, part, asset, '300', 'gal', '2026-11-01T20:00:00Z'],
      [ids[5], otherCompany, yard, part, asset, '400', 'gal', '2026-11-01T20:00:00Z'],
      [ids[6], company, otherYard, part, asset, '500', 'gal', '2026-11-01T20:00:00Z'],
      [ids[7], company, yard, otherPart, asset, '7', 'l', '2026-11-01T20:00:00Z'],
    ];
    for (const values of data) {
      await client.query('insert into inventory_bulk_fill_events values($1,$2,$3,$4,$5,$6,$7,$8)', values);
      if (values[0] !== ids[4]) await client.query("insert into inventory_stock_movements values($1,$2,'issue',$3)", [values[1], values[0], '-' + values[5]]);
    }
    await client.query('insert into inventory_bulk_fill_voids values($1,$2)', [company, ids[3]]);
    await client.query("insert into inventory_stock_movements values($1,null,'issue',-999)", [company]);
    const d = { client, authorizeFillAccess: async () => authorized };
    const day = { ...plan, period: { from: '2026-11-01', to: '2026-11-01' } };
    const quantity = await executeAskFillPlan(day, {}, {}, d);
    assert.equal(quantity.metrics[0].value, '5.003');
    assert.deepEqual(new Set(quantity.tables[0].rows.map(row => row.vehicleId)), new Set([asset, otherAsset]));
    const count = await executeAskFillPlan({ ...day, metric: 'fill_events', groupBy: ['day'] }, {}, {}, d);
    assert.equal(count.metrics[0].value, '2');
    const truckWeek = await executeAskFillPlan({ ...day, groupBy:['week'], filters:{...day.filters,assetType:'Truck'} }, {}, {}, d);
    assert.equal(truckWeek.metrics[0].value, '2.001');
    assert.deepEqual(truckWeek.charts[0].points[0].filter.period,day.period);
    const mixed = await executeAskFillPlan({ ...day, filters: {}, groupBy: ['day'] }, {}, {}, d);
    assert.deepEqual(mixed.metrics.map(metric => [metric.unit, metric.value]), [['gal', '5.003'], ['l', '7']]);
  } finally { await client.query('rollback'); await client.end(); }
});

test('least-used vehicle fill ranking supports ascending values and stable ties',async()=>{
 const records=[{vehicle_id:asset,group_vehicle:'High',unit:'fills',value:'3'},{vehicle_id:part,group_vehicle:'First tied',unit:'fills',value:'1'},{vehicle_id:yard,group_vehicle:'Second tied',unit:'fills',value:'1'}];
 const result=await executeAskFillPlan({...plan,metric:'fill_events',groupBy:['vehicle'],order:'value_asc'},{},{},deps(records));
 assert.deepEqual(result.tables?.[0].rows.map(row=>row.vehicle),['First tied','Second tied','High']);
 assert.deepEqual(result.charts[0].points.map(point=>point.label),['First tied','Second tied','High']);
});

test('aggregate fill answers carry scoped event links without grouping by yard',async()=>{
 const result=await executeAskFillPlan({...plan,groupBy:['day']},{},{},deps([{day_id:'2026-11-01',group_day:'2026-11-01',unit:'gal',value:'2',record_refs:[{fillId:asset,source:'standalone',part:'DEF',quantity:'2',unit:'gal'}]}]));
 const link=new URL(result.recordLinks[0].href,'https://test.invalid');
 assert.equal(link.searchParams.get('fillLocation'),yard);
 assert.equal(link.searchParams.get('fillEvent'),asset);
 assert.equal(link.searchParams.get('fillSource'),'standalone');
});
