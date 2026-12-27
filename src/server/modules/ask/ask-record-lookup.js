import { authorizeCreatedOrders } from './ask-created-workorders.js';
import { AuthError } from '../../auth/errors.js';
import { listAskContext } from './ask-access.js';
import { parseRecordQuery, RECORD_DATE_BASIS } from './ask-record-query.js';
import { purchaseOrderHref, purchaseInvoiceAccess, purchaseInvoiceLinks, readNativeVehicleHistory, readOdooVehicleHistory, recordSearchScope, recordSources, recordStatusLabel } from './ask-record-sources.js';

import { readAskWorkorderRecordDetails, authorizeAskWorkorderRecordDetails } from './ask-workorder-record-details.js';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const limit=10;
const isId=value=>typeof value==='string' && uuid.test(value);
const unavailable=()=>new AuthError(404,'ASK_NOT_FOUND','Record not found.');
const noAccess=()=>new AuthError(403,'ASK_RECORD_FORBIDDEN','You do not have access to these records.');
const validList=(items,max)=>Array.isArray(items) && items.length<=max && items.every(isId) && new Set(items).size===items.length;
const guidance=(text,recordPending)=>({type:'clarification',text,sources:[],recordPending});
const odooKind='odoo_vehicle_history';

async function search(kind,input,context,dependencies) {
  const {company,scope}=await recordSearchScope(kind,input,context,dependencies);
  if (recordSources[kind].module && !scope.locationIds.length) throw noAccess();
  const rows=await recordSources[kind].search({...scope,limit:input.limit || limit+1},company,dependencies);
  return {rows,scope,company};
}

function accessFor(kind,scope,rows,{customerId,vehicleId}={}) {
  return {kind,companyId:scope.companyId,locationIds:scope.locationIds,ids:rows.map(row=>row.id),
    ...(customerId ? {customerId} : {}),...(vehicleId ? {vehicleId} : {})};
}

async function authorization(access,scope,context,dependencies) {
  if (access?.kind==='workorder' && access.createdList) return authorizeCreatedOrders(access,scope,context,dependencies);
  const {kind,companyId,ids,customerId,vehicleId}=access || {};
  // Older persisted customer results did not store location metadata.
  const requested=access?.locationScope==='requested';
  if(access?.locationScope!==undefined && !requested) throw unavailable();
  const locations=access?.locationIds || (kind==='customer' ? scope.locationIds : null);
  const odoo=kind===odooKind;
  if ((!Object.hasOwn(recordSources,kind) && !odoo) || companyId!==scope.companyId
    || !validList(ids,limit) || !validList(locations,100) || (!requested && locations.some(id=>!scope.locationIds.includes(id)))
    || (customerId!==undefined && (!['vehicle','invoice','estimate','payment','service_plan'].includes(kind) || !isId(customerId)))
    || (vehicleId!==undefined && (!['workorder','inspection','service_plan','fill',odooKind].includes(kind) || !isId(vehicleId)))
    || (odoo && !vehicleId)) throw unavailable();
  if (access.detailModules!==undefined && (kind!=='workorder' || ids.length!==1)) throw unavailable();
  const narrow={companyId,locationIds:locations};
  for (const [relatedKind,relatedId] of [['customer',customerId],['vehicle',vehicleId]]) {
    if (!relatedId) continue;
    // Resolve related identity in the original authorized conversation. Its
    // location can differ from the shop that performed service.
    const related=await search(relatedKind,{...scope,ids:[relatedId],text:''},context,dependencies);
    if (!related.rows.some(row=>row.id===relatedId)) throw unavailable();
  }
  const input={...narrow,ids,text:'',customerId,vehicleId};
  const result=odoo
    ? {...await readOdooVehicleHistory(narrow,context,dependencies,input),scope:narrow}
    : await search(kind,input,context,dependencies);
  const visible=new Set(result.rows.map(row=>row.id));
  if (result.scope.locationIds.length!==locations.length || ids.some(id=>!visible.has(id))) throw unavailable();
  if (access.detailModules!==undefined) await authorizeAskWorkorderRecordDetails(ids[0],access.detailModules,narrow,context,dependencies);
}

export async function authorizeAskRecordResult(access,scope,context,dependencies={}) {
  try { return await authorization(access,scope,context,dependencies); }
  catch(error) { if ([403,404].includes(error?.statusCode)) throw unavailable(); throw error; }
}

function choiceResult(query,stage,rows,scope,context,relations={}) {
  const kind=stage==='record' ? query.kind : stage;
  const source=recordSources[kind];
  const choices=rows.slice(0,limit).map(row=>{
    const projected=source.project(row,scope,context);
    const label=projected[source.columns[0].id] || row.id;
    const detail=[projected.address || projected.shop || projected.supplier || projected.plate || projected.vin,'ID '+row.id.slice(0,8)].filter(Boolean).join(' · ');
    return {id:`record-choice:${row.id}`,label:`${label} · ${detail}`};
  });
  return {...guidance(`Choose a ${source.label}. You can also refine the search.`,{query,stage,...relations}),
    choices,recordAccess:accessFor(kind,scope,rows.slice(0,limit),stage==='record'?relations:{})};
}

function matchesExactly(kind,row,text) {
  const normal=value=>String(value || '').trim().toLowerCase();
  return [row.id,...recordSources[kind].identities(row)].some(value=>normal(value)===normal(text));
}

async function resolveRelation(kind,text,selectedId,query,scope,context,dependencies) {
  const matches=await search(kind,{
    ...scope,text:selectedId ? '' : text,ids:selectedId ? [selectedId] : null,
    ...(kind==='vehicle' ? {unitType:query.unitType} : {}),
  },context,dependencies);
  const exact=matches.rows.filter(row=>matchesExactly(kind,row,text));
  const candidates=selectedId ? matches.rows : exact.length && matches.rows.length<=limit ? exact : matches.rows;
  const label=recordSources[kind].label;
  if (!candidates.length) return {response:guidance(`No matching ${label} in this scope. Enter its name or number.`,{query,stage:kind})};
  if (candidates.length!==1) return {response:choiceResult(query,kind,candidates,matches.scope,matches.company)};
  return {row:candidates[0]};
}

async function describeScope(query,scope,context,dependencies) {
  const contextLabels=await (dependencies.recordContext || listAskContext)(context,dependencies.pool);
  const companyName=contextLabels.companies.find(company=>company.id===scope.companyId)?.name || null;
  const locations=['customer','part','supplier'].includes(query.kind) ? [] : contextLabels.locations
    .filter(location=>location.companyId===scope.companyId && scope.locationIds.includes(location.id))
    .map(location=>({id:location.id,name:location.name}));
  return {companyId:scope.companyId,companyName,locations,...(query.filters?.period ? {period:query.filters.period,timezone:scope.timezone} : {})};
}

function manifest(title,scope,tables,notices,sources) {
  return {title,scope,metrics:[],charts:[],tables,notices,sources,asOf:new Date().toISOString()};
}

async function receiptDocuments(rows,projected,scope,context,dependencies) {
  const invoiceIds=[...new Set(rows.map(row=>row.invoiceRunId).filter(Boolean))];
  const orderIds=[...new Set(rows.flatMap(row=>row.orderIds || []))];
  const related=async(kind,ids)=>ids.length ? (await search(kind,{...scope,ids,text:'',limit:ids.length},context,dependencies)).rows : [];
  const invoices=await related('supplier_invoice',invoiceIds);
  const orders=await related('purchase',orderIds);
  const links=await purchaseInvoiceLinks(orders,scope,context,dependencies);
  const attached=new Map();
  for (const [index,row] of rows.entries()) {
    const target=projected[index];
    const invoice=invoices.find(item=>item.id===row.invoiceRunId && item.locationId===row.locationId);
    if (invoice) {
      const detail=recordSources.supplier_invoice.project(invoice,scope);
      target.invoiceLinks=detail.invoiceLinks || [{id:invoice.id,label:'Invoice intake',href:detail.href}];
      attached.set(row.id,target.invoiceLinks);
    }
    const matched=orders.filter(order=>order.locationId===row.locationId && row.orderIds.includes(order.id));
    if (matched.length) target.purchaseOrders=matched.map(order=>({
      id:order.id,number:order.number,locationId:order.locationId,href:purchaseOrderHref(order,scope),
      invoiceLinks:(links.get(order.id) || []).filter(link=>link.id!==invoice?.id)
    }));
  }
  const checks=purchaseInvoiceAccess([...links.values(),...attached.values()],scope);
  for (let i=0;i<orders.length;i+=limit) checks.push(accessFor('purchase',scope,orders.slice(i,i+limit)));
  return checks;
}

async function render(query,rows,scope,context,selection,related,overflow,dependencies) {
  const source=recordSources[query.kind];
  const {customer,vehicle}=related;
  const title=customer ? (query.kind==='vehicle' ? `Units linked to ${customer.name}` : `${source.plural} for ${customer.name}`)
    : vehicle ? `${source.plural} for ${vehicle.unitNo || vehicle.name || 'selected unit'}` : source.plural;
  const projected=rows.map(row=>source.project(row,scope,context));
  const links=query.kind==='purchase' ? await purchaseInvoiceLinks(rows,scope,context,dependencies) : new Map();
  for (const row of projected) if (links.has(row.id)) row.invoiceLinks=links.get(row.id);
  const invoiceAccess=query.kind==='receipt' ? await receiptDocuments(rows,projected,scope,context,dependencies)
    : purchaseInvoiceAccess(links,scope);
  const sources=projected.map(row=>({id:row.id,label:row[source.columns[0].id] || source.label,...(row.href?{href:row.href}:{}),...(row.target?{target:row.target}:{})}));
  const notices=[...(source.notices || []),...(overflow ? [`Showing the first ${limit} matching records. Add a more specific name or number to narrow the results.`] : [])];
  if (query.filters?.period) {
    const status=query.filters.status;
    const basis=query.kind==='workorder' && ['closed','odoo_entered'].includes(status) ? 'workorder closure date'
      : query.kind==='inspection' && status==='completed' ? 'inspection completion date'
      : RECORD_DATE_BASIS[query.kind].toLowerCase();
    notices.push(`Date filter uses ${basis}.`);
  }
  if (query.filters?.status) notices.push(`Current status filter: ${recordStatusLabel(query.filters.status)}.`);
  if (customer && query.kind==='invoice') notices.push('Only invoices explicitly linked to this directory account are included. Older invoices may lack the account link.');
  if (customer && ['estimate','payment'].includes(query.kind)) notices.push('Only issued documents explicitly linked to this directory account are included. Older documents may lack the account link.');
  if (!projected.length && customer && query.kind==='vehicle') notices.push('The unit directory has no visible customer-to-unit links for this customer in the selected scope.');
  const detail=query.kind==='workorder' && query.mode==='single' && rows.length===1
    ? await readAskWorkorderRecordDetails(rows[0].id,scope,context,dependencies) : null;
  if(detail) notices.push(...detail.notices);
  const recordAccess=accessFor(query.kind,scope,rows,{customerId:customer?.id,vehicleId:vehicle?.id});
  if(detail) recordAccess.detailModules=detail.detailModules;
  return {
    type:'record_lookup',
    text:projected.length ? title : customer && query.kind==='vehicle' ? `No linked units found for ${customer.name} in this scope.`
      : `No matching ${source.plural.toLowerCase()} in this scope.`,
    sources,recordQuery:query,recordAccess,
    ...(invoiceAccess.length ? {recordRelatedAccess:invoiceAccess} : {}),
    ...(selection ? {recordSelection:selection} : {}),
    report:{
      ...manifest(title,await describeScope(query,scope,context,dependencies),
        [{id:query.kind,title,columns:source.columns,rows:projected},...(detail?.tables || [])],notices,sources),
      ...(query.kind==='purchase' && query.mode==='list' && rows[0]?.purchaseSummary
        ? {purchaseSummary:rows[0].purchaseSummary} : {}),
    },
  };
}

async function vehicleHistory(query,scope,context,dependencies,vehicle,period) {
  const input={vehicleId:vehicle.id,period,limit:limit+1};
  const [native,odoo]=await Promise.all([
    readNativeVehicleHistory(scope,context,dependencies,input),
    readOdooVehicleHistory(scope,context,dependencies,{...input,limit}),
  ]);
  const unit=recordSources.vehicle.project(vehicle,scope,context);
  const title=`Service history for ${unit.unit}`;
  const sources=[];
  const relatedAccess=[];
  const tables=[];
  const notices=[];
  const nativeColumns=[{id:'record',label:'Record'},{id:'completed',label:'Completed (UTC)'},{id:'status',label:'Status'}];
  for (const entry of native) {
    const label=entry.kind==='workorder' ? 'Closed workorders' : 'Completed inspections';
    if (entry.unavailable) {
      notices.push(`${label} are unavailable with your current module access.`);
      continue;
    }
    const rows=entry.rows.slice(0,limit);
    relatedAccess.push(accessFor(entry.kind,entry.scope,rows,input));
    tables.push({id:entry.kind,title:label,columns:nativeColumns,rows});
    sources.push(...rows.map(row=>({id:row.id,label:row.record,href:row.href})));
    if (entry.rows.length>limit) notices.push(`Showing the ${limit} most recent ${label.toLowerCase()}. Narrow the dates to see a specific period.`);
  }
  if (odoo.unavailable) notices.push('Odoo archive records require company admin access and all active shops. Imported orders have no historical shop attribution.');
  else {
    const columns=[{id:'record',label:'Odoo service order'},{id:'completed',label:'Date (UTC)'},{id:'dateEvidence',label:'Date evidence'},{id:'status',label:'Odoo status'}];
    relatedAccess.push(accessFor(odooKind,scope,odoo.rows,input));
    tables.push({id:odooKind,title:'Company-wide Odoo archive',columns,rows:odoo.rows});
    sources.push(...odoo.rows.map(row=>({id:row.id,label:`Odoo service order ${row.record}`,target:row.target})));
    notices.push('Odoo archive orders have no historical shop attribution. Recorded dates alone do not verify completion.');
    notices.push(odoo.freshness.lastSucceededAt ? `Last successful Odoo history sync: ${odoo.freshness.lastSucceededAt}.` : 'No successful Odoo history sync is recorded.');
    if (['stale','unavailable'].includes(odoo.freshness.state)) notices.push('Odoo archive freshness is unavailable or stale.');
    if (odoo.overflow) notices.push(`Showing the ${limit} most recent Odoo archive orders. Narrow the dates to see a specific period.`);
  }
  if (period) notices.push('Dates use native completion, or an explicitly labeled Odoo recorded date when verified completion is missing.');
  if (!tables.some(table=>table.rows.length)) notices.push('No matching history is recorded in the sources available to you.');
  return {
    type:'record_lookup',text:title,sources,recordQuery:query,
    recordSelection:{stage:'vehicle',id:vehicle.id},recordAccess:accessFor('vehicle',scope,[vehicle]),recordRelatedAccess:relatedAccess,
    report:manifest(title,await describeScope(query,scope,context,dependencies),tables,notices,sources),
  };
}

export async function lookupAskRecords(rawQuery,scope,context,dependencies={},selection=null) {
  const query=parseRecordQuery(rawQuery);
  if (!query || (selection && (!isId(selection.id) || !['customer','vehicle','record'].includes(selection.stage)
    || [selection.customerId,selection.vehicleId].some(id=>id!==undefined && !isId(id))))) throw unavailable();
  const period=query.filters?.period ? {...query.filters.period,timezone:scope.timezone || 'UTC'} : null;
  const source=recordSources[query.kind];
  if (!query.query && !query.customer && !query.filters && !selection && (query.mode==='single' || query.kind==='part')) {
    return guidance(`Which ${source.label} should I look up? Enter its name or number.`,{query,stage:'record'});
  }
  if (query.kind==='part' && query.query.length<2) return guidance('Enter at least two characters of the part number or description.',{query,stage:'record'});
  let customer,vehicle;
  if (query.customer) {
    const picked=selection?.stage==='customer' ? selection.id : selection?.customerId;
    const result=await resolveRelation('customer',query.customer,picked,query,scope,context,dependencies);
    if (result.response) return result.response;
    customer=result.row;
  }
  const requestedUnit=query.filters?.unit || (query.kind==='vehicle_history' ? query.query : '');
  const pickedUnit=selection?.stage==='vehicle' ? selection.id : selection?.vehicleId;
  if (requestedUnit || pickedUnit) {
    const result=await resolveRelation('vehicle',requestedUnit,pickedUnit,query,scope,context,dependencies);
    if (result.response) return result.response;
    vehicle=result.row;
  }
  if (query.kind==='vehicle_history') {
    if (!vehicle) return guidance('Which unit’s service history should I show? Enter its unit number, VIN, or plate.',{query,stage:'vehicle'});
    return vehicleHistory(query,scope,context,dependencies,vehicle,period);
  }
  const relations={...(customer?{customerId:customer.id}:{}),...(vehicle?{vehicleId:vehicle.id}:{})};
  const selectedRecord=selection?.stage==='record' ? selection.id : null;
  const searchInput={...scope,text:query.query,unitType:query.unitType,period,status:query.filters?.status,...relations};
  if (query.kind!=='part' && (selectedRecord || isId(query.query))) {
    searchInput.ids=[selectedRecord || query.query];
    searchInput.text='';
  }
  const match=await search(query.kind,searchInput,context,dependencies);
  const candidates=selectedRecord ? match.rows.filter(row=>row.id===selectedRecord) : match.rows;
  if (selectedRecord && !candidates.length) throw unavailable();
  const overflow=candidates.length>limit;
  const exact=candidates.filter(row=>matchesExactly(query.kind,row,query.query));
  const stableSelection=selection || (vehicle ? {stage:'vehicle',id:vehicle.id} : customer ? {stage:'customer',id:customer.id} : null);
  if (!selectedRecord && query.mode==='single') {
    const ranked=exact.length && !overflow ? exact : candidates;
    if (ranked.length>1) return choiceResult(query,'record',ranked,match.scope,match.company,relations);
    return render(query,ranked,match.scope,match.company,ranked.length ? {stage:'record',id:ranked[0].id,...relations} : stableSelection,
      {customer,vehicle},false,dependencies);
  }
  return render(query,candidates.slice(0,limit),match.scope,match.company,stableSelection,{customer,vehicle},overflow,dependencies);
}

export function parseRecordAction(action) {
  const match=/^(record-choice|record-refresh):(.+)$/.exec(action || '');
  return match && isId(match[2]) ? {type:match[1],id:match[2]} : null;
}
