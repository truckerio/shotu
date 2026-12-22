import { askChartKind } from '../../../../shared/ask-chart.js';
import { addFraction, divideFraction, fraction, formatMinorUnits, multiplyFraction, parseFinancialDecimal, roundHalfUp, isSupportedFinancialCurrency } from '../customer-documents/financial-money.js';
import { askCalendarActionPeriod, calendarGrains } from './ask-report-operators.js';

function decimal(value) {
 const text=String(value); const neg=text.startsWith('-');
 const parsed=parseFinancialDecimal(neg?text.slice(1):text,{maximumScale:20,maximumIntegerDigits:30});
 return neg?multiplyFraction(parsed,fraction(-1n)):parsed;
}
function exactSum(values) {
 let sum=fraction(0n); let scale=0;
 for(const value of values) { const text=String(value); scale=Math.max(scale,(text.split('.')[1]||'').length); sum=addFraction(sum,decimal(text)); }
 return formatMinorUnits(roundHalfUp(sum,scale),scale);
}
function unknown(row) { return row.value===null || Number(row.unknownCount||0)>0; }
function mean(rows) {
 if (rows.some(row=>row.sampleCount==null||row.weightSum==null)) return rows.length===1?rows[0].value:null;
 const seconds=rows.reduce((sum,row)=>addFraction(sum,decimal(row.weightSum)),fraction(0n));
 const count=rows.reduce((sum,row)=>sum+BigInt(row.sampleCount),0n);
 return count===0n?null:formatMinorUnits(roundHalfUp(divideFraction(seconds,fraction(count*3600n)),4),4);
}
const priceMetrics = new Set(['received_unit_cost','received_min_unit_cost','received_max_unit_cost']);
function total(rows,metric) {
 if (priceMetrics.has(metric)) {
  const known=rows.filter(row=>row.value!=null);
  if (!known.length) return null;
  if (metric==='received_unit_cost') {
   const amount=known.reduce((sum,row)=>addFraction(sum,decimal(row.priceAmount)),fraction(0n));
   const quantity=known.reduce((sum,row)=>addFraction(sum,decimal(row.priceQuantity)),fraction(0n));
   return quantity.numerator>0n ? formatMinorUnits(roundHalfUp(divideFraction(amount,quantity),4),4) : null;
  }
  const order=metric==='received_min_unit_cost'?'value_asc':'value_desc';
  return known.reduce((best,row)=>compareAskValues(row,best,order)<0?row:best).value;
 }
 if(metric==='received_value'||metric==='direct_received_value'||metric==='consumed_known_cost'||metric.startsWith('repair_known_')) { const known=rows.filter(row=>row.value!=null); return known.length?exactSum(known.map(row=>row.value)):null; }
 if(rows.some(unknown)) return null;
 if(metric==='workorder_turnaround_hours') return mean(rows);
 return exactSum(rows.map(row=>row.value));
}
export function aggregateAskRows(rows,groupBy,metric) {
 const groups=new Map();
 for(const row of rows) {
  const dimensions=groupBy.map(key=>[key,row[`${key}Id`] ?? (key==='customer'?row.id:row[key])]);
  const key=JSON.stringify([row.currency||row.unit,...(priceMetrics.has(metric)?[row.pricePartId]:[]),dimensions]);
  const group=groups.get(key)||[]; group.push(row); groups.set(key,group);
 }
 return [...groups.entries()].map(([id,items])=>{
  const row={...items[0],id};
  // Distinct counts belong to one SQL group. Never inherit or sum them
  // when merging overlapping sources (e.g. physical fills and jobs).
  if (items.length>1) delete row.preview;
  if(!groupBy.includes('yard')) {row.yard='All selected yards';delete row.yardId;}
  row.value=total(items,metric);
  if (priceMetrics.has(metric)) {
   row.priceAmount=exactSum(items.filter(item=>item.priceAmount!=null).map(item=>item.priceAmount));
   row.priceQuantity=exactSum(items.filter(item=>item.priceQuantity!=null).map(item=>item.priceQuantity));
  }
  row.unknownCount=items.reduce((sum,item)=>sum+BigInt(item.unknownCount||0),0n).toString();
  if(metric==='workorder_turnaround_hours' && items.every(item=>item.weightSum!=null&&item.sampleCount!=null)) {
   row.weightSum=exactSum(items.map(item=>item.weightSum));
   row.sampleCount=items.reduce((sum,item)=>sum+BigInt(item.sampleCount),0n).toString();
  }
  return row;
 });
}
function pointFacts(rows,metric) {
 const facts=rows.length===1 ? {...rows[0].preview} : {};
 if (rows.every(row=>row.unknownCount!=null)) {
  facts.unknownCount=rows.reduce((sum,row)=>sum+BigInt(row.unknownCount),0n).toString();
 }
 if (metric==='workorder_turnaround_hours' && rows.every(row=>row.sampleCount!=null)) {
  facts.sampleCount=rows.reduce((sum,row)=>sum+BigInt(row.sampleCount),0n).toString();
 }
 if (priceMetrics.has(metric) && rows[0].uom) {
  const known=rows.filter(row=>row.value!=null && row.priceQuantity!=null);
  if (known.length) {
   facts.priceQuantity=exactSum(known.map(row=>row.priceQuantity));
   facts.uom=rows[0].uom;
  }
 }
 return facts;
}

function actionFilter(row,groupBy,unit,money,unitCount,period) {
 if(groupBy.includes('status') || (!money && unitCount>1)) return undefined;
 const result={};
 for(const key of groupBy) {
  if(calendarGrains.includes(key)) {
   result.period=askCalendarActionPeriod(key,row[`${key}Id`] || row[key],period);
   if(!result.period) return undefined;
   continue;
  }
  const id=row[`${key}Id`]; if(!id) return undefined;
  if(key==='yard') result.locationIds=[id]; else result[`${key}Id`]=id;
 }
 if(money && unit && unit!=='Unknown') result.currency=unit;
 return result;
}
export function presentAskReport({metric,label,rows,groupBy,money=false,order,period}) {
 const summaries=[]; const charts=[]; const units=new Map(); const priceUnits=new Map();
 for(const row of rows) { const unit=money?row.currency||row.unit:row.unit; const key=priceMetrics.has(metric)?JSON.stringify([unit,row.pricePartId]):unit||'Unknown'; const group=units.get(key)||[]; group.push(row); units.set(key,group); if(priceMetrics.has(metric)) {const seen=priceUnits.get(row.pricePartId)||new Set();seen.add(unit);priceUnits.set(row.pricePartId,seen);} }
 const distinctJobs=metric==='consumed_jobs' && (
  groupBy.some(key=>calendarGrains.includes(key) || key==='part' || key==='partFamily') ||
  (groupBy.includes('yard') && new Set(rows.map(row=>row.yardId)).size>1)
 );
 for(const [unitKey,unitRows] of units) {
  const unit=(money?unitRows[0].currency||unitRows[0].unit:unitRows[0].unit)||'Unknown';
  const displayLabel=priceMetrics.has(metric)?`${label} · ${unitRows[0].pricePart}`:label;
  const meta=money?{currency:unit==='Unknown'?undefined:unit}:{unit};
  if (!distinctJobs) summaries.push({id:`${metric}:${unitKey}`,label:displayLabel,value:total(unitRows,metric),unknownCount:unitRows.reduce((sum,row)=>sum+BigInt(row.unknownCount||0),0n).toString(),...meta});
  const axes=[...calendarGrains,'yard','part','partFamily','vehicle','supplier'].filter(axis=>groupBy.includes(axis));
  for(const axis of axes) {
   const other=groupBy.filter(key=>key!=='yard'&&key!==axis);
   const series=new Map();
   for(const row of unitRows) {
    const remaining=axis==='yard'?other:other.concat(groupBy.includes('yard')?['yard']:[]);
    const key=JSON.stringify(remaining.map(name=>[name,row[`${name}Id`]||row[name]]));
    const existing=series.get(key)||{rows:[],suffix:remaining.map(name=>row[name]).filter(Boolean).join(' · ')}; existing.rows.push(row); series.set(key,existing);
   }
   if(series.size>12) continue;
   for(const [key,entry] of series) {
    if(entry.rows.length>100) continue;
    const buckets=new Map();
    for(const row of entry.rows) { const id=row[`${axis}Id`]||row[axis]||'Unknown'; const bucket=buckets.get(id)||{label:row[axis]||'Unknown',rows:[]}; bucket.rows.push(row); buckets.set(id,bucket); }
    if(distinctJobs && [...buckets.values()].some(bucket=>bucket.rows.length>1)) continue;
    const timeAxis=calendarGrains.includes(axis);
    const points=[...buckets.entries()].map(([id,bucket])=>({key:String(id),label:bucket.label,value:total(bucket.rows,metric),...pointFacts(bucket.rows,metric),...(timeAxis?{grain:axis}:{}),...((filter=>filter?{filter}:{})(actionFilter(bucket.rows[0],groupBy,unit,money,priceMetrics.has(metric)?priceUnits.get(unitRows[0].pricePartId).size:units.size,period))),...(bucket.rows.some(row=>Number(row.unknownCount||0)>0)?{valueStatus:'partial'}:{})})).sort((a,b)=>['value_desc','value_asc'].includes(order)&&!timeAxis?compareAskValues(a,b,order):a.label.localeCompare(b.label));
    charts.push({id:`${metric}:${unitKey}:${axis}:${key}`,kind:askChartKind(metric,points),title:`${displayLabel} by ${axis==='partFamily'?'part family':axis}${entry.suffix?` · ${entry.suffix}`:''}`,...meta,points});
   }
  }
 }
 return {metrics:summaries,charts};
}
export function useAskRowBudget(dependencies, count) {
 const budget=dependencies.budget ||= {remainingRows:5000};
 if (!Number.isInteger(budget.remainingRows) || count>budget.remainingRows) return false;
 budget.remainingRows-=count; return true;
}

export function compareAskValues(a,b,order='value_desc') {
 if(a.value==null) return b.value==null?0:1;
 if(b.value==null) return -1;
 const left=decimal(a.value),right=decimal(b.value);
 const diff=left.numerator*right.denominator-right.numerator*left.denominator;
 const direction=order==='value_asc'?-1:1;
 return diff>0n?-direction:diff<0n?direction:0;
}
export function orderAskRows(rows,order) {
 if (!['value_desc','value_asc'].includes(order)) return rows;
 return [...rows].sort((a,b)=>(a.value==null || b.value==null) ? compareAskValues(a,b,order) : String(a.currency||a.unit||'').localeCompare(String(b.currency||b.unit||'')) || compareAskValues(a,b,order));
}
export function askSourceHref(metric,plan={},row={}) {
 if (plan.companyId && row.vehicleId && row.vehicle && row.vehicle!=='Unassigned') return `/?${new URLSearchParams({view:'units',adminView:'units',companyId:plan.companyId,unitId:row.vehicleId})}`;
 if (metric.startsWith('received_')||metric.startsWith('stock_')) {
  if ((row.partFamilyId || plan.filters?.partFamilyId) && !(row.partId || plan.filters?.partId)) return undefined;
  const locationId=row.yardId || (plan.locationIds?.length===1 ? plan.locationIds[0] : undefined);
  if (!locationId) return undefined;
  const params=new URLSearchParams({view:'inventory',adminView:'inventory',inventorySection:'reports',reportView:metric.startsWith('stock_')?'stock':'purchases'});
  params.set('reportLocation',locationId);
  const currency=row.currency || (metric==='received_value' && isSupportedFinancialCurrency(row.unit) ? row.unit : plan.currency);
  if(currency) params.set('reportCurrency',currency);
  const grain=calendarGrains.find(key=>row[key]);
  const period=(grain && askCalendarActionPeriod(grain,row[grain],plan.period)) || plan.period;
  if(period?.from) params.set('reportFrom',period.from);
  if(period?.to) params.set('reportTo',period.to);
  if(row.partId||plan.filters?.partId) params.set('reportPart',row.partId||plan.filters.partId);
  if(row.supplierId||plan.filters?.supplierId) params.set('reportSupplier',row.supplierId||plan.filters.supplierId);
  return `/?${params}`;
 }

 if(metric.startsWith('inspection_')) return '/?adminView=operations&inspectionView=list';
 return '/?adminView=operations';
}

export function askPartRecordHref(row,scope,plan={}) {
 const locationId=row.yardId || (scope.locationIds.length===1 ? scope.locationIds[0] : undefined);
 const partId=row.partId || plan.filters?.partId;
 if (!locationId || !partId || !scope.locationIds.includes(locationId)) return undefined;
 return '/?'+new URLSearchParams({view:'inventory',adminView:'inventory',inventorySection:'stock',
  companyId:scope.companyId,taskLocation:locationId,partId});
}
