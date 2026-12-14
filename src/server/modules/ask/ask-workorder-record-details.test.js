import test from 'node:test';
import assert from 'node:assert/strict';
import { protectedWorkorderDetail } from '../workorders/workorder-module-runtime.service.js';
import { readAskWorkorderRecordDetails, authorizeAskWorkorderRecordDetails } from './ask-workorder-record-details.js';

const id='11111111-1111-4111-8111-111111111111';
const companyId='22222222-2222-4222-8222-222222222222';
const locationId='33333333-3333-4333-8333-333333333333';
const scope={companyId,locationIds:[locationId]};
const context={actor:{id:'actor',role:'office'},companyIds:new Set([companyId]),companyRoles:new Map([[companyId,'office']]),locationIds:new Set([locationId]),permissions:new Set()};
function fixture({hidden=[],role='office',parts=1,long=false,workorder={}}={}) {
  const decisions=Object.fromEntries(['location','concern','diagnosisRepair','parts'].map(key=>[key,{access:hidden.includes(key)?'hidden':'read'}]));
  const source={workorder:{id,companyId,locationId,serial:'G2025',formData:{parts:[{partNo:'PLANNED-ONLY',qty:'9'}]},
    concern:long?'c'.repeat(2500):'Reported coolant leak',diagnosis:'Cracked return hose',workPerformed:'Replaced hose and pressure tested',
    officeNotes:'Do not export office notes',...workorder},messages:[{body:'Private chat'}]};
  let reads=0;
  return {get reads(){return reads;},readWorkorderDetails:async(_context,requested)=>{
    reads++;assert.equal(requested,id);
    return protectedWorkorderDetail({...context,actor:{...context.actor,role},companyRoles:new Map([[companyId,role]])},id,{
      resolveModules:async()=>({decisions,workorder:source.workorder}),loadDetail:async()=>source,
      listInstalledParts:async()=>Array.from({length:parts},(_,index)=>({usageId:'serial-'+index,partNumber:'TIRE-1',serialNumber:'SN-'+index,description:'Commercial tire',quantity:1,uomCode:'ea',status:'installed',price:{unitPrice:'999',currency:'USD'},costAllocations:[{secret:'Do not export cost'}]})),
      listAggregateUsages:async()=>[{id:'usage-1',partNumber:'COOLANT',description:'Coolant',effectiveQuantity:2.5,originalQuantity:3,uomCode:'gal',status:'consumed',repairOrder:'Refill cooling system',sourcePositionPath:'Private bin path',costAllocations:[{secret:'Do not export cost'}],price:{totalPrice:'111',currency:'USD'}}],
    });
  }};
}

test('selected workorder detail includes protected repair evidence and actual usage without financial or private fields',async()=>{
  const source=fixture();const result=await readAskWorkorderRecordDetails(id,scope,context,source);
  assert.equal(source.reads,1);
  assert.deepEqual(result.detailModules,['concern','diagnosisRepair','parts']);
  assert.deepEqual(result.tables[0].rows.map(row=>row.details),['Reported coolant leak','Cracked return hose','Replaced hose and pressure tested']);
  const parts=result.tables.find(table=>table.id==='workorder_parts');
  assert.equal(parts.rows.length,2);
  assert.equal(parts.rows.find(row=>row.part==='COOLANT').quantity,'2.5');
  assert.equal(parts.rows.find(row=>row.part==='COOLANT').status,'Used');
  assert.equal(parts.rows.find(row=>row.part==='TIRE-1').serial,'SN-0');
  assert.doesNotMatch(JSON.stringify(result),/PLANNED-ONLY|Private|officeNotes|costAllocations|unitPrice|totalPrice|999|111/);
});

test('real protected projection masks hidden modules and role price fields without compatibility-field fallbacks',async()=>{
  const hidden=await readAskWorkorderRecordDetails(id,scope,context,fixture({hidden:['diagnosisRepair','parts']}));
  assert.deepEqual(hidden.detailModules,['concern']);
  assert.equal(hidden.tables.length,1);
  assert.doesNotMatch(JSON.stringify(hidden),/Cracked|Replaced|TIRE|COOLANT/);
  const mechanic=await readAskWorkorderRecordDetails(id,scope,context,fixture({role:'mechanic'}));
  assert.equal(mechanic.tables.find(table=>table.id==='workorder_parts').rows.length,2);
  assert.doesNotMatch(JSON.stringify(mechanic),/price|cost|Private|999|111/);
});

test('detail scope and saved metadata fail closed on moved records, hidden modules and forged module lists',async()=>{
  for(const scopeChange of [{companyId:'foreign'}, {locationId:'foreign'}, {id:'foreign'}]) {
    await assert.rejects(readAskWorkorderRecordDetails(id,scope,context,fixture({workorder:scopeChange})),{statusCode:404});
  }
  await assert.rejects(readAskWorkorderRecordDetails(id,scope,context,fixture({hidden:['location']})),{statusCode:404});
  const source=fixture();const saved=await readAskWorkorderRecordDetails(id,scope,context,source);
  await authorizeAskWorkorderRecordDetails(id,saved.detailModules,scope,context,source);
  assert.equal(source.reads,2,'Saved report authorization re-reads canonical protected detail');
  await assert.rejects(authorizeAskWorkorderRecordDetails(id,saved.detailModules,scope,context,fixture({hidden:['parts']})),{statusCode:404});
  for(const modules of [['chat'],['parts','parts'],null,'parts']) {
    let queried=false;
    await assert.rejects(authorizeAskWorkorderRecordDetails(id,modules,scope,context,{readWorkorderDetails:async()=>{queried=true;}}),{statusCode:404});
    assert.equal(queried,false);
  }
});

test('detail text and row caps have explicit notices and no invented quantities',async()=>{
  const result=await readAskWorkorderRecordDetails(id,scope,context,fixture({parts:105,long:true}));
  assert.equal(result.tables[0].rows[0].details.length,2000);
  assert.equal(result.tables.find(table=>table.id==='workorder_parts').rows.length,100);
  assert.ok(result.notices.some(text=>/100/.test(text)));
  assert.ok(result.notices.some(text=>/shortened/.test(text)));
  const empty=await readAskWorkorderRecordDetails(id,scope,context,{readWorkorderDetails:async()=>({workorder:{id,companyId,locationId},modules:{parts:{access:'read',data:{aggregatePartUsages:[{id:'unknown',partNumber:'UNKNOWN',status:'reserved',uomCode:'ea'}]}}},moduleAccess:{parts:{access:'read'}}})});
  assert.equal(empty.tables[0].rows[0].quantity,null);
  assert.equal(empty.tables[0].rows[0].status,'Reserved (not used)');
});
