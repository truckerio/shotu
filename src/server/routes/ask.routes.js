import { handleAskSharedReportsApi } from './ask-shared-reports.routes.js';
import { handleAskPinsApi } from './ask-pins.routes.js';
import { authorizePinnedRun } from '../modules/ask/ask-pins.service.js';
import { z, ZodError } from 'zod';
import { AuthError } from '../auth/errors.js';
import { InventoryError } from '../modules/inventory/inventory.errors.js';
import { requireCurrentChoiceAuthorization } from '../modules/ask/ask-choice-access.js';
import { askReportFile } from '../modules/ask/ask-export.js';
import { reportExportFormats, reportExportMime } from '../print/report-workbook.js';
import { listAskContext } from '../modules/ask/ask-access.js';
import { authorizeConversation, recordAuthorization } from '../modules/ask/ask-service.js';
import * as repo from '../db/repositories/ask.repo.js';

const uuid=z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
const create=z.object({companyId:uuid,locationIds:z.array(uuid).min(1).max(100),context:z.object({kind:z.string().max(40),id:uuid}).strict().optional(),timezone:z.string().max(100).optional(),period:z.object({from:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),to:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)}).strict().optional(),currency:z.string().regex(/^[A-Z]{3}$/).optional(),initialFilters:z.object({partId:uuid.optional(),supplierId:uuid.optional()}).strict().optional()}).strict();
const pin=z.object({pinned:z.boolean()}).strict();
const message=z.object({text:z.string().trim().min(1).max(4000),clientMessageId:uuid,choiceId:z.string().max(100).optional()}).strict();
const cv=r=>({id:r.id,title:r.title,companyId:r.company_id,locationIds:r.location_ids,context:r.context,timezone:r.timezone,period:r.period,currency:r.currency,initialFilters:r.initial_filters || {},createdAt:r.created_at,updatedAt:r.updated_at,pinnedAt:r.pinned_at ?? null});
const run=r=>({id:r.id,conversationId:r.conversation_id,status:r.status,progress:r.progress,result:r.result,error:r.error,createdAt:r.created_at,completedAt:r.completed_at});
const msg=r=>({id:r.id,role:r.role,text:r.body,runId:r.run_id,createdAt:r.created_at,result:r.result});
export async function handleAskApi(req,res,url,helpers,dependencies={}) {
 if(await handleAskSharedReportsApi(req,res,url,helpers,dependencies)) return true;
 if(await handleAskPinsApi(req,res,url,helpers,dependencies)) return true;
 const path=url.pathname; const contextPath=path==='/api/ask/context' && req.method==='GET'; const base=path==='/api/ask/conversations';
 const cm=path.match(/^\/api\/ask\/conversations\/([0-9a-f-]+)(?:\/(messages|pin))?$/i);
 const rm=path.match(/^\/api\/ask\/runs\/([0-9a-f-]+)(?:\/(pause|resume|cancel|retry|export))?$/i);
 if(!contextPath && !(base && ['GET','POST'].includes(req.method)) && !(cm && ((req.method==='GET'&&!cm[2])||(req.method==='POST'&&cm[2]))) && !(rm && ((req.method==='GET'&&(!rm[2]||rm[2]==='export'))||(req.method==='POST'&&['pause','resume','cancel','retry'].includes(rm[2]))))) return false;
 res.setHeader('cache-control','private, no-store');
 try {
  const context=helpers.requestContext; if(!context?.actor?.id) throw new AuthError(401,'AUTHENTICATION_REQUIRED','Authentication required.');
  const pool=dependencies.pool; const auth=(row,financial=false,plans=[],records=[],lookups=[],recordLookups=[])=>authorizeConversation(row,context,{...dependencies,financial,plans,records,lookups,recordLookups});
  if(contextPath) { helpers.sendJson(res,200,await listAskContext(context,pool));
  } else if(base && req.method==='POST') {
   const input=create.parse(await helpers.readBody(req)); await auth(input);
   const row=await (dependencies.createConversation || repo.createAskConversation)(context.actor.id,input,pool);
   helpers.sendJson(res,201,{conversation:cv(row)});
  } else if(base) {
   const companyId=uuid.parse(url.searchParams.get('companyId'));
   const rows=await repo.listAskConversations(context.actor.id,companyId,pool); const visible=[];
   for(const row of rows) { try { await auth(row); visible.push(cv(row)); } catch(error) { if(![403,404].includes(error.statusCode)) throw error; } }
   helpers.sendJson(res,200,{ownerId:context.actor.id,conversations:visible});
  } else if(cm) {
   const id=uuid.parse(cm[1]); const row=await repo.getAskConversation(id,context.actor.id,pool);
   if(!row || row.kind==='pinned_report') throw new AuthError(404,'ASK_NOT_FOUND','Conversation not found.'); await auth(row);
   if(cm[2]?.toLowerCase()==='pin') {
    const {pinned}=pin.parse(await helpers.readBody(req));
    const updated=await repo.setAskConversationPin(id,context.actor.id,row.company_id,pinned,pool);
    if(!updated) throw new AuthError(404,'ASK_NOT_FOUND','Conversation not found.');
    helpers.sendJson(res,200,{conversation:cv(updated)});
   } else if(cm[2]) { const input=message.parse(await helpers.readBody(req)); const result=await repo.enqueueAskMessage(id,context.actor.id,input.text,input.clientMessageId,input.choiceId,pool); helpers.sendJson(res,202,{run:{id:result.id,status:result.status,conversationId:result.conversation_id},conversationId:id}); }
   else {
    // Read status first so a terminal run always has its published reply.
    const runs=await repo.getAskRuns(id,pool);
    const messages=await repo.getAskMessages(id,pool);
    const published=new Set(messages.filter(message=>message.role==='assistant').map(message=>message.run_id));
    for(const [index,item] of runs.entries()) {
     if(['queued','working','paused'].includes(item.status) && published.has(item.id)) {
      runs[index]=await repo.getAskRun(item.id,context.actor.id,pool) || item;
     }
    }
    const visibleResults=[...runs,...messages].map(r=>r.result).filter(Boolean); visibleResults.forEach(requireCurrentChoiceAuthorization); const protectedResults=visibleResults.filter(result=>result?.type==='report' || result?.requiresFinancial); const plans=protectedResults.map(result=>result.plan || result.pending?.accessPlan).filter(Boolean); const records=visibleResults.map(result=>result.accessRecord).filter(Boolean); const lookups=visibleResults.map(result=>result.authorizationMetadata).filter(Boolean); const recordLookups=visibleResults.flatMap(recordAuthorization); if(protectedResults.length || records.length || lookups.length || recordLookups.length) await auth(row,Boolean(protectedResults.length),plans,records,lookups,recordLookups); helpers.sendJson(res,200,{conversation:cv(row),messages:messages.map(msg),runs:runs.map(run)}); }
  } else {
   const id=uuid.parse(rm[1]); const row=await repo.getAskRun(id,context.actor.id,pool);
   if(!row) throw new AuthError(404,'ASK_NOT_FOUND','Run not found.'); await authorizePinnedRun(row,context,dependencies);
   const authorizeResult=async result=>{
    requireCurrentChoiceAuthorization(result);
    await auth(row,result?.type==='report' || result?.requiresFinancial,
      result?.type==='report' ? [result.plan] : result?.pending?.accessPlan ? [result.pending.accessPlan] : [],
      result?.accessRecord ? [result.accessRecord] : [],result?.authorizationMetadata ? [result.authorizationMetadata] : [],recordAuthorization(result));
   };
   await authorizeResult(row.result);
   if(rm[2]==='export') {
    const format=z.enum(reportExportFormats).parse(url.searchParams.get('format'));
    if(!['report','record_lookup'].includes(row.result?.type) || !row.result.report) throw new AuthError(409,'ASK_RUN_STATE','This report is not ready for export.');
    const bytes=await askReportFile(row.result.report,format,dependencies);
    res.writeHead(200,{'content-type':reportExportMime[format],'content-disposition':`attachment; filename="ask-report.${format}"`,'content-length':bytes.length,'cache-control':'private, no-store','x-content-type-options':'nosniff'}); res.end(bytes); return true;
   }
   if(req.method==='POST') {
    const action={pause:repo.pauseAskRun,resume:repo.resumeAskRun,cancel:repo.cancelAskRun,retry:repo.retryAskRun}[rm[2]];
    const updated=await action(id,context.actor.id,pool,authorizeResult);
    if(!updated) throw new AuthError(409,'ASK_RUN_STATE','This run cannot be changed now.');
    helpers.sendJson(res,200,{run:run(updated)});
   }
   else helpers.sendJson(res,200,{run:run(row)});
  }
  return true;
 } catch(error) {
  if(error instanceof ZodError) {helpers.sendJson(res,400,{code:'ASK_REQUEST_INVALID',error:'Check the request and try again.'}); return true;}
  if(error instanceof AuthError || error instanceof InventoryError) {helpers.sendJson(res,error.statusCode,{code:error.code,error:error.message}); return true;}
  throw error;
 }
}
