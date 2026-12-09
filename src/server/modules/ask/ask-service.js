import { authorizeProductModule } from '../access/product-module-access.service.js';
import { listProductModuleAccessRules } from '../../db/repositories/product-module-access.repo.js';
import { withReportReadTransaction } from '../reports/reports.service.js';
import { authorizeAskScope, authorizeAskPlanAccess, resolveAskEntities, executeAskPlan } from './ask-analytics.service.js';
import { authorizeAskAccess, currentAskContext, listAskContext } from './ask-access.js';
import { unsupportedAskRequest } from './ask-capability-guard.js';
import { requireCurrentChoiceAuthorization } from './ask-choice-access.js';
import { parseReportAction, deriveReportAction } from './ask-actions.js';
import { answerWorkorderContext, authorizeContextRecord } from './ask-context.js';
import { answerAppHelp } from './ask-help.service.js';
import { interpretAsk } from './ask-provider.js';
import * as repo from '../../db/repositories/ask.repo.js';

function budgetClient(client,milliseconds) {
  const deadline=Date.now()+milliseconds;
  return {query:async (...args)=>{const remaining=deadline-Date.now(); if(remaining<=0) throw Object.assign(new Error('The report took too long.'),{code:'ASK_TIME_LIMIT'}); await client.query("select set_config('statement_timeout',$1,true)",[String(Math.min(5000,remaining))]); try {return await client.query(...args);} catch(error) {if(error.code==='57014') throw Object.assign(new Error('The report took too long.'),{code:'ASK_TIME_LIMIT'}); throw error;}}};
}
export async function authorizeConversation(row,context,{financial=false,plans=[],records=[],lookups=[],...dependencies}={}) {
  const scope={companyId:row.company_id || row.companyId,locationIds:row.location_ids || row.locationIds};
  await withReportReadTransaction(dependencies,async rawClient=>{
    const client=budgetClient(rawClient,5000);
    await authorizeAskAccess(scope,context,client);
    if(financial) await authorizeAskScope(scope,context,{client});
    for (const lookup of lookups) {
      if (!Array.isArray(lookup.lookupModules) || lookup.lookupModules.some(key=>key!=='workorders')) throw new Error('Invalid lookup authorization metadata.');
      const lookupScope={companyId:scope.companyId,locationIds:lookup.lookupLocationIds};
      await authorizeAskAccess(lookupScope,context,client);
      await authorizeAskScope(lookupScope,context,{client});
      for (const moduleKey of lookup.lookupModules) for (const locationId of lookup.lookupLocationIds) await authorizeProductModule(context,{companyId:scope.companyId,locationId,moduleKey},'read',{listRules:params=>listProductModuleAccessRules(params,{query:client.query.bind(client)})});
    }
    for (const plan of plans) {
      const planScope={companyId:scope.companyId,locationIds:plan.locationIds || scope.locationIds};
      await authorizeAskAccess(planScope,context,client);
      await authorizeAskPlanAccess(plan,planScope,context,{client});
    }
  });
  for (const record of records) await authorizeContextRecord(record,scope,context,dependencies);
}
export async function executeAskQuestion(run,context,dependencies={}) {
  const unsupported=unsupportedAskRequest(run.text); if (unsupported) return unsupported;
  if (/^(?:report|refresh):/i.test(run.choiceId || '')) {
    const action=parseReportAction(run.choiceId);
    const source=action && await repo.getAskRun(action.id,run.ownerId,dependencies.pool);
    const plan=source && new Date(source.created_at)<=new Date(run.created_at) && deriveReportAction(run.choiceId,source,run.conversation_id);
    if(!plan) return {type:'unavailable',text:'That report action is no longer available.',sources:[]};
    await authorizeConversation(source,context,{...dependencies,financial:true,plans:[source.result.plan,plan]});
    return withReportReadTransaction(dependencies,async rawClient=>{
      const client=budgetClient(rawClient,45000);
      const scope=await authorizeAskScope({companyId:run.companyId,locationIds:plan.locationIds},context,{client});
      const report=await executeAskPlan(plan,scope,context,{client});
      return report.type==='unavailable' ? report : {type:'report',text:report.title || 'Report ready.',sources:report.sources || [],plan,report};
    });
  }
  const prior=run.input_context?.priorPlan || null;
  const latest=run.input_context?.latest || null;
  const pendingClarification=latest?.type==='clarification' && latest.clarificationContext && !run.choiceId;
  if (!pendingClarification) {
    const contextual=await answerWorkorderContext(run,context,dependencies);
    if(contextual) return contextual;
    const help=answerAppHelp(run.text);
    if(help) return help;
  }
  if (run.choiceId && latest?.pending) requireCurrentChoiceAuthorization(latest);
  const choice=run.choiceId && latest?.type==='clarification' && latest.choices?.some(item=>item.id===run.choiceId) ? latest : null;
  if (run.choiceId && !choice) return {type:'clarification',text:'That choice is no longer available. Please ask again.',sources:[]};
  if(choice?.pending?.accessPlan) await authorizeConversation(run,context,{...dependencies,financial:true,plans:[choice.pending.accessPlan],lookups:choice.authorizationMetadata ? [choice.authorizationMetadata] : []});
  if (prior) await authorizeConversation(run,context,{...dependencies,financial:true,plans:[prior]});
  let clarificationContext;
  if (pendingClarification) {
    const saved=latest.clarificationContext;
    const exchanges=(Array.isArray(saved.exchanges) ? saved.exchanges : []).slice(-3).map(item=>({question:String(item.question || '').slice(0,240),answer:item.answer == null ? null : String(item.answer).slice(0,2000)}));
    if(exchanges.length && exchanges.at(-1).answer===null) exchanges.at(-1).answer=run.text.slice(0,2000);
    clarificationContext={originalQuestion:String(saved.originalQuestion || '').slice(0,2000),exchanges};
  }
  const interpretation=choice?.pending?.interpretation || await (dependencies.interpret || interpretAsk)({question:run.text,previousPlan:prior,period:prior?.period || run.period,initialFilters:prior?.filters || run.initial_filters,currency:prior?.currency || run.currency,timezone:run.timezone || 'UTC',clarificationContext},dependencies);
  const selections={...(choice?.pending?.selections || {})};
  if(choice) {const [index,id]=run.choiceId.split(':'); selections[index]=id;}
  if(interpretation.clarification) return {type:'clarification',text:interpretation.clarification,sources:[],clarificationContext:{originalQuestion:clarificationContext?.originalQuestion || run.text.slice(0,2000),exchanges:[...(clarificationContext?.exchanges || []),{question:interpretation.clarification,answer:null}].slice(-3)}};
  return withReportReadTransaction(dependencies,async rawClient=>{
    const client=budgetClient(rawClient,45000);
    const intentText=`${clarificationContext?.originalQuestion || ''} ${run.text}`;
    const expand=/\b(?:all|every|each)\s+(?:shops?|yards?|locations?)\b/i.test(intentText);
    const narrowed=prior?.locationIds;
    const authorizedLocations=(await listAskContext(context,dependencies.pool)).locations.filter(location=>location.companyId===run.companyId).map(location=>location.id);
    if (authorizedLocations.length>100) throw Object.assign(new Error('Too many locations.'),{code:'ASK_RESULT_TOO_LARGE'});
    const changingLocation=interpretation.entitySearch.some(search=>search.kind==='location');
    const locationIds=expand || changingLocation ? authorizedLocations : Array.isArray(narrowed) && narrowed.length && narrowed.every(id=>authorizedLocations.includes(id)) ? narrowed : run.locationIds;
    let scope=await authorizeAskScope({companyId:run.companyId,locationIds},context,{client});
    if (interpretation.entitySearch.some(search=>search.kind==='truck' || search.kind==='vehicle')) {
      for (const location of scope.locations) await authorizeProductModule(context,{companyId:scope.companyId,locationId:location.id,moduleKey:'workorders'},'read',{listRules:params=>listProductModuleAccessRules(params,{query:client.query.bind(client)})});
    }
    const lookupLocationIds=[...scope.locationIds];
    const resolutions=await resolveAskEntities(interpretation.entitySearch,scope,{client,context});
    const filters={...(prior?.filters || run.initial_filters || {})};
    for(const [expression,key] of [[/\b(?:all|any)\s+parts?\b|\bclear\s+(?:the\s+)?part\s+filter\b/i,'partId'],[/\b(?:all|any)\s+(?:trucks?|vehicles?)\b|\bclear\s+(?:the\s+)?vehicle\s+filter\b/i,'vehicleId'],[/\b(?:all|any)\s+suppliers?\b|\bclear\s+(?:the\s+)?supplier\s+filter\b/i,'supplierId'],[/\b(?:all|any)\s+customers?\b|\bclear\s+(?:the\s+)?customer\s+filter\b/i,'customerId']]) if(expression.test(intentText)) delete filters[key];
    for(const [index,item] of resolutions.entries()) {
      const selected=selections[index] && item.choices.find(candidate=>candidate.id===selections[index]);
      if(item.unsupported || !item.choices.length) { const question=`No matching ${item.kind} was found in the selected scope. Please specify it another way.`; return {type:'clarification',text:question,sources:[],clarificationContext:{originalQuestion:clarificationContext?.originalQuestion || run.text.slice(0,2000),exchanges:[...(clarificationContext?.exchanges || []),{question,answer:null}].slice(-3)}}; }
      if(!selected && (item.overflow || item.choices.length!==1)) {
        const accessPlan={...(interpretation.metrics.length===1 ? {metric:interpretation.metrics[0]} : {metrics:interpretation.metrics}),groupBy:interpretation.groupBy,filters:{},period:interpretation.period,timezone:run.timezone || 'UTC'};
        return {type:'clarification',text:`Choose a ${item.kind}.`,sources:[],requiresFinancial:true,authorizationMetadata:{lookupLocationIds,lookupModules:interpretation.entitySearch.some(search=>['truck','vehicle','customer'].includes(search.kind)) ? ['workorders'] : []},choices:item.choices.map(candidate=>({id:`${index}:${candidate.id}`,label:candidate.label})),pending:{interpretation,selections,accessPlan}};
      }
      const id=(selected || item.choices[0]).id;
      if(item.kind==='location') scope={...scope,locationIds:[id],locations:scope.locations.filter(location=>location.id===id)};
      else filters[({part:'partId',supplier:'supplierId',truck:'vehicleId',vehicle:'vehicleId',customer:'customerId'})[item.kind]]=id;
    }
    const plan={...(interpretation.metrics.length===1 ? {metric:interpretation.metrics[0]} : {metrics:interpretation.metrics}),groupBy:interpretation.groupBy,filters,locationIds:scope.locationIds,...(interpretation.order ? {order:interpretation.order} : {}),period:interpretation.period,timezone:run.timezone || 'UTC',...((interpretation.currency || prior?.currency || run.currency) ? {currency:interpretation.currency || prior?.currency || run.currency} : {})};
    const report=await executeAskPlan(plan,scope,context,{client});
    if(report.type==='unavailable') return report;
    return {type:'report',text:report.title || 'Report ready.',sources:report.sources || [],plan,report};
  });
}
export function askWorkerDependencies(dependencies={}) {
  return {
    claim:()=>repo.claimAskRun(dependencies.pool),
    currentContext:id=>currentAskContext(id,dependencies.pool),
    authorize:(run,context,result)=>{requireCurrentChoiceAuthorization(result); return authorizeConversation(run,context,{...dependencies,financial:result?.type==='report' || result?.requiresFinancial,plans:result?.type==='report' ? [result.plan] : result?.pending?.accessPlan ? [result.pending.accessPlan] : [],records:result?.accessRecord ? [result.accessRecord] : [],lookups:result?.authorizationMetadata ? [result.authorizationMetadata] : []});},
    interpret:(run,context)=>executeAskQuestion(run,context,dependencies),
    finish:(id,token,result)=>repo.finishAskRun(id,token,result,dependencies.pool),
    fail:(id,token,error)=>repo.failAskRun(id,token,error,dependencies.pool),
    onError:dependencies.onError,
  };
}
