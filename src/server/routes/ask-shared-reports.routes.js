import { z, ZodError } from 'zod';
import { AuthError } from '../auth/errors.js';
import { InventoryError } from '../modules/inventory/inventory.errors.js';
import { askReportFile } from '../modules/ask/ask-export.js';
import { reportExportFormats, reportExportMime } from '../print/report-workbook.js';
import { sharedReports } from '../modules/ask/ask-shared-reports.service.js';

const root='/api/ask/shared-reports';
const uuid=z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
const version=z.number().int().positive();
const create=z.object({runId:uuid}).strict();
const grant=z.object({email:z.string().trim().email().max(320),role:z.enum(['view','edit']),notify:z.boolean().default(false)}).strict();
const preview=z.object({question:z.string().trim().min(1).max(2000),version}).strict();
const apply=z.object({previewId:uuid,version}).strict();
const restore=z.object({revision:version,version}).strict();

export async function handleAskSharedReportsApi(req,res,url,helpers,dependencies={}) {
  const path=url.pathname;
  if (path!==root && !path.startsWith(root+'/')) return false;
  res.setHeader('cache-control','private, no-store');
  try {
    const context=helpers.requestContext;
    if (!context?.actor?.id) throw new AuthError(401,'AUTHENTICATION_REQUIRED','Authentication required.');
    if (context.sessionMode!=='standard') throw new AuthError(403,'SHARED_REPORT_FORBIDDEN','A staff session is required.');
    const service=sharedReports(context,dependencies);
    const [rawId,action,rawUser,...rest]=path.slice(root.length+1).split('/');
    const method=req.method;
    const body=async schema=>schema.parse(await helpers.readBody(req));
    const json=(payload,status=200)=>helpers.sendJson(res,status,payload);
    if (path===root && method==='GET') json({reports:await service.list(uuid.parse(url.searchParams.get('companyId')))});
    else if (path===root && method==='POST') json({shared:await service.create((await body(create)).runId)},201);
    else if (rawId && !rest.length) {
      const id=uuid.parse(rawId);
      if (!action && rawUser===undefined && method==='GET') json(await service.view(id));
      else if (action==='access' && rawUser===undefined && method==='GET') json({members:await service.members(id)});
      else if (action==='access' && rawUser===undefined && method==='POST') json({delivery:await service.grant(id,await body(grant))});
      else if (action==='access' && rawUser && method==='DELETE') { await service.revoke(id,uuid.parse(rawUser)); json({revoked:true}); }
      else if (action==='preview' && rawUser===undefined && method==='POST') json(await service.preview(id,await body(preview)));
      else if (action==='apply' && rawUser===undefined && method==='POST') json(await service.apply(id,await body(apply)));
      else if (action==='history' && rawUser===undefined && method==='GET') json({versions:await service.history(id)});
      else if (action==='restore' && rawUser===undefined && method==='POST') json(await service.restore(id,await body(restore)));
      else if (action==='export' && rawUser===undefined && method==='GET') {
        const format=z.enum(reportExportFormats).parse(url.searchParams.get('format'));
        const currentVersion=z.coerce.number().int().positive().parse(url.searchParams.get('version'));
        const {report}=await service.view(id,currentVersion);
        const bytes=await askReportFile(report,format,dependencies,currentVersion);
        await service.recheck(id,currentVersion);
        res.writeHead(200,{'content-type':reportExportMime[format],
          'content-disposition':`attachment; filename="shared-report.${format}"`,'content-length':bytes.length,'x-content-type-options':'nosniff','cache-control':'private, no-store'});
        res.end(bytes);
      } else json({error:'This report action is unavailable.'},404);
    } else json({error:'This report action is unavailable.'},404);
  } catch (error) {
    if (error instanceof ZodError) helpers.sendJson(res,400,{code:'ASK_REQUEST_INVALID',error:'Check the request and try again.'});
    else if (error instanceof AuthError || error instanceof InventoryError) helpers.sendJson(res,error.statusCode,{code:error.code,error:error.message});
    else if (error.code?.startsWith('ASK_PROVIDER_')) helpers.sendJson(res,503,{code:'SHARED_REPORT_ASK_UNAVAILABLE',error:'Ask could not prepare this change. Try again.'});
    else throw error;
  }
  return true;
}
