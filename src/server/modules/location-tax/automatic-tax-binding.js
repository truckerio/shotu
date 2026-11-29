import { createHash,randomUUID } from 'node:crypto';
import { reviewedRepairRules } from '../customer-documents/automatic-repair-tax.js';
import { locationTaxAddressHash } from './opentaxrate-provider.js';

export function automaticBindingState(row, now = new Date()) {
  const evidence=row.automatic_evidence;
  if (row.tax_mode!=='automatic' || row.provider!=='opentaxrate') return {ready:false,reason:row.lookup_error || 'provider_not_configured'};
  if (!evidence || evidence.addressHash!==locationTaxAddressHash(row.address || '') || !row.tax_profile_version_id || row.tax_state!=='active') return {ready:false,reason:'address_needs_confirmation'};
  if (evidence.evidence?.effectiveDate !== now.toISOString().slice(0,10)) return {ready:false,reason:'rate_expired'};
  const rules=reviewedRepairRules(evidence.state);
  if (!rules || rules.policyVersion!==evidence.rules?.policyVersion) return {ready:false,reason:'tax_rules_need_review',rate:evidence.rate};
  return {ready:true,rate:evidence.rate,rules,state:evidence.state};
}
export async function provisionAutomaticTax(client,{companyId,locationId,actorId,result,currentVersionId,currentEvidence,locationName}) {
  if (!result || result.errorReason || result.provider!=='opentaxrate') return null;
  const rules=reviewedRepairRules(result.state);
  const evidence={...result,rules};
  const hash=createHash('sha256').update(JSON.stringify({addressHash:result.addressHash,components:result.components,state:result.state,date:result.evidence.effectiveDate,policy:rules?.policyVersion})).digest('hex');
  if (currentVersionId && rules?.policyVersion && currentEvidence?.addressHash===result.addressHash &&
      currentEvidence?.state===result.state && currentEvidence?.rules?.policyVersion===rules.policyVersion) {
    const active=(await client.query(`select v.id from inventory_tax_profile_versions v join inventory_tax_profiles p on p.company_id=v.company_id and p.id=v.profile_id
      where v.company_id=$1 and v.id=$2 and p.current_version_id=v.id and v.state='active'
        and v.currency='USD' and v.jurisdiction=$3 and v.components=$4::jsonb`,
      [companyId,currentVersionId,result.state,JSON.stringify(result.components)])).rows[0];
    if (active) return {versionId:currentVersionId,evidence:{...evidence,bindingHash:hash}};
  }
  const profile=(await client.query('insert into inventory_tax_profiles(company_id) values($1) returning id',[companyId])).rows[0];
  const version=(await client.query(`insert into inventory_tax_profile_versions(company_id,profile_id,version,name,currency,jurisdiction,components,state,reason,created_by,idempotency_key,request_hash)
    values($1,$2,1,$3,'USD',$4,$5::jsonb,'active','Verified location rate from OpenTaxRate',$6,$7,$8) returning id`,
    [companyId,profile.id,locationName ? `${String(locationName).trim().slice(0,116)} tax` : `Location tax ${locationId}`,result.state,JSON.stringify(result.components),actorId,`automatic-${randomUUID()}`,hash])).rows[0];
  await client.query('update inventory_tax_profiles set current_version_id=$3 where company_id=$1 and id=$2',[companyId,profile.id,version.id]);
  return {versionId:version.id,evidence:{...evidence,bindingHash:hash}};
}

export function withAutomaticTax(profile,row) {
  if (!profile || row?.tax_mode!=='automatic') return profile;
  const state=automaticBindingState(row);
  return {...profile, taxProfileVersionId:state.ready ? row.tax_profile_version_id : null,
    taxComponents:state.ready ? row.tax_components : [], taxCurrency:'USD',taxState:state.ready?'active':null,
    automaticTax:{state:state.ready?'ready':'needs_attention',reason:state.reason,locationId:row.id,setupVersion:row.version,
      defaultTransactionContext:row.default_transaction_context || 'review_required',
      jurisdiction:row.automatic_evidence?.state,policyVersion:state.rules?.policyVersion,repairRules:state.rules?.repairRules,evidence:row.automatic_evidence?.evidence}};
}
