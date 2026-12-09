import { protectedWorkorderDetail } from '../workorders/workorder-module-runtime.service.js';
import { AuthError } from '../../auth/errors.js';
export async function authorizeContextRecord(record,scope,context,dependencies={}) {
 if(record?.kind!=='workorder') throw new AuthError(404,'ASK_NOT_FOUND','Record not found.');
 const detail=await (dependencies.readWorkorder || protectedWorkorderDetail)(context,record.id);
 const workorder=detail?.workorder;
 if(!workorder || workorder.id!==record.id || workorder.companyId!==scope.companyId || !scope.locationIds.includes(workorder.locationId)) throw new AuthError(404,'ASK_NOT_FOUND','Record not found.');
 return workorder;
}
export async function answerWorkorderContext(run,context,dependencies={}) {
 const text=String(run.text || '').trim().replace(/[?.!]+$/,'').replace(/\s+/g,' ');
 const refersToCurrent=/^(?:(?:what(?:'s| is)|show(?: me)?|tell me) )?(?:the )?(?:status|state) (?:of|for) (?:this|(?:the )?current) (?:work\s*order|job)$/i.test(text)
   || /^(?:(?:what(?:'s| is)|show(?: me)?|tell me) )?(?:(?:this|(?:the )?current) (?:work\s*order|job)(?:['’]s)?) (?:status|state)$/i.test(text);
 if(run.context?.kind!=='workorder' || !refersToCurrent) return null;
 const record={kind:'workorder',id:run.context.id};
 const workorder=await authorizeContextRecord(record,{companyId:run.companyId,locationIds:run.locationIds},context,dependencies);
 return {type:'answer',text:`Workorder ${workorder.serial || ''} status: ${workorder.status}.`,sources:[{label:'Workorder',href:`/?workorder=${encodeURIComponent(workorder.id)}`}],accessRecord:record};
}
