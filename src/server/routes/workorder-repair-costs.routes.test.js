import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {handleWorkorderRepairCostsApi} from './workorder-repair-costs.routes.js';
import {getWorkorderRepairCosts} from '../modules/workorders/workorder-repair-costs.service.js';

test('workorder repair cost write requires authenticated, correctly shaped evidence at the route', async () => {
  const workorderId = randomUUID();
  const url = new URL(`https://example.test/api/workorders/${workorderId}/repair-costs`);
  const requestContext = {actor:{id:'office'}};
  let input = {kind:'vendor_bill',requestId:randomUUID(),version:0,amount:'30',currency:'ABC',
    vendorName:'Example vendor',billReference:'BILL-04',billLine:'1',evidenceReference:'Original bill',
    onlyOutsourcedServices:true};
  let returned;
  const helpers = {requestContext,readBody:async()=>input,sendJson:(res,status,data)=>{returned={status,data};}};
  const dispatch = () => handleWorkorderRepairCostsApi({method:'POST'},null,url,helpers,{
    post:async (context,id,command)=>{assert.equal(id,workorderId);assert.equal(context,requestContext);return command;},
  });
  await assert.rejects(dispatch,error=>error.statusCode===400);
  input = {...input,currency:'USD',onlyOutsourcedServices:false};
  await assert.rejects(dispatch,error=>error.statusCode===400);
  input = {...input,onlyOutsourcedServices:true};
  assert.equal(await dispatch(),true);
  assert.equal(returned.status,200);
  assert.deepEqual(returned.data,input);
  input={kind:'vendor_correction',requestId:randomUUID(),version:1,amount:'68.25',currency:'USD',
    correctsId:randomUUID(),evidenceReference:'Checked original statement'};
  assert.equal(await dispatch(),true);
  assert.deepEqual(returned.data,input);
  input={...input,billReference:'Invented new bill'};
  await assert.rejects(dispatch,error=>error.statusCode===400);
  input={kind:'review',requestId:randomUUID(),version:1,evidenceReference:'Checked actual costs',
    coverage:{parts:true,labor:true,vendor:true}};
  await assert.rejects(dispatch,error=>error.statusCode===400);
  input={...input,expectedSourceFingerprint:'wrong'};
  await assert.rejects(dispatch,error=>error.statusCode===400);
  input={...input,expectedSourceFingerprint:'a'.repeat(64)};
  assert.equal(await dispatch(),true);
  assert.deepEqual(returned.data,input);
});

test('repair cost evidence is limited to effective company Office or Admin access and visible modules', async () => {
  const companyId = randomUUID();
  const locationId = randomUUID();
  const workorderId = randomUUID();
  const actor = {id:randomUUID(),role:'admin'};
  const context = {actor,sessionMode:'standard',companyIds:new Set([companyId]),
    companyRoles:new Map([[companyId,'mechanic']]),locationIds:new Set([locationId]),permissions:new Set(['inventory:cost-read'])};
  const workorder = {companyId,locationId};
  const scopeCalls = [];
  const deps = {
    requireAccess:async () => workorder,
    authorizeProduct:async () => {},
    authorizeModule:async (context,id,{moduleKey}) => {scopeCalls.push(moduleKey);},
    read:async scope => {assert.equal(scope.companyId,companyId);return {writable:true,events:[]};},
  };
  await assert.rejects(()=>getWorkorderRepairCosts(context,workorderId,deps),error=>error.statusCode===403);
  assert.deepEqual(scopeCalls,[]);
  const office = {...context,companyRoles:new Map([[companyId,'office']])};
  const result = await getWorkorderRepairCosts(office,workorderId,deps);
  assert.deepEqual(result.events,[]);
  assert.deepEqual(scopeCalls,['parts','diagnosisRepair']);
  await assert.rejects(()=>getWorkorderRepairCosts({...office,companyIds:new Set()},workorderId,deps),error=>error.statusCode===404);
});
