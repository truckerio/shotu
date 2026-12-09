import { z } from 'zod';
import { invalidRequest } from '../auth/errors.js';
import { currencyMinorDigits, isSupportedFinancialCurrency } from '../modules/customer-documents/financial-money.js';
import { getWorkorderRepairCosts, postWorkorderRepairCost } from '../modules/workorders/workorder-repair-costs.service.js';

const reference = z.string().trim().min(2).max(240);
const base = { requestId:z.uuid(), version:z.number().int().min(0).max(2147483646), evidenceReference:reference };
const money = { amount:z.string().regex(/^\d{1,14}(?:\.\d{1,4})?$/), currency:z.string().refine(isSupportedFinancialCurrency) };
export const workorderRepairCostSchema = z.discriminatedUnion('kind',[
  z.strictObject({...base,...money,kind:z.literal('labor'),laborRevisionId:z.uuid()}),
  z.strictObject({...base,...money,kind:z.literal('vendor_bill'),vendorName:reference,billReference:reference,
    billLine:z.string().trim().min(1).max(80),onlyOutsourcedServices:z.literal(true)}),
  z.strictObject({...base,...money,kind:z.literal('vendor_correction'),correctsId:z.uuid()}),
  z.strictObject({...base,kind:z.literal('vendor_reversal'),reversesId:z.uuid()}),
  z.strictObject({...base,kind:z.literal('review'),expectedSourceFingerprint:z.string().regex(/^[0-9a-f]{64}$/),coverage:z.strictObject({
    parts:z.boolean(), labor:z.boolean(), vendor:z.boolean(),
  })}),
]).superRefine((input,ctx) => {
  if (input.currency && isSupportedFinancialCurrency(input.currency) && (input.amount.split('.')[1]?.length || 0)>currencyMinorDigits(input.currency)) {
    ctx.addIssue({code:'custom',path:['amount'],message:'Use the currency’s minor-unit precision.'});
  }
});

export async function handleWorkorderRepairCostsApi(req,res,url,helpers,dependencies = {}) {
  const match = /^\/api\/workorders\/([^/]+)\/repair-costs$/.exec(url.pathname);
  if (!match || !['GET','POST'].includes(req.method)) return false;
  const workorderId = match[1];
  if (!z.uuid().safeParse(workorderId).success) throw invalidRequest('Choose a valid workorder.');
  const {requestContext,readBody,sendJson} = helpers;
  if (req.method==='GET') {
    sendJson(res,200,await (dependencies.get || getWorkorderRepairCosts)(requestContext,workorderId));
    return true;
  }
  const input = workorderRepairCostSchema.safeParse(await readBody(req));
  if (!input.success) throw invalidRequest(input.error.issues[0]?.message || 'Invalid repair cost evidence.');
  sendJson(res,200,await (dependencies.post || postWorkorderRepairCost)(requestContext,workorderId,input.data));
  return true;
}
