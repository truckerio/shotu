const token=/^(refresh|report):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?::(\d{1,4}):(\d{1,4}))?$/i;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function parseReportAction(value) {
 const match=token.exec(value || ''); if(!match || (match[1]==='refresh' && match[3]!==undefined) || (match[1]==='report' && match[3]===undefined)) return null;
 return {kind:match[1],id:match[2],chartIndex:Number(match[3]),pointIndex:Number(match[4])};
}
export function deriveReportAction(value,source,conversationId) {
 const action=parseReportAction(value); if(!action || !source || source.id!==action.id || source.conversation_id!==conversationId || source.result?.type!=='report' || !source.result.plan) return null;
 const plan=structuredClone(source.result.plan); if(action.kind==='refresh') return plan;
 const filter=source.result.report?.charts?.[action.chartIndex]?.points?.[action.pointIndex]?.filter;
 if(!filter || typeof filter!=='object' || Array.isArray(filter) || Object.keys(filter).some(key=>!['locationIds','period','partId','supplierId','vehicleId','customerId','currency'].includes(key))) return null;
 if(filter.locationIds) {if(!Array.isArray(filter.locationIds) || !filter.locationIds.length || filter.locationIds.some(id=>!plan.locationIds?.includes(id))) return null; plan.locationIds=filter.locationIds;}
 if(filter.period) {const period=filter.period; if(!/^\d{4}-\d{2}-\d{2}$/.test(period.from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(period.to || '') || period.from<plan.period.from || period.to>plan.period.to || period.from>period.to) return null; plan.period=period;}
 plan.filters={...(plan.filters || {})};
 for(const key of ['partId','supplierId','vehicleId','customerId']) if(filter[key]) {if(!uuid.test(filter[key]) || (plan.filters[key] && plan.filters[key]!==filter[key])) return null; plan.filters[key]=filter[key];}
 if(filter.currency) {if(!/^[A-Z]{3}$/.test(filter.currency) || (plan.currency && plan.currency!==filter.currency)) return null; plan.currency=filter.currency;}
 return plan;
}
