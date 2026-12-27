import { listAskContext } from './ask-access.js';
import { query } from '../../db/pool.js';
import { AuthError } from '../../auth/errors.js';
import { resolveWorkorderModuleDecisions } from '../workorders/workorder-module-access.service.js';
import { queryAuthorizedWorkorders } from '../workorders/workorder-operations.service.js';
import { recordSearchScope, recordSources } from './ask-record-sources.js';
import { reviewQuantities } from './ask-quantity-review.js';

const pageSize=200;
const maxRows=1000;
const unavailable=()=>new AuthError(404,'ASK_NOT_FOUND','Workorder review unavailable.');

// Parts on the saved form are listed quantities, including imported jobs
// without stock movements. Never infer that these were installed.
async function listedParts(companyId,locationId,ids) {
  return (await query(`
    select w.id, array(select jsonb_build_object(
      'partNo',left(line->>'partNo',120),'description',left(line->>'description',240),
      'qty',left(line->>'qty',40),'uomCode',left(line->>'uomCode',30))
      from jsonb_array_elements(case when jsonb_typeof(w.form_data->'parts')='array'
        then w.form_data->'parts' else '[]'::jsonb end) line) as parts
    from operational_workorders w where w.company_id=$1 and w.location_id=$2 and w.id=any($3::uuid[])
  `,[companyId,locationId,ids])).rows;
}

async function load(scope,context,deps,period,ids) {
  const {company,scope:allowed}=await recordSearchScope('workorder',scope,context,deps);
  if (!allowed.locationIds.length || allowed.locationIds.length!==scope.locationIds.length) throw unavailable();
  const rows=[];
  if (ids && !ids.length) return rows;
  for (let page=1;page<=maxRows/pageSize;page++) {
    const result=await queryAuthorizedWorkorders(company,{
      selectedLocationIds:allowed.locationIds,recordIds:ids,page,pageSize,sortBy:'createdAt',sortDirection:'desc',
      recordDateBasis:'created',recordPeriod:period,
    },deps.workorders);
    if (result.total>maxRows) return null;
    for (const row of result.items) {
      if (row.companyId!==scope.companyId || !allowed.locationIds.includes(row.locationId)) throw unavailable();
      rows.push(row);
    }
    if (rows.length===result.total) break;
    if (!result.items.length || page===maxRows/pageSize) throw unavailable();
  }
  if (new Set(rows.map(row=>row.id)).size!==rows.length) throw unavailable();
  return rows;
}

// The operations query enforces per-record visibility. Detail module
// decisions depend on company, user, role and yard, so resolve per yard.
async function readableParts(rows,scope,context,deps) {
  const readable=[];
  for (const locationId of scope.locationIds) {
    const row=rows.find(item=>item.locationId===locationId);
    if (!row) continue;
    const {workorder,decisions}=await (deps.reviewDecisions || resolveWorkorderModuleDecisions)(context,row.id);
    if (workorder.id!==row.id || workorder.companyId!==scope.companyId || workorder.locationId!==locationId) throw unavailable();
    if (['read','write','required'].includes(decisions.parts?.access)) readable.push(locationId);
  }
  return readable;
}

export async function authorizeCreatedOrders(access,scope,context,deps) {
  const {companyId,locationIds,ids,partsLocations}=access;
  if (companyId!==scope.companyId || !Array.isArray(locationIds) || !Array.isArray(ids) ||
      !locationIds.length || ids.length>maxRows) throw unavailable();
  if (locationIds.some(id=>!scope.locationIds.includes(id))) {
    if (access.locationScope!=='requested' || locationIds.length!==1 || deps.sharedReportLocations) throw unavailable();
    const labels=await (deps.recordContext || listAskContext)(context,deps.pool);
    if (!labels.locations.some(l=>l.companyId===companyId && l.id===locationIds[0])) throw unavailable();
  }
  const narrow={companyId,locationIds};
  const rows=await load(narrow,context,deps,undefined,ids);
  const visible=new Set(rows?.map(row=>row.id));
  if (!rows || rows.length!==ids.length || ids.some(id=>!visible.has(id))) throw unavailable();
  if (partsLocations?.length) {
    const allowed=await readableParts(rows,narrow,context,deps);
    if (partsLocations.some(id=>!allowed.includes(id))) throw unavailable();
  }
}

export async function createdOrders(request,scope,context,deps,labels) {
  const {period,review}=request;
  const {companyId,locationIds,timezone}=scope;
  const locations=labels.locations.filter(l=>l.companyId===companyId && locationIds.includes(l.id)).map(({id,name})=>({id,name}));
  if (locations.length!==locationIds.length) throw unavailable();
  const rows=await load(scope,context,deps,{...period,timezone});
  if (!rows) return {type:'clarification',text:'More than 1,000 workorders match. Choose a shorter creation period or a single shop.',sources:[]};
  const partsLocations=review ? await readableParts(rows,scope,context,deps) : [];
  const evidence=new Map();
  for (const locationId of partsLocations) {
    const ids=rows.filter(row=>row.locationId===locationId).map(row=>row.id);
    const records=await (deps.listedParts || listedParts)(companyId,locationId,ids);
    for (const {id,parts} of records) {
      if (!ids.includes(id)) throw unavailable();
      evidence.set(id,parts.map(p=>({part:p.partNo,description:p.description,quantity:p.qty,unit:p.uomCode,status:'Listed'})));
    }
  }
  const source=recordSources.workorder;
  const projected=rows.map(row=>source.project(row));
  const title=locations.map(l=>l.name).join(', ')+' · '+period.from+' – '+period.to;
  let text=title+' · '+rows.length+' workorders created.';
  const columns=[...source.columns];
  const notices=[];
  if (review && rows.length) {
    const checks=reviewQuantities(rows.map(({id})=>({id,lines:evidence.get(id)})));
    const flagged=checks.filter(c=>c.flagged).length;
    const checked=checks.filter(c=>c.checked).length;
    const compared=checks.filter(c=>c.compared).length;
    const brakes=checks.filter(c=>c.brake).length;
    text+=' '+flagged+' flagged for review. '+checked+' with listed quantities, '+compared+' with comparable parts, '+(rows.length-checked)+' not reviewed.';
    if (brakes) text+=' '+brakes+' orders list brake parts.';
    columns.splice(1,0,{id:'review',label:'Quantity review'});
    projected.forEach((row,i)=>{row.review=(checks[i].flagged?'Check: ':'')+checks[i].reason;});
    const priority=new Map(rows.map(({id},i)=>[id,checks[i].flagged?3:checks[i].brake?2:checks[i].checked?1:0]));
    projected.sort((a,b)=>priority.get(b.id)-priority.get(a.id));
    notices.push('Checks listed parts only. Flags indicate 10+ brake sets or kits, or at least 3× the median for the same part and unit on 3+ other matching jobs. Verify pack size, vehicle configuration and actual use before deciding a repair was unnecessary.');
  }
  const sources=projected.map(row=>({id:row.id,label:row.serial,href:row.href}));
  return {type:'record_lookup',text,sources,
    recordQuery:{kind:'workorder',mode:'list',query:'',customer:null,filters:{period,status:null,unit:null}},
    recordAccess:{kind:'workorder',companyId,locationIds,ids:rows.map(r=>r.id),partsLocations,...(request.requested ? {locationScope:'requested'} : {}),createdList:review?'review':'list'},
    report:{title,scope:{companyId,companyName:labels.companies.find(c=>c.id===companyId)?.name,locations,period,timezone},
      metrics:[],charts:[],tables:[{id:'workorder',title:'Workorders',columns,rows:projected}],notices,sources,asOf:new Date().toISOString()}};
}
