import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolveAskPartFamilyEntities, resolveAskPartFamilyParts, partFamilySql } from './ask-product-families.js';
import { PRODUCT_FAMILIES } from '../../../../shared/product-families.js';
import { readInventoryReportingFamily, saveInventoryReportingFamily } from '../inventory/inventory-reporting-families.service.js';

test('family recognition uses reviewed taxonomy instead of substring product descriptions', async () => {
  const [def] = await resolveAskPartFamilyEntities([{kind:'partFamily',text:'diesel exhaust fluid'}]);
  assert.deepEqual(def.choices,[{id:PRODUCT_FAMILIES[0].id,label:'DEF fluid'}]);
  const [sensor] = await resolveAskPartFamilyEntities([{kind:'partFamily',text:'DEF sensor'}]);
  assert.deepEqual(sensor.choices,[]);
  assert.throws(()=>partFamilySql('family_code; drop table parts_catalog'),TypeError);
  assert.match(partFamilySql('family.family_code').label,/Unclassified/);
});

test('empty, unknown and oversized family membership never becomes a misleading zero or truncated total', async () => {
  for (const count of [0,1001]) await assert.rejects(resolveAskPartFamilyParts(PRODUCT_FAMILIES[0].id,randomUUID(),{client:{query:async()=>({rows:Array.from({length:count},()=>({id:randomUUID()}))})}}),error=>error.code==='ASK_PART_FAMILY_UNAVAILABLE');
  await assert.rejects(resolveAskPartFamilyParts(randomUUID(),randomUUID(),{client:{query:()=>assert.fail('unknown taxonomy cannot query')}}),error=>error.code==='ASK_PART_FAMILY_UNAVAILABLE');
});

test('reviewed product groups persist, reauthorize, deduplicate retries and never post stock', {skip:!process.env.ASK_TEST_DATABASE_URL}, async () => {
  const {default:pg}=await import('pg'); const url=new URL(process.env.ASK_TEST_DATABASE_URL);
  assert.ok(['localhost','127.0.0.1','[::1]'].includes(url.hostname)&&/^\/ask_build_test_[a-f0-9]{32}$/.test(url.pathname));
  const pool=new pg.Pool({connectionString:url.href});const company=randomUUID(),foreign=randomUUID(),actor=randomUUID();
  const ids=Array.from({length:5},randomUUID);
  const context={actor:{id:actor,role:'admin'},companyIds:new Set([company]),companyRoles:new Map([[company,'admin']]),locationIds:new Set(),sessionMode:'standard',permissions:new Set()};
  const command=(version,familyId=PRODUCT_FAMILIES[0].id)=>({familyId,expectedVersion:version,requestId:randomUUID()});
  try {
    await pool.query("insert into user_profiles(id,display_name) values($1,'Family QA')",[actor]);
    await pool.query("insert into companies(id,slug,name) values($1,$2,'QA families'),($3,$4,'Other tenant')",[company,`family-${company}`,foreign,`family-${foreign}`]);
    for(const [index,id]of ids.entries()) await pool.query(`insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode)
      values($1,$2,$3,$3,$4,'gal',$5)`,[id,index===3?foreign:company,`QA-FAMILY-${index}`,index===2?'DEF sensor':'DEF fluid',index===4?null:'measured_bulk']);
    const dep={pool};const before=await readInventoryReportingFamily(ids[0],context,dep);assert.equal(before.familyId,null);assert.equal(before.version,0);assert.equal(before.canEdit,true);
    const request=command(0);
    const simultaneous = await Promise.all([saveInventoryReportingFamily(ids[0],request,context,dep),saveInventoryReportingFamily(ids[0],request,context,dep)]);
    assert.deepEqual(simultaneous.map(result=>result.version),[1,1]);
    assert.equal(simultaneous.filter(result=>result.replayed).length,1);
    assert.equal((await saveInventoryReportingFamily(ids[0],request,context,dep)).replayed,true);
    await assert.rejects(saveInventoryReportingFamily(ids[0],{...request,familyId:PRODUCT_FAMILIES[1].id},context,dep),error=>error.statusCode===409);
    await assert.rejects(saveInventoryReportingFamily(ids[0],command(0),context,dep),error=>error.statusCode===409);
    await saveInventoryReportingFamily(ids[1],command(0),context,dep);
    await saveInventoryReportingFamily(ids[4],command(0),context,dep);
    const resolved=await resolveAskPartFamilyParts(PRODUCT_FAMILIES[0].id,company,{client:pool});
    assert.deepEqual(new Set(resolved.partIds),new Set([ids[0],ids[1],ids[4]]),'explicit review applies to legacy products with unconfigured tracking');
    assert.ok(!resolved.partIds.includes(ids[2]),'Unclassified DEF sensor cannot be inferred as fluid');
    await assert.rejects(readInventoryReportingFamily(ids[3],context,dep),error=>error.statusCode===404);
    const office={...context,actor:{id:actor,role:'office'},companyRoles:new Map([[company,'office']])};
    assert.equal((await readInventoryReportingFamily(ids[0],office,dep)).canEdit,false);
    await assert.rejects(saveInventoryReportingFamily(ids[0],command(1),office,dep),error=>error.statusCode===403);
    await pool.query("update parts_catalog set tracking_mode='no_stock' where id=$1",[ids[2]]);
    await assert.rejects(saveInventoryReportingFamily(ids[2],command(0),context,dep),error=>error.statusCode===422);
    await pool.query("update parts_catalog set tracking_mode='no_stock' where id=$1",[ids[0]]);
    const replayAfterTrackingChange = await saveInventoryReportingFamily(ids[0],request,context,dep);
    assert.equal(replayAfterTrackingChange.replayed,true,'retrying committed evidence performs no new assignment');
    assert.equal(replayAfterTrackingChange.physicalPart,false);
    await assert.rejects(saveInventoryReportingFamily(ids[0],command(1),context,dep),error=>error.statusCode===422);
    await saveInventoryReportingFamily(ids[0],command(1,null),context,dep);
    assert.deepEqual((await resolveAskPartFamilyParts(PRODUCT_FAMILIES[0].id,company,{client:pool})).partIds,[ids[1],ids[4]]);
    const audit=await pool.query('select count(*)::int as count from parts_catalog_reporting_family_events where company_id=$1',[company]);assert.equal(audit.rows[0].count,4);
    const stock=await pool.query('select count(*)::int as count from inventory_stock_movements where company_id=$1',[company]);assert.equal(stock.rows[0].count,0);
  } finally {await pool.end();}
});
