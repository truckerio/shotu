import { z, ZodError } from "zod";
import { listLocationTaxes, authorizeLocationTax, listLocationTaxProfiles, previewLocationTax, applyLocationTax } from "../modules/location-tax/location-tax.service.js";
const uuid = z.string().uuid();
const preview = z.object({kind:z.enum(['automatic','existing']),address:z.string().trim().max(500).optional(),postalCode:z.string().regex(/^\d{5}$/).optional(),profileVersionId:uuid.optional(),expectedVersion:z.number().int().nonnegative(),defaultTransactionContext:z.enum(['ordinary_retail_repair','review_required']).optional()}).strict().superRefine((value,ctx)=>{if (value.kind==='existing' && !value.profileVersionId) ctx.addIssue({code:'custom',message:'Profile required'}); if(value.kind==='existing' && value.postalCode!==undefined) ctx.addIssue({code:'custom',message:'ZIP is only used for automatic lookup'}); if(value.kind==='automatic' && value.profileVersionId) ctx.addIssue({code:'custom',message:'Unexpected profile'});});
const apply = z.object({capability:z.string().min(32).max(30000),expectedVersion:z.number().int().nonnegative(),idempotencyKey:z.string().trim().min(8).max(200)}).strict();
export async function handleLocationTaxApi(req,res,url,helpers,dependencies={}) {
  const match = /^\/api\/admin\/location-taxes\/([^/]+)\/(setup|profiles)(?:\/(preview|apply))?$/.exec(url.pathname);
  if (!(req.method === 'GET' && url.pathname === '/api/admin/location-taxes') && !match) return false;
  if (match && !((req.method==='GET' && match[2]==='profiles' && !match[3]) ||
    (req.method==='POST' && match[2]==='setup' && (!match[3] || match[3]==='preview' || match[3]==='apply')))) return false;
  try {
    if (req.method === "GET" && url.pathname === "/api/admin/location-taxes") {
      const companyId = url.searchParams.has("companyId") ? uuid.parse(url.searchParams.get("companyId")) : undefined;
      helpers.sendJson(res,200,{ locations:await (dependencies.listLocationTaxes || listLocationTaxes)(helpers.requestContext,companyId) });
    } else {
      const id=uuid.parse(decodeURIComponent(match[1]));
      if (match[2]==='profiles') helpers.sendJson(res,200,{profiles:await (dependencies.listLocationTaxProfiles || listLocationTaxProfiles)(helpers.requestContext,id)});
      else if (match[3]==='preview') helpers.sendJson(res,200,{proposal:await (dependencies.previewLocationTax || previewLocationTax)(helpers.requestContext,id,preview.parse(await helpers.readBody(req)))});
      else if (match[3]==='apply') helpers.sendJson(res,200,{location:await (dependencies.applyLocationTax || applyLocationTax)(helpers.requestContext,id,apply.parse(await helpers.readBody(req)))});
      else {
        await (dependencies.authorizeLocationTax || authorizeLocationTax)(helpers.requestContext,id,dependencies);
        helpers.sendJson(res,409,{error:'Preview and review a tax setup before applying it.',code:'LOCATION_TAX_PREVIEW_REQUIRED'});
      }
    }
    return true;
  } catch(error) {
    if (!(error instanceof ZodError) && !(error instanceof URIError)) throw error;
    helpers.sendJson(res,400,{ error:"Invalid location tax setup request.",code:"validation_error" }); return true;
  }
}
