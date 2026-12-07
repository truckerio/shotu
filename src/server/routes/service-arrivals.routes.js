import { z } from 'zod';
import { DATABASE_UUID_PATTERN } from '../db/company.js';
import { getServiceArrivalSettings, updateServiceArrivalSettings, getServiceArrivalAlerts, acknowledgeServiceArrival } from '../modules/service-arrivals/service-arrivals.service.js';
const uuid=z.string().regex(DATABASE_UUID_PATTERN);
const settings=z.object({companyId:uuid,locationId:uuid,enabled:z.boolean(),latitude:z.number().min(-90).max(90).nullable(),longitude:z.number().min(-180).max(180).nullable(),radiusMeters:z.number().int().min(30).max(2000),dwellSeconds:z.number().int().min(60).max(3600),freshnessSeconds:z.number().int().min(300).max(7200)}).strict();
export async function handleServiceArrivalsApi(req,res,url,helpers,deps={}) {
  const {requestContext,sendJson,readBody}=helpers;
  const match=/^\/api\/service-arrivals(?:\/(settings|alerts)(?:\/([^/]+)\/acknowledge)?)?$/.exec(url.pathname);
  if(!match) return false;
  try {
    if(match[1]==='settings' && req.method==='GET') { const input=z.object({companyId:uuid,locationId:uuid}).parse(Object.fromEntries(url.searchParams)); sendJson(res,200,{settings:await (deps.getSettings || getServiceArrivalSettings)(requestContext,input)}); }
    else if(match[1]==='settings' && req.method==='PUT') { const input=settings.parse(await readBody(req)); sendJson(res,200,{settings:await (deps.updateSettings || updateServiceArrivalSettings)(requestContext,input)}); }
    else if(match[1]==='alerts' && !match[2] && req.method==='GET') { const input=z.object({companyId:uuid}).parse(Object.fromEntries(url.searchParams)); sendJson(res,200,{alerts:await (deps.getAlerts || getServiceArrivalAlerts)(requestContext,input)}); }
    else if(match[1]==='alerts' && match[2] && req.method==='POST') { const input=z.object({companyId:uuid}).strict().parse(await readBody(req)); await (deps.acknowledge || acknowledgeServiceArrival)(requestContext,{...input,alertId:uuid.parse(match[2])}); sendJson(res,200,{ok:true}); }
    else return false;
  } catch(error) { if(!(error instanceof z.ZodError)) throw error; sendJson(res,400,{error:'Check arrival settings and try again.',code:'SERVICE_ARRIVAL_INVALID'}); }
  return true;
}
