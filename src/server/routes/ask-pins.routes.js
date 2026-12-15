import {z,ZodError} from 'zod';
import {AuthError} from '../auth/errors.js';
import {InventoryError} from '../modules/inventory/inventory.errors.js';
import * as repo from '../db/repositories/ask-pins.repo.js';
import {getAskRun} from '../db/repositories/ask.repo.js';
import {authorizePin,pinMetadata,resolvePinnedDates,validatePinPolicy} from '../modules/ask/ask-pins.service.js';
const uuid=z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
const period=z.object({from:z.string(),to:z.string()}).strict();
const policy=z.discriminatedUnion('kind',[z.object({kind:z.literal('fixed'),period}).strict(),z.object({kind:z.literal('rolling'),preset:z.enum(['this_week','last_week','this_month','last_month','last_30_days'])}).strict()]);
const name=z.string().trim().min(1).max(100);
const create=z.object({runId:uuid,name,datePolicy:policy}).strict();
const edit=z.object({name:name.optional(),datePolicy:policy.optional()}).strict().refine(v=>Object.keys(v).length>0);
export async function handleAskPinsApi(req,res,url,helpers,dependencies={}) {
 const base=url.pathname==='/api/ask/pins';const match=url.pathname.match(/^\/api\/ask\/pins\/([0-9a-f-]+)(?:\/(runs))?$/i);
 if(!(base && ['GET','POST'].includes(req.method)) && !(match && ((match[2] && req.method==='POST') || (!match[2] && ['PATCH','DELETE'].includes(req.method))))) return false;
 res.setHeader('cache-control','private, no-store');
 try {
  const context=helpers.requestContext;const owner=context?.actor?.id;
  if(!owner) throw new AuthError(401,'AUTHENTICATION_REQUIRED','Authentication required.');
  const pool=dependencies.pool;let output,status=200;
  if(base && req.method==='GET') {
   const companyId=uuid.parse(url.searchParams.get('companyId'));const visible=[];
   for(const pin of await repo.listPins(owner,companyId,pool)) {try {await authorizePin(pin,context,dependencies);visible.push(pinMetadata(pin));} catch(error) {if(![403,404].includes(error.statusCode)) throw error;}}
   output={pins:visible};
  } else if(base) {
   const input=create.parse(await helpers.readBody(req));const source=await getAskRun(input.runId,owner,pool);
   if(!source) throw new AuthError(404,'ASK_NOT_FOUND','Report not found.');
   if(source.status!=='complete' || source.result?.type!=='report' || !source.result.plan || !source.result.report) throw new AuthError(409,'ASK_PIN_REPORT_REQUIRED','Choose a completed report to pin.');
   const pin={company_id:source.company_id,plan:source.result.plan};
   await authorizePin(pin,context,dependencies);validatePinPolicy(input.datePolicy,pin.plan);
   output={pin:pinMetadata(await repo.createPin(owner,source,input.name,input.datePolicy,pool))};status=201;
  } else {
   const id=uuid.parse(match[1]);const pin=await repo.getPin(id,owner,pool);
   if(!pin) throw new AuthError(404,'ASK_NOT_FOUND','Report not found.');
   await authorizePin(pin,context,dependencies);
   if(match[2]) {
    const input=z.object({clientMessageId:uuid}).strict().parse(await helpers.readBody(req));
    const plan={...pin.plan,period:resolvePinnedDates(pin.date_policy,pin.plan.timezone,dependencies.now?.() || new Date())};
    await authorizePin(pin,context,dependencies,plan);
    const row=await repo.enqueuePin(pin,owner,input.clientMessageId,{pinId:pin.id,plan,resolvedAt:new Date().toISOString()},pool);
    if(!row) throw new AuthError(409,'ASK_PIN_CHANGED','This pinned report changed. Open it again.');
    output={run:{id:row.id,conversationId:row.conversation_id,status:row.status},resolvedPeriod:row.input_context.pinnedExecution.plan.period,timezone:plan.timezone};status=202;
   } else if(req.method==='PATCH') {
    const input=edit.parse(await helpers.readBody(req));if(input.datePolicy) validatePinPolicy(input.datePolicy,pin.plan);
    const updated=await repo.updatePin(id,owner,input,pool);if(!updated) throw new AuthError(404,'ASK_NOT_FOUND','Report not found.');output={pin:pinMetadata(updated)};
   } else {await repo.deletePin(id,owner,pool);output={deleted:true};}
  }
  helpers.sendJson(res,status,output);return true;
 } catch(error) {
  if(error instanceof ZodError) {helpers.sendJson(res,400,{code:'ASK_REQUEST_INVALID',error:'Check the request and try again.'});return true;}
  if(error instanceof AuthError || error instanceof InventoryError) {helpers.sendJson(res,error.statusCode,{code:error.code,error:error.message});return true;}
  throw error;
 }
}
