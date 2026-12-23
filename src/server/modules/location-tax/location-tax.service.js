import { createHmac, timingSafeEqual, randomUUID, createHash } from "node:crypto";
import { resolveAuthConfig } from "../../auth/config.js";
import { locationTaxAddressHash, locationTaxAddressPostalCode } from "./opentaxrate-provider.js";
import { reviewedRepairRules } from "../customer-documents/automatic-repair-tax.js";
import { AuthError, authenticationRequired } from "../../auth/errors.js";
import { lookupLocationTax } from "./opentaxrate-provider.js";
import { automaticBindingState } from "./automatic-tax-binding.js";
import { localTestProviderEnabled } from "./local-test-tax-provider.js";
import { companyRoleScope, requireCompanyRole } from "../../auth/company-role.js";
import { requireCompanyAccess } from "../../auth/authorize.js";
import { resourceNotFound } from "../../auth/errors.js";
import { getLocationById } from "../../db/repositories/locations.repo.js";
import { getCustomerDocumentProfileForScope } from "../../db/repositories/customer-documents.repo.js";
import { billingForProfile } from "../business-setup/business-setup.service.js";
import * as repository from "../../db/repositories/location-tax.repo.js";

export async function locationTaxView(row, getProfile = getCustomerDocumentProfileForScope, dependencies = {}) {
  const profile = await getProfile({ companyId:row.company_id,locationId:row.id });
  const manual = billingForProfile(profile);
  const billing = true;
  const testReady = billing && row.provider === "local_fixture" && !!row.tax_profile_version_id && !!row.test_tax_rate && localTestProviderEnabled();
  const automatic = row.tax_mode === "automatic" ? automaticBindingState(row) : null;
  const autoReady=automatic?.ready && manual.ready;
  const ready = !automatic && manual.ready && (row.version == null || row.company_fallback_allowed || profile.locationId === row.id || !!row.tax_profile_version_id);
  const explicitManual = row.tax_mode === 'manual' && !!row.tax_profile_version_id;
  const manualReason = explicitManual ? (
    row.address_changed_at || (row.binding_address !== undefined && (row.binding_address || '') !== (row.address || ''))
      ? 'address_needs_confirmation' : row.tax_state !== 'active' ? 'tax_profile_unavailable' : 'commercial_profile_required'
  ) : null;
  const taxSetup = { status: !billing ? "not_required" : ready || testReady || autoReady ? "ready" : "needs_attention",
    reason: !billing || ready || testReady || autoReady ? null : manualReason || (!row.address?.trim() ? "address_required" : automatic?.ready && !manual.ready ? "commercial_profile_required" : automatic?.reason || row.lookup_error || "provider_not_configured"),
    mode: !billing ? null : row.tax_mode || (testReady ? "automatic" : "manual"), testMode:!ready && !!testReady,
    provider:row.provider || null,
    taxProfileVersionId:!ready && (testReady || autoReady) ? row.tax_profile_version_id : null,
    taxRate:!ready && testReady ? row.test_tax_rate : automatic?.rate ?? null, version:row.version || 0,
    customerBilling:billing, profileVersionId:ready ? manual.profileVersionId : null,
    defaultTransactionContext:row.default_transaction_context || "review_required",
    updatedAt:row.updated_at || null };
  const selected = row.tax_profile_version_id && (getProfile===getCustomerDocumentProfileForScope || dependencies.getSavedRow) ?
    await (dependencies.getSavedRow || repository.getLocationTaxProfileRows)(row.company_id,row.id) : null;
  const fallback = !selected && getProfile===getCustomerDocumentProfileForScope ?
    await (dependencies.getPublishedSummary || repository.getPublishedTaxSummary)(row.company_id,row.id) :
    !selected && profile?.taxProfileVersionId && /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(profile.taxProfileVersionId) && (row.version == null || row.company_fallback_allowed)
      ? (await (dependencies.getSavedProfiles || repository.getSavedTaxProfiles)(row.company_id,{profileVersionId:profile.taxProfileVersionId,includeHistory:true}))[0] : null;
  const source=selected || fallback;
  const saved=source?.profile_version_id || selected?.tax_profile_version_id ? {
    profileVersionId:source.profile_version_id || selected.tax_profile_version_id,name:source.name,currency:source.currency,
    jurisdiction:source.jurisdiction,components:source.components,scope:selected?'location':fallback?.scope || (profile?.locationId ? 'location':'company_default'),
    mode:selected?.tax_mode || 'manual',version:source.version || row.version || 0,updatedAt:selected?.updated_at || source.created_at || null,
    validity:taxSetup.status==='ready'?'ready':'needs_review',reason:taxSetup.status==='ready'?null:taxSetup.reason,
  } : null;
  const history=dependencies.getHistory ? await dependencies.getHistory(row.company_id,row.id) :
    row.version && getProfile===getCustomerDocumentProfileForScope ? await repository.getLocationTaxHistory(row.company_id,row.id) : [];
  return { id:row.id,companyId:row.company_id,companyName:row.company_name,name:row.name,type:row.type,
    address:row.address || "",customerBilling:billing,taxSetup,saved,
    currency:profile?.defaultCurrency || source?.currency || 'USD',history:history.filter(entry=>entry.profile_version_id && entry.profile_version_id!==saved?.profileVersionId).map(entry=>({profileVersionId:entry.profile_version_id,name:entry.name,
      currency:entry.currency,jurisdiction:entry.jurisdiction,components:entry.components,updatedAt:entry.created_at,event:entry.setup?.event || null})) };
}
export async function listLocationTaxes(context, companyId, dependencies = {}) {
  let ids = companyRoleScope(context,["admin"]).companyIds;
  if (companyId) { requireCompanyAccess(context,companyId); requireCompanyRole(context,companyId,["admin"]); ids=[companyId]; }
  if (!ids.length) throw resourceNotFound("Company");
  const rows = await (dependencies.listRows || repository.listLocationTaxRows)(ids);
  return Promise.all(rows.map(row => locationTaxView(row, dependencies.getProfile, dependencies)));
}
export async function saveLocationTax(context, locationId, input, dependencies = {}) {
  const ids = companyRoleScope(context,["admin"]).companyIds;
  if (!ids.length) throw resourceNotFound("Company");
  const location = await (dependencies.getLocation || getLocationById)(locationId,ids);
  if (!location || !ids.includes(location.company_id)) throw resourceNotFound("Location");
  requireCompanyRole(context,location.company_id,["admin"]);
  const currentRows=await (dependencies.listRows || repository.listLocationTaxRows)([location.company_id]);
  const current=currentRows.find(item=>item.id===locationId);
  const mode=input.mode || current?.tax_mode || "manual";
  const result=mode === "automatic"
    ? await (dependencies.lookup || lookupLocationTax)(input.address ?? location.address) : null;
  await (dependencies.save || repository.saveLocationTaxSetup)(locationId,location.company_id,input,context.actor.id,{mode,providerResult:result});
  const rows = await (dependencies.listRows || repository.listLocationTaxRows)([location.company_id]);
  const row = rows.find(item => item.id === locationId);
  if (!row) throw resourceNotFound("Location");
  return locationTaxView(row,dependencies.getProfile);
}

function secret() {return resolveAuthConfig().secret;}
function fingerprint(profile) {return createHash('sha256').update(JSON.stringify({id:profile?.id || null,currency:profile?.defaultCurrency || 'USD',policy:profile?.lineTaxPolicy || null})).digest('hex');}
function sign(payload) {const body=Buffer.from(JSON.stringify(payload)).toString('base64url');return `${body}.${createHmac('sha256',secret()).update(body).digest('base64url')}`;}
function verify(capability) {
  const [body,mac,...rest]=String(capability || '').split('.');
  if (!body || !mac || rest.length || body.length>20000) throw new AuthError(400,'LOCATION_TAX_PREVIEW_INVALID','Preview this tax setup again.');
  const expected=createHmac('sha256',secret()).update(body).digest();
  let received;try {received=Buffer.from(mac,'base64url');}catch {received=null;}
  if (!received || received.length!==expected.length || !timingSafeEqual(received,expected)) throw new AuthError(400,'LOCATION_TAX_PREVIEW_INVALID','Preview this tax setup again.');
  let value;try {value=JSON.parse(Buffer.from(body,'base64url').toString('utf8'));}catch {throw new AuthError(400,'LOCATION_TAX_PREVIEW_INVALID','Preview this tax setup again.');}
  if (value.purpose!=='location-tax-setup' || !Number.isFinite(value.expiresAt) || value.expiresAt-Date.now()>600000) throw new AuthError(409,'LOCATION_TAX_PREVIEW_EXPIRED','Preview this tax setup again.');
  return {...value,expired:Date.now()>value.expiresAt || value.date!==new Date().toISOString().slice(0,10)};
}
export async function authorizeLocationTax(context,locationId,dependencies={}) {
  if (!context?.actor) throw authenticationRequired();
  const ids=companyRoleScope(context,['admin']).companyIds;
  if (!ids.length) throw resourceNotFound('Company');
  const location=await (dependencies.getLocation || getLocationById)(locationId,ids);
  if (!location || !ids.includes(location.company_id)) throw resourceNotFound('Location');
  requireCompanyRole(context,location.company_id,['admin']);
  return location;
}
function shape(row,scope='location') {return {profileVersionId:row.profile_version_id || row.id,name:row.name,currency:row.currency,
  jurisdiction:row.jurisdiction,components:row.components,scope,mode:'manual',validity:'ready',version:row.version || 0,updatedAt:row.created_at};}
export async function listLocationTaxProfiles(context,locationId,dependencies={}) {
  const location=await authorizeLocationTax(context,locationId,dependencies);
  const profile=await (dependencies.getProfile || getCustomerDocumentProfileForScope)({companyId:location.company_id,locationId});
  const currency=profile?.defaultCurrency || 'USD';
  const rows=await (dependencies.getSavedProfiles || repository.getSavedTaxProfiles)(location.company_id,{currency});
  return rows.map(row=>shape(row));
}
export async function previewLocationTax(context,locationId,input,dependencies={}) {
  const location=await authorizeLocationTax(context,locationId,dependencies);
  const rows=await (dependencies.listRows || repository.listLocationTaxRows)([location.company_id]);
  const current=rows.find(row=>row.id===locationId);
  if ((current?.version || 0)!==input.expectedVersion) throw new AuthError(409,'LOCATION_TAX_VERSION_CONFLICT','Tax setup changed. Refresh and try again.');
  const profile=await (dependencies.getProfile || getCustomerDocumentProfileForScope)({companyId:location.company_id,locationId});
  const currency=profile?.defaultCurrency || 'USD';
  const address=input.address===undefined ? location.address || '' : input.address;
  let candidate,result,rulesVersion=null,repairRules;
  if (input.kind==='existing') {
    candidate=(await (dependencies.getSavedProfiles || repository.getSavedTaxProfiles)(location.company_id,{currency,profileVersionId:input.profileVersionId}))[0];
    if (!candidate) throw new AuthError(409,'LOCATION_TAX_PROFILE_UNAVAILABLE','Choose a current tax profile.');
  } else {
    // ZIP starts the flow; only a complete matching location address can be
    // submitted to the existing address-confirmed provider. Never substitute
    // the saved address for an invalid or mismatched user-entered ZIP.
    if (input.postalCode !== undefined && (!/^\d{5}$/.test(input.postalCode)
      || locationTaxAddressPostalCode(address) !== input.postalCode)) {
      throw new AuthError(409,'LOCATION_TAX_ADDRESS_REQUIRED','Enter the full location address for this ZIP code to find tax settings.');
    }
    result=await (dependencies.lookup || lookupLocationTax)(address);
    const rules=result?.provider==='opentaxrate' && reviewedRepairRules(result.state);
    if (result?.errorReason || !rules || result.addressHash!==locationTaxAddressHash(address) || result.evidence?.effectiveDate!==new Date().toISOString().slice(0,10) || currency!=='USD')
      throw new AuthError(409,result?.errorReason || 'LOCATION_TAX_RULES_CHANGED','Automatic tax is not ready for this address.');
    rulesVersion=rules.policyVersion;
    repairRules=rules.repairRules;
    candidate={profile_version_id:null,name:`${String(location.name).trim().slice(0,116)} tax`,currency:'USD',jurisdiction:result.state,components:result.components,version:1,created_at:new Date().toISOString()};
  }
  const expiresAt=Date.now()+600000;
  const defaultTransactionContext=input.defaultTransactionContext || current?.default_transaction_context || 'review_required';
  const payload={purpose:'location-tax-setup',actorId:context.actor.id,companyId:location.company_id,locationId,expectedVersion:input.expectedVersion,
    currentAddressHash:locationTaxAddressHash(location.address || ''),address,kind:input.kind,profileVersionId:candidate.profile_version_id || null,
    currency,commercialFingerprint:fingerprint(profile),commercialVersionId:profile?.id || null,date:new Date().toISOString().slice(0,10),rulesVersion,result,
    defaultTransactionContext,expiresAt,nonce:randomUUID()};
  return {capability:sign(payload),kind:input.kind,...(repairRules ? {repairRules} : {}),profile:{...shape(candidate),mode:input.kind==='existing'?'manual':'automatic'},address,defaultTransactionContext,expiresAt:new Date(expiresAt).toISOString()};
}
export async function applyLocationTax(context,locationId,input,dependencies={}) {
  const location=await authorizeLocationTax(context,locationId,dependencies);
  const proposal=verify(input.capability);
  if (proposal.actorId!==context.actor.id || proposal.companyId!==location.company_id || proposal.locationId!==locationId || proposal.expectedVersion!==input.expectedVersion)
    throw new AuthError(404,'RESOURCE_NOT_FOUND','Tax preview not found.');
  await (dependencies.apply || repository.applyLocationTaxProposal)(location.company_id,locationId,context.actor.id,proposal,input);
  const rows=await (dependencies.listRows || repository.listLocationTaxRows)([location.company_id]);
  const row=rows.find(item=>item.id===locationId);
  return locationTaxView(row,dependencies.getProfile,dependencies);
}
