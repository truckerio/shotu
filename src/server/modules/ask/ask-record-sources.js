import { searchPurchaseInvoiceDocuments } from '../../db/repositories/invoice-extractions.repo.js';
import { operationalRecordSources } from './ask-operational-record-sources.js';
import { effectiveCompanyContext } from '../../auth/company-role.js';
import { searchCustomerDirectory } from '../customers/customer-directory.service.js';
import { searchScopedUnitIdentities } from '../vehicles/units-directory.service.js';
import { queryAuthorizedWorkorders } from '../workorders/workorder-operations.service.js';
import { queryInspectionSummaries } from '../inspections/inspection.service.js';
import { searchScopedPurchaseOrderIdentities } from '../inventory/inventory-purchasing.service.js';
import { searchInventoryMasterParts } from '../inventory/inventory-count-imports.service.js';
import { effectiveInventoryScope, resolveInventoryResourceScope } from '../inventory/inventory-effective-scope.js';
import { searchStaffInvoiceIdentities } from '../customer-documents/customer-documents.service.js';
import { searchScopedSupplierInvoiceIdentities } from '../invoice-extraction/invoice-extraction.service.js';
import { listUnitServiceHistory, readServiceHistorySyncState } from '../../db/repositories/service-history.repo.js';
import { serviceHistoryFreshness } from '../workorders/unit-service-history.service.js';
import { withReportReadTransaction } from '../reports/reports.service.js';
import { authorizeAskScope } from './ask-analytics.service.js';
import { authorizeAskHistoryAccess } from './ask-history.service.js';
import { resolveProductModuleQueryScope } from '../access/product-module-access.service.js';

const escapeLike=value=>String(value || '').replace(/[\\%_]/g,match=>`\\${match}`);
const at=(path,fields)=>`${path}?${new URLSearchParams(fields)}`;
const inventory=(section,fields={})=>at('/',{view:'inventory',adminView:'inventory',inventorySection:section,...fields});
const date=value=>value ? new Date(value).toISOString().slice(0,10) : null;
const scoped=(row,scope)=>row.companyId===scope.companyId && scope.locationIds.includes(row.locationId);
export const recordStatusLabel=value=>value ? value[0].toUpperCase()+value.slice(1).replaceAll('_',' ') : null;
const field=(id,label,format)=>({id,label,...(format?{format}:{})});

async function workorders(input,context,dependencies) {
  const history=input.dateBasis==='closed';
  const completionPeriod=history || (Boolean(input.period) && ['closed','odoo_entered'].includes(input.status));
  const lifecycle=history ? ['closed','odoo_entered'] : input.status==='active' ? ['open','accepted','in_progress'] : input.status ? [input.status] : undefined;
  const result=await queryAuthorizedWorkorders(context,{
    selectedLocationIds:input.locationIds,search:escapeLike(input.text),recordIds:input.ids,pageSize:input.limit,
    relatedAssetId:input.vehicleId,lifecycle,recordPeriod:input.period,recordDateBasis:completionPeriod?'closed':'created',
    ...(completionPeriod?{sortBy:'closedAt',sortDirection:'desc'}:{}),
  },dependencies.workorders);
  return result.items.filter(row=>scoped(row,input));
}

async function inspections(input,context,dependencies) {
  const result=await queryInspectionSummaries(context,{
    selectedLocationIds:input.locationIds,search:escapeLike(input.text),recordIds:input.ids,limit:input.limit,
    relatedAssetId:input.vehicleId,status:input.status,recordPeriod:input.period,recordDateBasis:input.dateBasis || (input.period && input.status==='completed' ? 'completed' : null),
  },dependencies.inspections);
  return result.items.filter(row=>scoped(row,input));
}

async function parts(input,context,dependencies) {
  const {companyId,locationIds:[locationId]}=input;
  if (input.ids) {
    effectiveInventoryScope(context,{companyId,locationId});
    return (await Promise.all(input.ids.map(async id=>{
      try {
        const scope=await resolveInventoryResourceScope(context,'part',id,dependencies.parts);
        return scope.companyId===companyId ? {id} : null;
      } catch(error) {
        if (error?.statusCode===404) return null;
        throw error;
      }
    }))).filter(Boolean);
  }
  const result=await searchInventoryMasterParts(new URLSearchParams({locationId,q:input.text,limit:input.limit}),context,dependencies.parts);
  return result.items;
}

const companyParam = scope => scope?.companyId ? {companyId:scope.companyId} : {};
export function purchaseOrderHref(row,scope) {
  return inventory('purchases',{purchaseOrderId:row.id,purchaseOrderNumber:row.number,
    taskLocation:row.locationId,...companyParam(scope)});
}

const invoiceSource = id => '/api/office/invoice-extractions/'+encodeURIComponent(id)+'/source';

export async function purchaseInvoiceLinks(orders,scope,context,dependencies={}) {
  const links=new Map();
  const locations=new Map(orders.filter(order=>scoped(order,scope) || (!order.companyId && scope.locationIds.includes(order.locationId)))
    .map(order=>[order.id,order.locationId]));
  if (!locations.size) return links;
  const read=dependencies.supplierInvoices || {};
  const documents=await searchScopedSupplierInvoiceIdentities(context,{
    companyId:scope.companyId,locationIds:[...new Set(locations.values())],orderIds:[...locations.keys()],
  },{search:searchPurchaseInvoiceDocuments,query:dependencies.client?.query.bind(dependencies.client) || read.query});
  for (const doc of documents) {
    if (!locations.has(doc.po) || doc.locationId!==locations.get(doc.po)) continue;
    if (!links.has(doc.po)) links.set(doc.po,[]);
    const entries=links.get(doc.po);
    const label='Invoice '+(doc.number || doc.reference || entries.length+1);
    if (doc.sourceAvailable) entries.push({id:doc.id,label,href:invoiceSource(doc.id)});
    else if (doc.bill) entries.push({id:doc.bill,bill:true,label:'Download '+label,
      href:'/api/office/inventory/purchasing/'+doc.po+'/bills/'+doc.bill});
    else entries.push({id:doc.id,label,href:inventory('inbound',{invoiceRun:doc.id,taskLocation:doc.locationId,...companyParam(scope)})});
  }
  return links;
}

// Uploaded bills are governed by the PO itself. Intake links must also
// survive the ordinary supplier-invoice recheck when a saved answer opens.
export function purchaseInvoiceAccess(links,scope) {
  const ids=[...new Set([...links.values()].flat().filter(link=>!link.bill).map(link=>link.id))];
  const checks=[];
  for (let i=0;i<ids.length;i+=10) checks.push({kind:'supplier_invoice',companyId:scope.companyId,
    locationIds:scope.locationIds,ids:ids.slice(i,i+10)});
  return checks;
}

export const recordSources = Object.freeze({
  ...operationalRecordSources,
  customer:{
    label:'customer',plural:'Customers',columns:[field('name','Customer'),field('address','Address')],
    search:(input,context,dependencies)=>searchCustomerDirectory(context,input,dependencies.customerDirectory),
    project:(row,scope)=>({id:row.id,name:row.name,address:row.address,target:{kind:'customer',id:row.id,companyId:scope.companyId}}),
    identities:row=>[row.name],
  },
  vehicle:{
    label:'unit',plural:'Units',columns:[field('unit','Unit'),field('type','Type'),field('customer','Directory customer'),field('vin','VIN'),field('plate','Plate')],
    search:(input,context,dependencies)=>searchScopedUnitIdentities(context,input,dependencies.units),
    project:row=>({id:row.id,unit:row.unitNo || row.name || row.vin || row.id,type:row.unitType,customer:row.customerName,vin:row.vin,plate:row.licensePlate,target:{kind:'vehicle',id:row.id,companyId:row.companyId,locationId:row.locationId || null}}),
    identities:row=>[row.unitNo,row.name,row.vin,row.licensePlate,row.serial],
  },
  workorder:{
    label:'workorder',plural:'Workorders',module:'workorders',
    columns:[field('serial','Workorder'),field('status','Status'),field('unit','Unit'),field('shop','Shop'),field('created','Created (UTC)'),field('closed','Closed (UTC)')],
    search:workorders,
    project:row=>({id:row.id,serial:row.serial,status:recordStatusLabel(row.lifecycle),unit:row.asset?.unitNo || row.asset?.name,shop:row.location?.name,created:date(row.createdAt),closed:date(row.closedAt),href:at('/',{workorder:row.id})}),
    identities:row=>[row.serial],
  },
  inspection:{
    label:'inspection',plural:'Inspections',module:'inspections',
    columns:[field('number','Inspection'),field('status','Status'),field('result','Result'),field('unit','Unit'),field('requested','Requested (UTC)'),field('completed','Completed (UTC)')],
    search:inspections,
    project:(row,_scope,context)=>({id:row.id,number:row.inspectionNumber,status:recordStatusLabel(row.status),result:recordStatusLabel(row.result),unit:row.asset?.unitNo || row.asset?.name,requested:date(row.requestedAt),completed:date(row.completedAt),
      href:at('/',{...(context.actor.role==='admin'?{adminView:'operations'}:{}),from:'inspection',inspection:row.id,anchor:'summary'})}),
    identities:row=>[row.inspectionNumber],
  },
  purchase:{
    label:'purchase order',plural:'Purchase orders',columns:[field('number','Purchase order'),field('supplier','Supplier'),field('status','Status'),field('created','Created (UTC)'),field('total','Order amount','money')],
    search:(input,context,dependencies)=>searchScopedPurchaseOrderIdentities(context,input,dependencies.purchases),
    project:(row,scope)=>({id:row.id,number:row.number,supplier:row.supplier,status:recordStatusLabel(row.status),created:date(row.createdAt),
      total:row.total ?? null,currency:row.currency,
      href:purchaseOrderHref(row,scope)}),
    identities:row=>[row.number],
  },
  part:{
    label:'part',plural:'Parts',columns:[field('number','Part'),field('description','Description'),field('uom','Stocking unit')],
    search:parts,
    project:(row,scope)=>({id:row.id,number:row.partNumber,description:row.description,uom:row.uomCode,
      target:{kind:'part',id:row.id,companyId:scope.companyId,locationId:scope.locationIds[0]}}),
    identities:row=>[row.partNumber,row.barcode,...(row.referenceNumbers || [])],
  },
  supplier_invoice:{
    label:'supplier invoice',plural:'Supplier invoice intake',columns:[field('number','Supplier invoice'),field('vendor','Supplier'),field('status','Intake status'),field('issued','Reviewed invoice date'),field('total','Reviewed amount','money')],
    search:(input,context,dependencies)=>searchScopedSupplierInvoiceIdentities(context,input,dependencies.supplierInvoices),
    project:(row,scope)=>({id:row.id,number:row.number || row.fileName,vendor:row.vendor,status:recordStatusLabel(row.status),issued:row.invoiceDate,total:row.total ?? null,currency:row.currency,
      ...(row.sourceAvailable ? {invoiceLinks:[{id:row.id,label:'Original invoice',href:invoiceSource(row.id)}]} : {}),
      href:inventory('inbound',{invoiceRun:row.id,taskLocation:row.locationId,...companyParam(scope)})}),
    identities:row=>[row.number,row.fileName],
  },
  invoice:{
    label:'customer invoice',plural:'Customer invoices',columns:[field('number','Customer invoice'),field('customer','Customer'),field('issued','Issued (UTC)'),field('status','Status'),field('total','Total','money')],
    search:(input,context,dependencies)=>searchStaffInvoiceIdentities(context,input,dependencies.invoices),
    project:row=>({id:row.id,number:row.number,customer:row.customer,status:recordStatusLabel(row.status),issued:date(row.issuedAt),total:row.total,currency:row.currency,
      target:{kind:'invoice',id:row.id,companyId:row.companyId,locationId:row.locationId,workorderId:row.workorderId,documentId:row.documentId}}),
    identities:row=>[row.number],
  },
});

export async function readNativeVehicleHistory(scope,context,dependencies,{vehicleId,period,limit}) {
  const kinds=['workorder','inspection'];
  const results=await Promise.all(kinds.map(async kind=>{
    const entry=await recordSearchScope(kind,scope,context,dependencies);
    if (!entry.scope.locationIds.length) return {kind,unavailable:true};
    const isWorkorder=kind==='workorder';
    const rows=await recordSources[kind].search({
      ...entry.scope,vehicleId,period,limit,status:isWorkorder?null:'completed',dateBasis:isWorkorder?'closed':'completed',
    },entry.company,dependencies);
    const projected=rows.map(row=>{
      const source=recordSources[kind].project(row,entry.scope,entry.company);
      return {...source,record:source.serial || source.number,completed:date(row.closedAt || row.completedAt)};
    });
    return {kind,scope:entry.scope,rows:projected};
  }));
  return results;
}

export async function readOdooVehicleHistory(scope,context,dependencies,{vehicleId,period,limit,ids}) {
  const company=effectiveCompanyContext(context,scope.companyId);
  if (company.actor.role!=='admin' && !ids) return {unavailable:true};
  try {
    return await withReportReadTransaction(dependencies,async client=>{
      const authorized=await authorizeAskScope(scope,company,{client});
      await authorizeAskHistoryAccess(null,authorized,company,{client});
      const db={query:client.query.bind(client)};
      const history=await listUnitServiceHistory(scope.companyId,vehicleId,null,{limit,sourceProvider:'odoo',period,recordIds:ids},db);
      const sync=await readServiceHistorySyncState(scope.companyId,'odoo',db);
      return {rows:history.items.map(row=>{
        const verified=row.dateKind==='verified_completed';
        const record=row.reference || row.id;
        const status=recordStatusLabel(row.status);
        const completed=date(verified?row.completedAt:row.recordedAt);
        const dateEvidence=verified?'Verified completion':'Recorded date';
        return {id:row.id,record,status,completed,dateEvidence,target:{
          kind:'odoo_service_order',id:row.id,companyId:scope.companyId,assetId:vehicleId,
          record,status,date:completed,dateEvidence,serviceLines:row.serviceLines.slice(0,8).map(line=>line.slice(0,240)),
        }};
      }),freshness:serviceHistoryFreshness(sync),overflow:Boolean(history.nextCursor)};
    });
  } catch(error) {
    if (!ids && [403,404].includes(error?.statusCode)) return {unavailable:true};
    throw error;
  }
}

export async function recordSearchScope(kind,scope,context,dependencies={}) {
  const company=effectiveCompanyContext(context,scope.companyId);
  const moduleKey=recordSources[kind].module;
  if (!moduleKey) return {company,scope};
  const usable=await (dependencies.resolveRecordModuleScope || resolveProductModuleQueryScope)(company,{moduleKey,capability:'read'});
  return {company,scope:{...scope,locationIds:scope.locationIds.filter(id=>usable.locationIds.includes(id))}};
}
