import { resolveEffectiveWorkorderModuleAccess } from '../../../../shared/workorder-modules.js';
import { getNormalizedLocationModulePolicies, getNormalizedModulePolicy } from '../../db/repositories/module-access-rules.repo.js';
import { effectiveCompanyContext, effectiveCompanyRole } from '../../auth/company-role.js';
import { PERMISSION } from '../../auth/permissions.js';
import { requireWorkorderAccess } from '../../auth/resource-access.js';
import { permissionDenied, resourceNotFound } from '../../auth/errors.js';
import { authorizeProductModule } from '../access/product-module-access.service.js';
import { authorizeWorkorderModule } from './workorder-module-access.service.js';
import { appendWorkorderRepairCost, readWorkorderRepairCosts } from '../../db/repositories/workorder-repair-costs.repo.js';

const SOURCE_MODULES = ['parts','diagnosisRepair'];

export async function authorizeAskRepairCostAccess(scope, context, {client}) {
  const role = effectiveCompanyRole(context,scope.companyId);
  if (!['office','admin'].includes(role) || context.sessionMode!=='standard') throw permissionDenied();
  const query = client.query.bind(client);
  const [companyPolicy, locationPolicies] = await Promise.all([
    getNormalizedModulePolicy({companyId:scope.companyId},{query}),
    getNormalizedLocationModulePolicies(scope.locationIds,{query}),
  ]);
  const allowed = scope.locationIds.every(locationId=>SOURCE_MODULES.every(moduleKey=>resolveEffectiveWorkorderModuleAccess({
    role,surface:'detail',moduleKey,companyPolicy,locationPolicy:locationPolicies.get(locationId),userId:context.actor.id,
  }).access!=='hidden'));
  if (!allowed) throw permissionDenied();
}

async function authorizeRepairCosts(context, workorderId, action, dependencies) {
  if (!context?.actor || context.sessionMode !== 'standard') throw permissionDenied();
  const workorder = await (dependencies.requireAccess || requireWorkorderAccess)(context,workorderId,{requireLocationMembership:true});
  const scopedContext = effectiveCompanyContext(context,workorder.companyId);
  if (!scopedContext?.permissions.has(PERMISSION.INVENTORY_COST_READ)) throw permissionDenied();
  if (!workorder.locationId) throw resourceNotFound('Workorder');
  const authorizeModule = dependencies.authorizeModule || authorizeWorkorderModule;
  const resourceAccess = {requireLocationMembership:true};
  for (const moduleKey of SOURCE_MODULES) {
    await authorizeModule(scopedContext,workorderId,{moduleKey,capability:'read',resourceAccess},
      {requireAccess:async () => workorder});
  }
  const authorizeProduct = dependencies.authorizeProduct || authorizeProductModule;
  const productScope = {companyId:workorder.companyId,locationId:workorder.locationId,moduleKey:'workorders'};
  await authorizeProduct(scopedContext,productScope,action);
  let writable = true;
  if (action === 'read') {
    try { await authorizeProduct(scopedContext,productScope,'write'); }
    catch (error) { if (error.statusCode !== 403) throw error; writable = false; }
  }
  return {companyId:workorder.companyId,locationId:workorder.locationId,workorderId,actorId:context.actor.id,writable};
}

export async function getWorkorderRepairCosts(context, workorderId, dependencies = {}) {
  const scope = await authorizeRepairCosts(context,workorderId,'read',dependencies);
  const view = await (dependencies.read || readWorkorderRepairCosts)(scope,dependencies);
  return {...view,writable:scope.writable&&view.writable};
}

export async function postWorkorderRepairCost(context, workorderId, input, dependencies = {}) {
  const scope = await authorizeRepairCosts(context,workorderId,'write',dependencies);
  return (dependencies.append || appendWorkorderRepairCost)(scope,input,dependencies);
}
