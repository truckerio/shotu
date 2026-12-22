import { purchaseDocuments } from './ask-purchase-links.js';
import { readPurchaseReceiptRows } from '../reports/purchase-receipts.repo.js';
import { currencyMinorDigits, formatMinorUnits, isSupportedFinancialCurrency, multiplyFraction, parseFinancialDecimal, roundHalfUp } from '../customer-documents/financial-money.js';
import { aggregateAskRows, askPartRecordHref, askSourceHref, orderAskRows, presentAskReport, useAskRowBudget } from './ask-presentation.service.js';
import { askCalendarBucket, askFamilyScopeNotice, calendarGrains, isAskPeriod } from './ask-report-operators.js';
import { PRODUCT_FAMILIES } from '../../../../shared/product-families.js';
import { resolveAskPartFamilyParts } from './ask-product-families.js';

const purchaseDimensions=['yard','part','partFamily',...calendarGrains,'supplier'];
const directDimensions=purchaseDimensions.filter(key=>key!=='supplier');
export const ASK_PURCHASE_PRICING_CAPABILITIES=Object.freeze({
 received_unit_cost:{label:'Weighted recorded unit price',source:'Posted purchase-order receipt unit prices',dimensions:purchaseDimensions},
 received_min_unit_cost:{label:'Lowest recorded unit price',source:'Posted purchase-order receipt unit prices',dimensions:purchaseDimensions},
 received_max_unit_cost:{label:'Highest recorded unit price',source:'Posted purchase-order receipt unit prices',dimensions:purchaseDimensions},
 direct_received_quantity:{label:'Non-PO stock received',source:'Posted accepted direct stock receipts without purchase-order delivery evidence',dimensions:directDimensions},
 direct_received_value:{label:'Known non-PO received stock value',source:'Posted accepted direct stock receipts without purchase-order delivery evidence',dimensions:directDimensions},
});
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const unavailable=text=>({type:'unavailable',text,sources:[]});
const decimal=value=>parseFinancialDecimal(String(value),{maximumScale:20,maximumIntegerDigits:30});
const exact=(value,scale)=>formatMinorUnits(roundHalfUp(value,scale),scale);
const directSql=`select r.id as receipt_id,rl.id as receipt_line_id,r.location_id,r.posted_at as received_at,
 rl.catalog_part_id,p.part_number,rl.quantity,rl.uom_code,rl.currency,rl.unit_cost
 from local_inventory_receipts r
 join inventory_receipts physical on physical.company_id=r.company_id and physical.id=r.id
 join inventory_receipt_lines rl on rl.company_id=r.company_id and rl.receipt_id=r.id
 join parts_catalog p on p.company_id=rl.company_id and p.id=rl.catalog_part_id
 where r.company_id=$1 and r.location_id=any($2::uuid[]) and r.source_type='direct' and r.status='posted'
 and r.disposition='accepted' and physical.provider='local_direct' and physical.status='confirmed'
 and r.posted_at>=($3::date::timestamp at time zone $5) and r.posted_at<(($4::date+1)::timestamp at time zone $5)
 and ($6::uuid is null or rl.catalog_part_id=$6) and ($7::uuid[] is null or rl.catalog_part_id=any($7))
 and ($8::text is null or rl.currency=$8 or rl.currency is null)
 and not exists(select 1 from inventory_purchase_delivery_lines dl
   join inventory_purchase_deliveries d on d.company_id=dl.company_id and d.id=dl.delivery_id
   where dl.company_id=rl.company_id and dl.receipt_line_id=rl.id and d.status='posted')
 order by r.posted_at,r.id,rl.id limit 5001`;

export async function executeAskPurchasePricingPlan(plan,authorized,context,dependencies) {
 const capability=ASK_PURCHASE_PRICING_CAPABILITIES[plan?.metric];
 if(!capability) return unavailable('That receipt measure is unavailable.');
 const direct=plan.metric.startsWith('direct_');
 const filters=plan.filters || {};
 const selectedCurrency=plan.metric==='direct_received_quantity'?null:plan.currency || null;
 if (typeof filters!=='object' || Array.isArray(filters) || !isAskPeriod(plan.period) || !Array.isArray(plan.groupBy) || new Set(plan.groupBy).size!==plan.groupBy.length
  || plan.groupBy.some(key=>!capability.dimensions.includes(key)) || plan.groupBy.filter(key=>calendarGrains.includes(key)).length>1
  || Object.entries(filters).some(([key,value])=>!['partId','partFamilyId',...(direct?[]:['supplierId'])].includes(key) || !uuid.test(value || ''))
  || (plan.order && !['value_asc','value_desc'].includes(plan.order))) return unavailable('Choose supported receipt groupings and filters.');
 if (plan.currency && (!/^[A-Z]{3}$/.test(plan.currency) || !isSupportedFinancialCurrency(plan.currency))) return unavailable('Choose a supported currency.');
 if (!direct && !plan.currency) return {...unavailable('Choose one currency to compare recorded unit prices.'),requiredField:'currency'};
 if (!direct && !filters.partId && !plan.groupBy.includes('part')) return unavailable('Choose an exact part or group by part so prices for different products stay separate.');
 let formatter;try {if(!plan.timezone) throw Error();formatter=new Intl.DateTimeFormat('en-CA',{timeZone:plan.timezone,year:'numeric',month:'2-digit',day:'2-digit'});} catch {return unavailable('Choose a valid time zone.');}
 let familyMatch;
 if(filters.partFamilyId) {
  try {familyMatch=await resolveAskPartFamilyParts(filters.partFamilyId,authorized.companyId,dependencies);}
  catch(error) {if(error.code==='ASK_PART_FAMILY_UNAVAILABLE') return unavailable(error.message);throw error;}
 }
 let records;
 if(direct) records=(await dependencies.client.query(directSql,[authorized.companyId,authorized.locationIds,plan.period.from,plan.period.to,plan.timezone,filters.partId || null,familyMatch?.partIds || null,selectedCurrency])).rows;
 else {
  const definition={period:plan.period,timezone:plan.timezone,filters:{currency:plan.currency,...(filters.partId?{catalogPartId:filters.partId}:{}),...(filters.supplierId?{supplierId:filters.supplierId}:{})}};
  const result=await readPurchaseReceiptRows(dependencies.client,definition,authorized,{maximumRows:5000,catalogPartIds:familyMatch?.partIds || null,includeUnknownCurrency:true});
  if(result.overflow) return unavailable('This report exceeds the 5,000-row result limit. Narrow the period or filters.');
  records=result.rows.filter(row=>Number(row.usable_quantity)>0);
 }
 if(!useAskRowBudget(dependencies,records.length)) return unavailable('This report exceeds the 5,000-row result limit. Narrow the period or filters.');
 const familyByPart=new Map();
 if(plan.groupBy.includes('partFamily') && !familyMatch && records.length) {
  const assigned=await dependencies.client.query('select catalog_part_id,family_code from parts_catalog_reporting_families where company_id=$1 and catalog_part_id=any($2::uuid[])',[authorized.companyId,[...new Set(records.map(row=>row.catalog_part_id).filter(Boolean))]]);
  for(const row of assigned.rows) familyByPart.set(row.catalog_part_id,PRODUCT_FAMILIES.find(family=>family.code===row.family_code));
 }
 const locations=new Map(authorized.locations.map(location=>[location.id,location.name]));
 const familyParts=familyMatch && new Set(familyMatch.partIds);
 let rows=[];
 const receipts=new Map();
 for(const record of records) {
  if(familyParts && !familyParts.has(record.catalog_part_id)) continue;
  if(selectedCurrency && record.currency && record.currency!==selectedCurrency) continue;
  const quantity=String(direct?record.quantity:record.usable_quantity), uom=record.uom_code;
  const parts=Object.fromEntries(formatter.formatToParts(new Date(record.received_at)).map(part=>[part.type,part.value]));
  const day=`${parts.year}-${parts.month}-${parts.day}`;
  if(direct && record.receipt_id) {
   const params=new URLSearchParams({view:'inventory',adminView:'inventory',inventorySection:'inbound',companyId:authorized.companyId,
     taskLocation:record.location_id,receiptId:record.receipt_id});
   receipts.set(record.receipt_id,{label:'Receipt · '+day+' · '+record.receipt_id.slice(0,8),href:'/?'+params});
  }
  const family=familyMatch?.family || familyByPart.get(record.catalog_part_id);
  const dimensions={part:record.part_number,partId:record.catalog_part_id,supplier:record.supplier_name,supplierId:record.supplier_id,
   ...(family?{partFamily:family.label,partFamilyId:family.id}:{})};
  for(const grain of calendarGrains) dimensions[grain]=dimensions[`${grain}Id`]=askCalendarBucket(day,grain);
  const known=record.unit_cost!=null && isSupportedFinancialCurrency(record.currency) && (direct || record.uom_code===record.receipt_uom_code);
  const amount=known?multiplyFraction(decimal(quantity),decimal(record.unit_cost)):null;
  const value=direct ? plan.metric==='direct_received_quantity'?quantity:known?exact(amount,currencyMinorDigits(record.currency)):null : known?exact(decimal(record.unit_cost),4):null;
  const row={id:record.receipt_line_id,yard:locations.get(record.location_id),yardId:record.location_id,
   ...Object.fromEntries(plan.groupBy.filter(key=>key!=='yard').flatMap(key=>[[key,dimensions[key] ?? 'Unclassified'],[`${key}Id`,dimensions[`${key}Id`] ?? null]])),
   value,unit:direct?(plan.metric==='direct_received_quantity'?uom:record.currency || 'Unknown'):`${record.currency || 'Unknown currency'} / ${uom}`,unknownCount:direct && plan.metric==='direct_received_quantity'?'0':known?'0':'1'};
  if(!direct) Object.assign(row,{uom,pricePartId:record.catalog_part_id || `receipt:${record.receipt_line_id}`,pricePart:record.part_number,priceAmount:amount?exact(amount,7):null,priceQuantity:known?quantity:null});
  rows.push(row);
 }
 const overview=[{label:'Receipt lines',name:String(rows.length)}];
 rows=aggregateAskRows(rows,plan.groupBy,plan.metric);
 for(const row of rows) {
  row.recordHref=askPartRecordHref(row,authorized,plan);
  const partId=row.partId || filters.partId;
  if(row.yardId) row.href=direct ? partId?`/?${new URLSearchParams({view:'inventory',adminView:'inventory',inventorySection:'stock',companyId:authorized.companyId,partId,taskLocation:row.yardId})}`:undefined : askSourceHref(plan.metric,plan,row);
 }
 const money=plan.metric==='direct_received_value';
 const documents=direct ? {recordLinks:[...receipts.values()]} : await purchaseDocuments(records,authorized,context,dependencies);
 return {...documents,title:capability.label,scope:{companyId:authorized.companyId,companyName:authorized.company.name,locations:authorized.locations,period:plan.period,timezone:plan.timezone,currency:selectedCurrency || undefined},
  ...presentAskReport({metric:plan.metric,label:capability.label,rows,groupBy:plan.groupBy,money,order:plan.order,period:plan.period}),
  tables:[{id:plan.metric,title:capability.label,overview,columns:[{id:'yard',label:'Yard'},...plan.groupBy.filter(key=>key!=='yard').map(id=>({id,label:id==='partFamily'?'Part family':id[0].toUpperCase()+id.slice(1)})),{id:'value',label:capability.label,format:money?'money':'quantity'},{id:'unit',label:money?'Currency':'Unit'},{id:'unknownCount',label:'Rows missing comparable cost'}],rows:orderAskRows(rows,plan.order)}],
  notices:[direct?'Non-PO accepted direct receipts only. Held, reversed, opening, transferred and returned stock are excluded. Receipts already represented by posted PO deliveries are excluded to avoid double counting. This is physical receipt evidence, not proof of supplier spend.':'Recorded PO receipt unit prices, excluding delivery, tax and transfer costs. Products, stocking units and currencies remain separate; weighted averages use quantities with comparable recorded prices only. This is not a landed-cost or future-price recommendation.',
   'Unknown costs remain unknown. No currency or stocking-unit conversion is performed.',...(plan.metric==='direct_received_quantity'?['Physical quantities include all cost currencies; a price currency does not change the quantity received.']:[]),...(familyMatch?[askFamilyScopeNotice(familyMatch,filters.partId)]:[])],
  sources:[{label:capability.source,href:direct?'/?view=inventory&adminView=inventory&inventorySection=stock':askSourceHref('received_quantity',plan)}],definition:plan,asOf:new Date().toISOString()};
}
