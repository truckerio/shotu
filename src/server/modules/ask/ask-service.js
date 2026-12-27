import { conversationalRecord } from './ask-conversational-records.js';
import { explainLimit, namedShop, shopMentions, unclearShop } from './ask-language.js';
import { parseWorkorderRequest, unsupportedReviewFilters, workorderFollowup } from './ask-workorder-request.js';
import { createdOrders } from './ask-created-workorders.js';
import { purchaseInvoiceAccess } from './ask-record-sources.js';
import { attentionRequest } from './ask-attention-request.js';
import { authorizePinnedRun } from './ask-pins.service.js';
import { authorizeProductModule } from '../access/product-module-access.service.js';
import { listProductModuleAccessRules } from '../../db/repositories/product-module-access.repo.js';
import { withReportReadTransaction } from '../reports/reports.service.js';
import { ASK_CAPABILITIES, authorizeAskScope, authorizeAskPlanAccess, resolveAskEntities, executeAskPlan } from './ask-analytics.service.js';
import { authorizeAskAccess, currentAskContext, listAskContext } from './ask-access.js';
import { requireCurrentChoiceAuthorization } from './ask-choice-access.js';
import { parseReportAction, deriveReportAction } from './ask-actions.js';
import { answerWorkorderContext, authorizeContextRecord } from './ask-context.js';
import { answerScopedAppHelp } from './ask-help.service.js';
import { lookupAskRecords, authorizeAskRecordResult, parseRecordAction } from './ask-record-lookup.js';
import { explicitRecordQuery, hasReportQualifiers, parseRecordQuery, unquotedText } from './ask-record-query.js';
import { explicitArchiveScope, interpretAsk } from './ask-provider.js';
import * as repo from '../../db/repositories/ask.repo.js';
import { reportEntitySwitchDirective, implicitSwitchKind } from './ask-entity-switch.js';
import { isSupportedFinancialCurrency } from '../customer-documents/financial-money.js';

function budgetClient(client,milliseconds) {
  const deadline=Date.now()+milliseconds;
  return {query:async (...args)=>{const remaining=deadline-Date.now(); if(remaining<=0) throw Object.assign(new Error('The report took too long.'),{code:'ASK_TIME_LIMIT'}); await client.query("select set_config('statement_timeout',$1,true)",[String(Math.min(5000,remaining))]); try {return await client.query(...args);} catch(error) {if(error.code==='57014') throw Object.assign(new Error('The report took too long.'),{code:'ASK_TIME_LIMIT'}); throw error;}}};
}
const scalarFilters={
  part:'partId',supplier:'supplierId',truck:'vehicleId',vehicle:'vehicleId',customer:'customerId',partFamily:'partFamilyId',
};
const currentLocationWords=/(?:(?:the )?(?:current(?:ly)?(?: selected)?|selected|same)|this|that) (?:location|shop|yard)s?/;
const currentLocationReference=new RegExp(`^${currentLocationWords.source}$`,'i');
const currentLocationMention=new RegExp(`\\b${currentLocationWords.source}(?=[.!?,;]|$|\\s+(?:and|plus|along with)\\b)`,'i');
const useCurrentLocationDirective=new RegExp(`^use ${currentLocationMention.source}`,'i');
const mixedLocationQuestion='Which locations should this report include? List the shops you want by name.';
const priorSupplierReference=/^(?:(?:the )?(?:same|current(?:ly selected)?|selected|previous)|this|that) (?:supplier|vendor)(?: and (?:the )?(?:same )?date)?[.!?]?$/i;
const keepPriorSupplierDirective=new RegExp(`^(?:(?:only |use )?${currentLocationWords.source}[,.;]\\s*)?(?:keep|retain|use) (?:the )?same (?:supplier|vendor)(?: and (?:the )?(?:same )?(?:day|date(?:s| range)?|period))?[.!?]?$`,'i');
const keepReportPeriod=/(?:^|[,.;]\s*|\band\s+)(?:keep|retain|use) (?:the )?same (?:(?:supplier|vendor) and (?:the )?(?:same )?)?(?:day|date(?:s| range)?|period)[.!?]?$/i;

const reportFilterResets=[
  ['partId',/\b(?:all|any)\s+parts?\b|\bclear\s+(?:the\s+)?part\s+filter\b/i],
  ['vehicleId',/\b(?:all|any)\s+(?:trucks?|vehicles?)\b|\bclear\s+(?:the\s+)?vehicle\s+filter\b/i],
  ['supplierId',/\b(?:all|any)\s+suppliers?\b|\bclear\s+(?:the\s+)?supplier\s+filter\b/i],
  ['customerId',/\b(?:all|any)\s+customers?\b|\bclear\s+(?:the\s+)?customer\s+filter\b/i],
  ['partFamilyId',/\b(?:all|any)\s+(?:parts?|part families)\b|\bclear (?:the )?part family filter\b/i],
  ['assetType',/\b(?:all|any) (?:vehicle types?|asset types?|unit types?|vehicles|units)\b|\b(?:clear|remove|drop) (?:the )?(?:vehicle|asset|unit) type (?:filter|restriction)\b/i],
];

function reportRequestState(text,clarificationContext,choice) {
  if (choice?.pending?.reportRequest) return choice.pending.reportRequest;
  const question=text.slice(0,2000);
  const originalQuestion=clarificationContext?.originalQuestion || question;
  const instruction=clarificationContext ? `${originalQuestion} ${question}` : question;
  return {
    originalQuestion,
    expandLocations:/\b(?:all|every|each)\s+(?:shops?|yards?|locations?)\b/i.test(instruction),
    clearComparison:/\b(?:without (?:the )?(?:period |date )?comparison|(?:clear|remove|drop|stop|cancel) (?:the )?comparison|(?:only|just) (?:the )?(?:current|primary|main) (?:period|dates))\b/i.test(instruction),
    clearFilters:reportFilterResets.filter(([,pattern])=>pattern.test(instruction)).map(([key])=>key),
  };
}

function entityLabel(kind) {
  return kind==='partFamily' ? 'part family' : kind;
}

function missingEntityQuestion(kind) {
  return `No matching ${entityLabel(kind)} was found in the selected scope. Please specify it another way.`;
}

function locationMention(text) {
  return ` ${text.toLocaleLowerCase('en-US').replace(/[^\p{L}\p{N}]+/gu,' ').trim()} `;
}

function chooseReportEntities(resolutions,selections,scalarSelections) {
  const locationIds=new Set();
  const groups=new Map();
  for (const [index,item] of resolutions.entries()) {
    if (item.unsupported || !item.choices.length) return {missing:item.kind};
    const selectedId=selections[index];
    const selected=selectedId && item.choices.find(candidate=>candidate.id===selectedId);
    if (item.kind==='location') {
      if (!selected && (selectedId || item.overflow || item.choices.length!==1)) return {index,kind:item.kind,choices:item.choices};
      locationIds.add((selected || item.choices[0]).id);
      continue;
    }
    const filter=scalarFilters[item.kind];
    if (!filter) return {missing:item.kind};
    const group=groups.get(filter) || {index,kind:filter==='vehicleId'?'vehicle':item.kind,choices:new Map(),overflow:false};
    // Preserve the exact choice made by older runs that recorded scalar
    // selections at the search index. New scalar choices apply to the group.
    for (const candidate of selected ? [selected] : item.choices) group.choices.set(candidate.id,candidate);
    group.overflow ||= !selected && (Boolean(selectedId) || item.overflow);
    groups.set(filter,group);
  }
  const filters={};
  for (const [filter,group] of groups) {
    const selectedId=scalarSelections[filter];
    const selected=selectedId && group.choices.get(selectedId);
    if (!selected && (selectedId || group.overflow || group.choices.size!==1)) {
      return {index:group.index,kind:group.kind,choices:[...group.choices.values()].slice(0,10),scalarFilter:filter};
    }
    filters[filter]=(selected || group.choices.values().next().value).id;
  }
  return {locationIds,filters};
}

export async function authorizeConversation(row,context,{financial=false,plans=[],records=[],lookups=[],recordLookups=[],...dependencies}={}) {
  const scope={companyId:row.company_id || row.companyId,locationIds:row.location_ids || row.locationIds};
  const authorizePlans=async rawClient=>{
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
  };
  if (dependencies.authorizationClient) await authorizePlans(dependencies.authorizationClient);
  else await withReportReadTransaction(dependencies,authorizePlans);
  for (const record of records) await authorizeContextRecord(record,scope,context,dependencies);
  const distinctLookups=new Map(recordLookups.map(lookup=>[JSON.stringify(lookup),lookup]));
  for (const lookup of distinctLookups.values()) await authorizeAskRecordResult(lookup,scope,context,dependencies);
}
async function recordLocationRequest(text,scope,context,dependencies) {
  const all=/\b(?:all|every|each)\s+(?:shops?|yards?|locations?)\b/i;
  const instruction=text.replace(/"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’/g,value=>' '.repeat(value.length));
  if(!all.test(instruction) && !/\b(?:at|in)\s+/i.test(text)) return {scope,text};
  const locations=(await (dependencies.recordContext || listAskContext)(context,dependencies.pool)).locations.filter(item=>item.companyId===scope.companyId);
  let cleaned=text;
  let requested=[];
  if(all.test(instruction)) {
    requested=locations;
    const phrase=instruction.match(/\s+(?:(?:in|at|across|from)\s+)?(?:all|every|each)\s+(?:shops?|yards?|locations?)\b/i);
    cleaned=(text.slice(0,phrase.index)+text.slice(phrase.index+phrase[0].length)).replace(/^(show(?: me)?|list|find)\s+all\s+/i,'$1 ');
  } else {
    const normal=value=>value.trim().replace(/[.!?]+$/,'').toLocaleLowerCase('en-US');
    const match=text.match(/\s+(?:at|in)\s+(.+?)[.!?]?$/i);
    if(match) requested=locations.filter(item=>normal(item.name)===normal(match[1]));
    if(requested.length===1) cleaned=text.slice(0,match.index);
    else requested=[];
  }
  return requested.length ? {scope:{...scope,locationIds:requested.map(item=>item.id)},text:cleaned,requested:true} : {scope,text};
}
async function lookupRequestedRecords(query,request,context,dependencies,selection) {
  if (request.createdList) {
    const labels=await (dependencies.recordContext || listAskContext)(context,dependencies.pool);
    return createdOrders({period:query.filters.period,review:request.createdList==='review',requested:request.requested},request.scope,context,dependencies,labels);
  }
  const result=await lookupAskRecords(query,request.scope,context,dependencies,selection);
  if(request.requested) for(const access of recordAuthorization(result)) access.locationScope='requested';
  return result;
}
function savedRecordScope(access,scope) {
  return access?.createdList || access?.locationScope==='requested' ? {...scope,locationIds:access.locationIds} : scope;
}

function currencyClarification(plan,originalQuestion,text,exchanges=[]) {
  return {type:'clarification',text,sources:[],requiresFinancial:true,
    pending:{requiredField:'currency',accessPlan:plan},clarificationContext:{originalQuestion,
      exchanges:[...exchanges,{question:text,answer:null}].slice(-3)}};
}

export async function readSavedAskReport(plan,companyId,context,dependencies={}) {
  return withReportReadTransaction(dependencies,async rawClient=>{
    const client=budgetClient(rawClient,45000);
    const scope=await authorizeAskScope({companyId,locationIds:plan.locationIds},context,{client});
    return executeAskPlan(plan,scope,context,{client});
  });
}

// Specific questions bypass the browser's guided report choices. Keep these
// capability limits deterministic before a provider can infer an unsupported filter.
function reportGuidance(run, prior) {
  const text = unquotedText(run.text).trim().replace(/\s+/g, ' ');
  // "By day" specifies a grouping, not a range. Preserve an existing period
  // and let the planner resolve explicit dates with the conversation timezone.
  if (run.period || prior?.period || !/\bodoo\b/i.test(text)
      || !/\b(?:service orders?|listed parts?|parts? listed|service history report)\b/i.test(text)
      || /^(?:how (?:do|can|to)|where|why|help)\b/i.test(text)) return null;
  if (/\b(?:today|yesterday|[12]\d{3}|\d{1,2}\/\d{1,2}|[ymq]td|q[1-4]|all time|(?:month|quarter|year) to date|(?:last|this|past|prior|previous|current) (?:\d+ )?(?:day|week|month|quarter|year)s?)\b/i.test(text)
      || /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i.test(text)) return null;
  const subject = /\bparts?\b/i.test(text) ? 'parts listed on Odoo service orders' : 'Odoo service orders';
  const question = `What date range should I use for the ${subject}?`;
  return {type:'clarification', text:question, sources:[], clarificationContext:{
    originalQuestion:run.text.slice(0,2000), exchanges:[{question,answer:null}],
  }};
}

export async function executeAskQuestion(run,context,dependencies={}) {
  if(run.input_context?.pinnedExecution) {
    await authorizePinnedRun(run,context,dependencies);
    const plan=run.input_context.pinnedExecution.plan;
    const report=await readSavedAskReport(plan,run.companyId,context,dependencies);
    return report.type==='unavailable' ? report : {type:'report',text:report.title || 'Report ready.',sources:report.sources || [],plan,report};
  }
  const scope={companyId:run.companyId,locationIds:run.locationIds,timezone:run.timezone || 'UTC'};
  const latest=run.input_context?.latest || null;
  const currencyPlan=latest?.type==='clarification' && latest.pending?.requiredField==='currency' ? latest.pending.accessPlan : null;
  const prior=currencyPlan || run.input_context?.priorPlan || null;
  const reportFollowup=!run.choiceId && !dependencies.sharedReportLocations &&
    /^(?:(?:make|create|generate|build|show)(?: me)? (?:a|the) report(?: (?:on|for|from|of|about) (?:it|this|that|these results|this data))?|turn (?:it|this|that) into a report)[.!?]?$/i.test(run.text.trim());
  if (reportFollowup && latest?.type==='report' && latest.plan) {
    // This request changes only presentation. Reauthorize the exact latest
    // plan before refreshing, including all filters, locations and dates.
    const plan=latest.plan;
    await authorizeConversation(run,context,{...dependencies,financial:true,plans:[plan]});
    const report=await readSavedAskReport(plan,run.companyId,context,dependencies);
    return report.type==='unavailable' ? report : {type:'report',text:report.title || 'Report ready.',sources:report.sources || [],plan,report};
  }
  if (reportFollowup && latest?.type==='record_lookup') {
    for (const access of recordAuthorization(latest)) await authorizeAskRecordResult(access,scope,context,dependencies);
    const saved=latest.recordQuery;
    const query=parseRecordQuery(saved) || (saved?.kind==='customer' && parseRecordQuery({...saved,mode:'list',customer:null}));
    if (!query) return {type:'unavailable',text:'That record lookup is no longer available.',sources:[]};
    const retainedScope={...scope,locationIds:latest.recordAccess?.locationIds || scope.locationIds};
    return lookupRequestedRecords(query,{scope:retainedScope,createdList:latest.recordAccess?.createdList,requested:latest.recordAccess?.locationScope==='requested'},context,dependencies,latest.recordSelection);
  }
  const currencyAnswer=currencyPlan && !run.choiceId && /^(?:(?:use|in)\s+)?([a-z]{3})(?:\s+please)?[.!]?$/i.exec(run.text.trim());
  if(currencyAnswer) {
    await authorizeConversation(run,context,{...dependencies,financial:true,plans:[currencyPlan]});
    const currency=currencyAnswer[1].toUpperCase();
    if(!isSupportedFinancialCurrency(currency)) return currencyClarification(currencyPlan,latest.clarificationContext?.originalQuestion || run.text,'Choose a supported currency code, such as USD.',latest.clarificationContext?.exchanges || []);
    const plan={...currencyPlan,currency};
    return withReportReadTransaction(dependencies,async rawClient=>{
      const client=budgetClient(rawClient,45000);
      const reportScope=await authorizeAskScope({companyId:run.companyId,locationIds:plan.locationIds},context,{client});
      const report=await executeAskPlan(plan,reportScope,context,{client});
      return report.type==='unavailable' ? report : {type:'report',text:report.title || 'Report ready.',sources:report.sources || [],plan,report};
    });
  }
  const recordAction=parseRecordAction(run.choiceId);
  if (/^record-(?:choice|refresh):/i.test(run.choiceId || '') && !recordAction) {
    return {type:'unavailable',text:'That record action is no longer available. Please ask again.',sources:[]};
  }
  if (recordAction?.type==='record-refresh') {
    const source=await (dependencies.getRun || repo.getAskRun)(recordAction.id,run.ownerId,dependencies.pool);
    if (source?.conversation_id!==run.conversation_id || source.result?.type!=='record_lookup' || new Date(source.created_at)>new Date(run.created_at)) {
      return {type:'unavailable',text:'That record lookup is no longer available.',sources:[]};
    }
    for (const access of recordAuthorization(source.result)) await authorizeAskRecordResult(access,scope,context,dependencies);
    const saved=source.result.recordQuery;
    const query=parseRecordQuery(saved) || (saved?.kind==='customer' && parseRecordQuery({...saved,mode:'list',customer:null}));
    if (!query) return {type:'unavailable',text:'That record lookup is no longer available.',sources:[]};
    return lookupRequestedRecords(query,{scope:savedRecordScope(source.result.recordAccess,scope),createdList:source.result.recordAccess?.createdList,requested:source.result.recordAccess?.locationScope==='requested'},context,dependencies,source.result.recordSelection);
  }
  if (recordAction?.type==='record-choice') {
    const pending=latest?.recordPending;
    if (!pending || !latest.choices?.some(choice=>choice.id===run.choiceId)) {
      return {type:'unavailable',text:'That record choice is no longer available. Please ask again.',sources:[]};
    }
    await authorizeAskRecordResult(latest.recordAccess,scope,context,dependencies);
    return lookupRequestedRecords(pending.query,{scope:savedRecordScope(latest.recordAccess,scope),requested:latest.recordAccess?.locationScope==='requested'},context,dependencies,{stage:pending.stage,id:recordAction.id,customerId:pending.customerId,vehicleId:pending.vehicleId});
  }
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
  if (!run.choiceId && !dependencies.sharedReportLocations) {
    const calendar={timezone:scope.timezone,now:dependencies.now?.() || new Date()};
    if (latest?.recordAccess?.createdList || parseWorkorderRequest(run.text,[],calendar)) {
      const labels=await (dependencies.recordContext || listAskContext)(context,dependencies.pool);
      // Reports supplies a default shop. Resolve an explicit name against
      // active memberships, but keep unqualified requests on that default.
      const locations=labels.locations.filter(l=>l.companyId===scope.companyId);
      const followup=workorderFollowup(run.text,latest,locations,calendar);
      if (followup) await authorizeAskRecordResult(latest.recordAccess,scope,context,dependencies);
      const request=followup || parseWorkorderRequest(run.text,locations,{...calendar,selectedCount:scope.locationIds.length});
      if (request?.clarification) return {type:'clarification',text:request.clarification,sources:[]};
      if (request) {
        const locationIds=request.locationIds || scope.locationIds;
        const requested=locationIds.some(id=>!scope.locationIds.includes(id));
        return createdOrders({...request,requested},{...scope,locationIds},context,dependencies,labels);
      }
    }
    const guidance = reportGuidance(run, prior);
    if (guidance) return guidance;
  }
  const attention = run.choiceId ? latest?.pending?.interpretation?.attention : attentionRequest(run.text, latest, prior);
  if (attention?.response) return attention.response;
  const recordRequest=!attention && !dependencies.sharedReportLocations && /^(?:show(?: me)?|list|find|open|look up|search for)\b/i.test(run.text) ? await recordLocationRequest(run.text,scope,context,dependencies) : {scope,text:run.text};
  const calendar={timezone:scope.timezone,now:dependencies.now?.() || new Date()};
  // Permission questions ("Can I see ...?") still need semantic interpretation.
  const conversational=/^(?:can|may) i see\b/i.test(run.text) ? null : conversationalRecord(recordRequest.text,calendar);
  const directRecord=conversational || explicitRecordQuery(recordRequest.text,calendar);
  const pendingClarification=latest?.type==='clarification' && latest.clarificationContext && !run.choiceId;
  if (!attention && !run.choiceId && !dependencies.sharedReportLocations) {
    if (run.context?.kind==='workorder' && /^(?:open|show(?: me)?|find) (?:this|the current) work ?order[?.]?$/i.test(run.text.trim())) {
      const record={kind:'workorder',id:run.context.id};
      await authorizeContextRecord(record,scope,context,dependencies);
      return lookupAskRecords({kind:'workorder',query:'',mode:'single',customer:null},scope,context,dependencies,{stage:'record',id:record.id});
    }
    if (directRecord) {
      const current=latest?.recordSelection;
      const referentialHistory=directRecord.kind==='vehicle_history' && !directRecord.filters?.unit;
      const selectedUnit=referentialHistory && current && (
        (current.stage==='record' && latest.recordAccess?.kind==='vehicle') || current.stage==='vehicle'
      );
      if (selectedUnit) {
        for (const access of recordAuthorization(latest)) await authorizeAskRecordResult(access,scope,context,dependencies);
      }
      let vehicleId=selectedUnit ? current.id : null;
      if (referentialHistory && !vehicleId && run.context?.kind==='workorder') {
        const job=await authorizeContextRecord({kind:'workorder',id:run.context.id},scope,context,dependencies);
        vehicleId=job.assetId || job.asset?.id || null;
      }
      return lookupRequestedRecords(directRecord,recordRequest,context,dependencies,vehicleId?{stage:'vehicle',id:vehicleId}:null);
    }
    if (!pendingClarification && !hasReportQualifiers(run.text)) {
      const contextual=await answerWorkorderContext(run,context,dependencies);
      if (contextual) return contextual;
    }
    const help=await answerScopedAppHelp(run.text,scope,context,{},dependencies);
    if(help) return help;
    const pending=latest?.recordPending;
    if (pending?.query && !hasReportQualifiers(run.text) && run.text.trim().length<=120 && !/[?]/.test(run.text)
      && !/^(how|where|what|when|why|can|could|find|show|list)\b/i.test(run.text)) {
      if (latest.recordAccess) await authorizeAskRecordResult(latest.recordAccess,scope,context,dependencies);
      const value=run.text.trim();
      const query=pending.stage==='vehicle' ? {...pending.query,filters:{status:null,period:null,...pending.query.filters,unit:value}}
        : {...pending.query,[pending.stage==='customer' ? 'customer' : 'query']:value};
      return lookupAskRecords(query,scope,context,dependencies);
    }
  }
  if (run.choiceId && latest?.pending) requireCurrentChoiceAuthorization(latest);
  const choice=run.choiceId && latest?.type==='clarification' && latest.choices?.some(item=>item.id===run.choiceId) ? latest : null;
  if (run.choiceId && !choice) return {type:'clarification',text:'That choice is no longer available. Please ask again.',sources:[]};
  if(choice?.pending?.accessPlan) await authorizeConversation(run,context,{...dependencies,financial:true,plans:[choice.pending.accessPlan],lookups:choice.authorizationMetadata ? [choice.authorizationMetadata] : []});
  let clarificationContext;
  if (pendingClarification) {
    const saved=latest.clarificationContext;
    const exchanges=(Array.isArray(saved.exchanges) ? saved.exchanges : []).slice(-3).map(item=>({question:String(item.question || '').slice(0,240),answer:item.answer == null ? null : String(item.answer).slice(0,2000)}));
    if(exchanges.length && exchanges.at(-1).answer===null) exchanges.at(-1).answer=run.text.slice(0,2000);
    clarificationContext={originalQuestion:String(saved.originalQuestion || '').slice(0,2000),exchanges};
  }
  let previousRecord,previousSelection,previousRecordAccessError;
  if (latest?.recordAccess) {
    try {
      for (const access of recordAuthorization(latest)) await authorizeAskRecordResult(access,scope,context,dependencies);
      previousRecord=parseRecordQuery(latest.recordQuery || latest.recordPending?.query) || undefined;
      previousSelection=latest.recordSelection;
    } catch(error) {
      if (![403,404].includes(error?.statusCode)) throw error;
      previousRecordAccessError=error;
    }
  }
  if (!previousRecord && run.context?.kind==='workorder' && /\b(?:this|current) work ?order\b/i.test(run.text)) {
    const record={kind:'workorder',id:run.context.id};
    const job=await authorizeContextRecord(record,scope,context,dependencies);
    previousRecord=parseRecordQuery({kind:'workorder',query:job.serial || '',mode:'single',customer:null});
    previousSelection={stage:'record',id:record.id};
  }
  let authorizedPrior=prior;
  let priorAccessError;
  if (prior) {
    try { await authorizeConversation(run,context,{...dependencies,financial:true,plans:[prior]}); }
    catch(error) {
      if (![403,404].includes(error?.statusCode)) throw error;
      authorizedPrior=null;
      priorAccessError=error;
      if (choice) throw error;
    }
  }
  const interpretation=choice?.pending?.interpretation || await (dependencies.interpret || interpretAsk)({question:run.text,attention:attention?.options,previousPlan:authorizedPrior,previousRecord,
    failedQuestion:!latest && !prior ? run.input_context?.failedQuestion : undefined,
    period:authorizedPrior?.period || run.period,initialFilters:authorizedPrior?.filters || run.initial_filters,currency:authorizedPrior?.currency || run.currency,timezone:run.timezone || 'UTC',clarificationContext},dependencies);
  if (attention?.options && !interpretation.clarification) {
    if (interpretation.metrics?.length !== 1 || interpretation.metrics[0] !== attention.options.metric ||
        interpretation.entitySearch.some(item=>item.kind!=='location') || interpretation.comparisonPeriod ||
        interpretation.groupBy.length || interpretation.assetType || interpretation.currency || interpretation.order) {
      return {type:'unavailable',text:'This report shows the current snapshot for one shop. Try again without extra filters or grouping.',sources:[]};
    }
  } else if (!attention && interpretation.metrics?.some(metric=>['low_stock','overdue_invoices'].includes(metric))) {
    return {type:'unavailable',text:'Ask for low stock using saved minimums or overdue invoices using recorded terms.',sources:[]};
  }
  if (dependencies.sharedReportLocations && ['help','record','quantity_review','limit'].includes(interpretation.intent)) return {type:'unavailable',text:'Ask for a change to this report, such as grouping its results by week.',sources:[]};
  if (interpretation.intent==='help') return answerScopedAppHelp(run.text,scope,context,{classified:true,topic:interpretation.topic},dependencies);
  if (interpretation.intent==='limit') return explainLimit(interpretation.reason);
  let selectedScope=scope;
  const review=interpretation.intent==='quantity_review';
  const missingShop=()=>({type:'clarification',text:'Which shop should I use? Please repeat the request with one full shop name from the selected locations.',sources:[]});
  if (review || interpretation.intent==='record') {
    const {location}=interpretation;
    const instruction=unquotedText(run.text);
    let labels;
    if (review || location || /\b(?:at|in|out of|from|by|shop|yard|location)\b/i.test(instruction)) {
      labels=await (dependencies.recordContext || listAskContext)(context,dependencies.pool);
      const permitted=labels.locations.filter(l=>l.companyId===scope.companyId);
      const mentioned=shopMentions(instruction,permitted);
      const shop=location ? namedShop(instruction,location,permitted) : mentioned[0];
      if (unclearShop(instruction,shop,scope.locationIds.length) || location && !shop || mentioned.length>1 || mentioned.length===1 && shop?.id!==mentioned[0].id) return missingShop();
      // A model-proposed customer or part name alone cannot change the report shop.
      if (shop && !scope.locationIds.includes(shop.id) && !mentioned.length) return missingShop();
      if (shop) selectedScope={...scope,locationIds:[shop.id]};
      else if (/\b(?:yard|shop|location)\b/i.test(instruction) && !/\b(?:this|selected|current) (?:yard|shop|location)\b/i.test(instruction)) return missingShop();
    }
    if (review) {
      if (unsupportedReviewFilters(run.text)) return {type:'clarification',text:'I can review listed quantities for all jobs created at one shop during a date range. Should I do that, or just list jobs with your filters?',sources:[]};
      if (!interpretation.period) return {type:'clarification',text:'Which creation dates and shop should I use for the parts review?',sources:[]};
      labels ??= await (dependencies.recordContext || listAskContext)(context,dependencies.pool);
      return createdOrders({period:interpretation.period,review:true,requested:selectedScope.locationIds.some(id=>!scope.locationIds.includes(id))},selectedScope,context,dependencies,labels);
    }
  }
  if (interpretation.intent==='record') {
    const {intent,location,...record}=interpretation;
    if (selectedScope!==scope && ['supplier','customer','part'].includes(record.kind)) {
      return {type:'clarification',text:'That directory covers the company. Do you want a company-wide lookup or activity at that shop?',sources:[]};
    }
    const query=parseRecordQuery(record);
    if (!query) return {type:'unavailable',text:'That record type does not support the requested filter. Try its record name or number, a supported status, or a valid date range.',sources:[]};
    const customerRelated=['vehicle','invoice','estimate','payment','service_plan'].includes(query.kind);
    const customerPronoun=/\b(their|(?:this|that) customer|its)\b/i.test(run.text);
    if(previousRecordAccessError && customerRelated && !query.customer && customerPronoun && latest?.recordQuery?.kind==='customer') throw previousRecordAccessError;
    const directCustomer=customerRelated && previousRecord?.kind==='customer' && previousSelection?.stage==='record'
      && ((!query.customer && customerPronoun) || query.customer===previousRecord.query);
    const sameCustomer=customerRelated && query.customer && query.customer===previousRecord?.customer;
    const pronoun=/\b(it|(?:this|that) (?:customer|unit|record|work ?order|inspection|invoice|order|part)|its)\b/i.test(run.text);
    const sameUnit=previousRecord?.filters?.unit && query.filters?.unit===previousRecord.filters.unit;
    const relatedUnit=['vehicle_history','inspection','workorder','service_plan','fill'].includes(query.kind)
      && previousSelection && (sameUnit || (!query.filters?.unit && pronoun))
      && (previousSelection.stage==='vehicle' || (previousSelection.stage==='record' && previousRecord?.kind==='vehicle'));
    const retained=directCustomer ? {stage:'customer',id:previousSelection.id} : relatedUnit ? {stage:'vehicle',id:previousSelection.id}
      : previousSelection?.stage==='customer' && sameCustomer ? previousSelection
      : previousSelection?.stage==='record' && previousRecord?.kind===query.kind && !query.query && pronoun ? previousSelection : null;
    const resolvedQuery=directCustomer ? {...query,customer:previousRecord.query} : retained?.stage==='record' && !query.query ? {...query,query:previousRecord.query} : query;
    const request=selectedScope!==scope ? {scope:selectedScope,requested:true} : await recordLocationRequest(run.text,scope,context,dependencies);
    return lookupRequestedRecords(resolvedQuery,request,context,dependencies,retained);
  }
  if (priorAccessError) throw priorAccessError;
  const selections={...(choice?.pending?.selections || {})};
  const scalarSelections={...(choice?.pending?.scalarSelections || {})};
  if (choice) {
    const [index,id]=run.choiceId.split(':');
    const filter=choice.pending.scalarFilter;
    if (filter && Object.values(scalarFilters).includes(filter)) scalarSelections[filter]=id;
    else selections[index]=id;
  }
  if(interpretation.clarification) return {type:'clarification',text:interpretation.clarification,sources:[],clarificationContext:{originalQuestion:clarificationContext?.originalQuestion || run.text.slice(0,2000),exchanges:[...(clarificationContext?.exchanges || []),{question:interpretation.clarification,answer:null}].slice(-3)}};
  // A direct answer to the location clarification supersedes the failed lookup.
  const question=run.text.trim();
  const switchDirective=!choice && reportEntitySwitchDirective(question,authorizedPrior,ASK_CAPABILITIES);
  const useCurrentScope=pendingClarification && [missingEntityQuestion('location'),mixedLocationQuestion].includes(latest.text)
    && useCurrentLocationDirective.test(question);
  const period=!choice && authorizedPrior?.period && (switchDirective || keepReportPeriod.test(question)) ? authorizedPrior.period : interpretation.period;
  const reportRequest={...reportRequestState(run.text,clarificationContext,choice),...(switchDirective?{expandLocations:false}:{})};
  // Reports can start with a single shop. An explicit company archive
  // request uses the same authorized location list as “all yards”.
  const archive = !choice && !switchDirective && explicitArchiveScope(question);
  if (archive && interpretation.metrics.length===1 && interpretation.metrics[0]===archive.metric) {
    reportRequest.expandLocations=true;
  }
  // Only an unambiguous retention request overrides model supplier searches.
  // The supplier ID still comes exclusively from the reauthorized saved plan.
  const keepPriorSupplier=authorizedPrior?.filters?.supplierId && !reportRequest.clearFilters.includes('supplierId')
    && keepPriorSupplierDirective.test(question);
  let entitySearch=choice ? interpretation.entitySearch : interpretation.entitySearch.filter(search=>{
    const reference=search.text.trim();
    if (search.kind==='location') return !currentLocationReference.test(reference);
    if (search.kind!=='supplier' || !authorizedPrior?.filters?.supplierId) return true;
    if (keepPriorSupplier) return false;
    if (!priorSupplierReference.test(reference)) return true;
    // An explicit name still needs canonical resolution even when it resembles a reference.
    const name=reference.toLowerCase();
    const wording=question.toLowerCase();
    return wording.includes(`"${name}"`) || wording.includes(`“${name}”`) || wording.replace(/[.!?]$/,'').endsWith(`switch to ${name}`);
  });
  const namedLocations=entitySearch.filter(search=>search.kind==='location');
  let hasMixedScope=!choice && !switchDirective && currentLocationMention.test(question) && namedLocations.length>0;
  if (useCurrentScope) {
    const current=locationMention(question);
    const original=locationMention(reportRequest.originalQuestion);
    hasMixedScope=namedLocations.some(search=>{
      const name=locationMention(search.text.trim().replace(/^(?:this|that)\s+/i,''));
      return current.includes(name) || !original.includes(name);
    });
    entitySearch=entitySearch.filter(search=>search.kind!=='location');
  }
  if (hasMixedScope) return {type:'clarification',text:mixedLocationQuestion,sources:[],clarificationContext:{
    originalQuestion:reportRequest.originalQuestion,
    exchanges:[...(clarificationContext?.exchanges || []),{question:mixedLocationQuestion,answer:null}].slice(-3),
  }};
  return withReportReadTransaction(dependencies,async rawClient=>{
    const client=budgetClient(rawClient,45000);
    const narrowed=authorizedPrior?.locationIds;
    const currentLocations=(await listAskContext(context,dependencies.pool)).locations.filter(location=>location.companyId===run.companyId
      && (!dependencies.sharedReportLocations || dependencies.sharedReportLocations.includes(location.id)));
    const authorizedLocations=currentLocations.map(location=>location.id);
    let switchResolution;
    if (switchDirective) {
      let kind=switchDirective.kind;
      if (!kind) {
        const retained=Array.isArray(narrowed) && narrowed.length && narrowed.every(id=>authorizedLocations.includes(id)) ? narrowed : run.locationIds;
        const retainedScope=await authorizeAskScope({companyId:run.companyId,locationIds:retained},context,{client});
        [switchResolution]=await resolveAskEntities([{kind:'supplier',text:switchDirective.text}],retainedScope,{client,context});
        kind=implicitSwitchKind(switchDirective,switchResolution,currentLocations);
        if (!kind) {
          const prompt='Does that name refer to a supplier or a shop? Specify supplier or shop.';
          return {type:'clarification',text:prompt,sources:[],clarificationContext:{originalQuestion:reportRequest.originalQuestion,
            exchanges:[...(clarificationContext?.exchanges || []),{question:prompt,answer:null}].slice(-3)}};
        }
        if (kind==='location') switchResolution=null;
      }
      entitySearch=[{kind,text:switchDirective.text}];
    }
    const changingLocation=entitySearch.some(search=>search.kind==='location');
    // The choice has already reauthorized every shop used by the original
    // lookup. A later grant must not silently expand a pending lookup.
    const replayedLocations=choice?.authorizationMetadata?.lookupLocationIds;
    const locationIds=replayedLocations || ((reportRequest.expandLocations && !useCurrentScope) || changingLocation ? authorizedLocations
      : Array.isArray(narrowed) && narrowed.length && narrowed.every(id=>authorizedLocations.includes(id)) ? narrowed : run.locationIds);
    if (locationIds.length>100) throw Object.assign(new Error('Too many locations.'),{code:'ASK_RESULT_TOO_LARGE'});
    let scope=await authorizeAskScope({companyId:run.companyId,locationIds},context,{client});
    if (entitySearch.some(search=>search.kind==='truck' || search.kind==='vehicle')) {
      for (const location of scope.locations) await authorizeProductModule(context,{companyId:scope.companyId,locationId:location.id,moduleKey:'workorders'},'read',{listRules:params=>listProductModuleAccessRules(params,{query:client.query.bind(client)})});
    }
    const lookupLocationIds=[...scope.locationIds];
    const resolutions=switchResolution ? [switchResolution] : await resolveAskEntities(entitySearch,scope,{client,context});
    for (const [index,resolution] of resolutions.entries()) {
      if (resolution.kind!=='location' || resolution.choices.length) continue;
      const name=resolution.text.trim().replace(/^(?:this|that)\s+/i,'');
      if (name===resolution.text.trim() || !name) continue;
      [resolutions[index]]=await resolveAskEntities([{kind:'location',text:name}],scope,{client,context});
    }
    const filters=attention ? {} : {...(authorizedPrior?.filters || run.initial_filters || {})};
    const clearFilters=new Set(reportRequest.clearFilters);
    for (const key of clearFilters) delete filters[key];
    const comparisonPeriod=attention || reportRequest.clearComparison ? null : interpretation.comparisonPeriod || authorizedPrior?.comparisonPeriod;
    if (!clearFilters.has('assetType') && interpretation.assetType) filters.assetType=interpretation.assetType;

    const resolved=chooseReportEntities(resolutions,selections,scalarSelections);
    if (resolved.missing) {
      const question=missingEntityQuestion(resolved.missing);
      return {type:'clarification',text:question,sources:[],clarificationContext:{
        originalQuestion:reportRequest.originalQuestion,
        exchanges:[...(clarificationContext?.exchanges || []),{question,answer:null}].slice(-3),
      }};
    }
    if (resolved.choices) {
      const accessPlan={...(interpretation.metrics.length===1 ? {metric:interpretation.metrics[0]} : {metrics:interpretation.metrics}),
        groupBy:interpretation.groupBy,filters:{},period,timezone:run.timezone || 'UTC'};
      const label=entityLabel(resolved.kind);
      return {
        type:'clarification',text:resolved.scalarFilter ? `Choose one ${label} for this report.` : `Choose a ${label}.`,
        sources:[],requiresFinancial:true,authorizationMetadata:{
          lookupLocationIds,
          lookupModules:entitySearch.some(search=>['truck','vehicle','customer'].includes(search.kind)) ? ['workorders'] : [],
        },
        choices:resolved.choices.map(candidate=>({id:`${resolved.index}:${candidate.id}`,label:candidate.label})),
        pending:{interpretation:{...interpretation,entitySearch,period,...(attention?{attention:{options:attention.options}}:{})},selections,scalarSelections,scalarFilter:resolved.scalarFilter,accessPlan,reportRequest},
      };
    }
    if (resolved.locationIds.size) {
      scope={...scope,locationIds:[...resolved.locationIds],locations:scope.locations.filter(location=>resolved.locationIds.has(location.id))};
    }
    if (attention && scope.locationIds.length!==1) return attention.askShop?.() || {type:'unavailable',text:'Choose one shop for this report.',sources:[]};
    Object.assign(filters,resolved.filters);
    const plan={...(interpretation.metrics.length===1 ? {metric:interpretation.metrics[0]} : {metrics:interpretation.metrics}),groupBy:interpretation.groupBy,filters,locationIds:scope.locationIds,...(comparisonPeriod?{comparisonPeriod}:{}),...(interpretation.order ? {order:interpretation.order} : {}),period,timezone:run.timezone || 'UTC',...((interpretation.currency || authorizedPrior?.currency || run.currency) ? {currency:interpretation.currency || authorizedPrior?.currency || run.currency} : {})};
    if (attention) {
      Object.assign(plan,attention.options);
      delete plan.currency;
    }
    const report=await executeAskPlan(plan,scope,context,{client});
    if(report.requiredField==='currency') return currencyClarification(plan,reportRequest.originalQuestion,report.text,clarificationContext?.exchanges || []);
    if(report.type==='unavailable') return report;
    return {type:'report',text:report.title || 'Report ready.',sources:report.sources || [],plan,report};
  });
}
export function askWorkerDependencies(dependencies={}) {
  return {
    claim:()=>repo.claimAskRun(dependencies.pool),
    currentContext:id=>currentAskContext(id,dependencies.pool),
    authorize:async(run,context,result)=>{await authorizePinnedRun(run,context,dependencies); requireCurrentChoiceAuthorization(result); return authorizeConversation(run,context,{...dependencies,financial:result?.type==='report' || result?.requiresFinancial,plans:result?.type==='report' ? [result.plan] : result?.pending?.accessPlan ? [result.pending.accessPlan] : [],records:result?.accessRecord ? [result.accessRecord] : [],lookups:result?.authorizationMetadata ? [result.authorizationMetadata] : [],recordLookups:recordAuthorization(result)});},
    interpret:(run,context)=>executeAskQuestion(run,context,dependencies),
    finish:(id,token,result)=>repo.finishAskRun(id,token,result,dependencies.pool),
    fail:(id,token,error)=>repo.failAskRun(id,token,error,dependencies.pool),
    onError:dependencies.onError,
  };
}

export function recordAuthorization(result) {
  // Receipt plans already recheck financial access in every report shop.
  // Revalidate original invoices and the owners of attached bills as well.
  if (result?.type==='report' && result.report?.purchaseOrders?.length) {
    const {purchaseOrders,scope}=result.report;
    const locations=scope.locations.map(location=>location.id);
    const access={companyId:scope.companyId,locationIds:locations};
    const links=new Map(purchaseOrders.map(order=>[order.id,order.invoiceLinks || []]));
    const checks=purchaseInvoiceAccess(links,access);
    const billed=purchaseOrders.filter(order=>order.invoiceLinks?.some(link=>link.bill));
    for (let i=0;i<billed.length;i+=10) {
      checks.push({...access,kind:'purchase',ids:billed.slice(i,i+10).map(order=>order.id)});
    }
    return checks.map(check=>({...check,locationScope:'requested'}));
  }
  if (result?.type==='record_lookup') return [result.recordAccess,...(result.recordRelatedAccess || [])];
  return result?.recordPending && result.choices?.length ? [result.recordAccess] : [];
}
