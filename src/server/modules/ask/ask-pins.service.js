import {AuthError} from '../../auth/errors.js';
import {isAskPeriod} from './ask-report-operators.js';
import {authorizeConversation} from './ask-service.js';
import * as pins from '../../db/repositories/ask-pins.repo.js';
const invalid=()=>new AuthError(400,'ASK_PIN_DATES_INVALID','Choose valid report dates.');
export function resolvePinnedDates(policy,timezone,now=new Date()) {
 let parts; try {parts=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);} catch {throw invalid();}
 if(policy?.kind==='fixed') {if(!isAskPeriod(policy.period)) throw invalid();return {...policy.period};}
 if(policy?.kind!=='rolling') throw invalid();
 const part=key=>parts.find(p=>p.type===key).value;
 const today=`${part('year')}-${part('month')}-${part('day')}`;
 const date=new Date(`${today}T00:00:00Z`); const day=d=>d.toISOString().slice(0,10);
 switch(policy.preset) {
 case 'this_week': date.setUTCDate(date.getUTCDate()-((date.getUTCDay()+6)%7));return {from:day(date),to:today};
 case 'last_week': {date.setUTCDate(date.getUTCDate()-((date.getUTCDay()+6)%7)-7); const from=day(date); date.setUTCDate(date.getUTCDate()+6); return {from,to:day(date)};}
 case 'this_month': return {from:`${today.slice(0,7)}-01`,to:today};
 case 'last_month': {date.setUTCDate(0);const to=day(date);date.setUTCDate(1);return {from:day(date),to};}
 case 'last_30_days': date.setUTCDate(date.getUTCDate()-29);return {from:day(date),to:today};
 default: throw invalid();
 }
}
export function validatePinPolicy(policy,plan) {
 resolvePinnedDates(policy,plan.timezone);
 if(plan.comparisonPeriod && policy.kind!=='fixed') throw new AuthError(409,'ASK_PIN_COMPARISON_FIXED','Reports with a comparison must use fixed dates.');
 if(plan.comparisonPeriod && (policy.period.from!==plan.period.from || policy.period.to!==plan.period.to)) throw new AuthError(409,'ASK_PIN_COMPARISON_FIXED','Keep the original fixed dates for this comparison report.');
 return policy;
}
export function pinMetadata(row) {
 return {id:row.id,name:row.name,sourceRunId:row.source_run_id,companyId:row.company_id,datePolicy:row.date_policy,timezone:row.plan.timezone,period:row.plan.period,hasComparison:Boolean(row.plan.comparisonPeriod),updatedAt:row.updated_at};
}
export async function authorizePin(pin,context,dependencies={},plan=pin.plan) {
 return authorizeConversation({company_id:pin.company_id,location_ids:plan.locationIds},context,{...dependencies,financial:true,plans:[plan]});
}
export async function authorizePinnedRun(run,context,dependencies={}) {
 const execution=run.input_context?.pinnedExecution;
 if(!execution) return;
 const pin=await pins.getPin(execution.pinId,run.ownerId || run.owner_id,dependencies.pool);
 if(!pin || pin.execution_conversation_id!==run.conversation_id || pin.company_id!==(run.companyId || run.company_id)) throw new AuthError(404,'ASK_NOT_FOUND','Report not found.');
 await authorizePin(pin,context,dependencies,execution.plan);
}
