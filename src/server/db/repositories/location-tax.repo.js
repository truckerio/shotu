import { locationTaxAddressHash } from "../../modules/location-tax/opentaxrate-provider.js";
import { provisionLocalTestTax } from "../../modules/location-tax/local-test-tax-provider.js";
import { provisionAutomaticTax } from "../../modules/location-tax/automatic-tax-binding.js";
import { createHash } from "node:crypto";
import { getPool, query } from "../pool.js";
import { AuthError } from "../../auth/errors.js";

export async function listLocationTaxRows(companyIds) {
  return (await query(`select l.id,l.company_id,l.name,l.type,l.address,c.name as company_name,
    s.customer_billing,s.company_fallback_allowed,s.version,s.updated_at,s.tax_profile_version_id,s.provider,s.tax_mode,s.automatic_evidence,s.lookup_error,s.binding_address,s.address_changed_at,s.default_transaction_context,case when p.current_version_id=v.id then v.state end as tax_state,v.components as tax_components,case when p.current_version_id=v.id and v.state='active' then v.components->0->>'rate' end as test_tax_rate from locations l join companies c on c.id=l.company_id
    left join location_tax_setups s on s.location_id=l.id
    left join inventory_tax_profile_versions v on v.company_id=s.company_id and v.id=s.tax_profile_version_id
    left join inventory_tax_profiles p on p.company_id=v.company_id and p.id=v.profile_id
    where l.active and l.company_id=any($1::uuid[]) order by c.name,l.name`, [companyIds])).rows;
}
export async function saveLocationTaxSetup(locationId, companyId, input, actorId, dependencies = {}) {
  const client = await (dependencies.pool || getPool()).connect();
  const hash = createHash("sha256").update(JSON.stringify({ locationId, companyId, expectedVersion:input.expectedVersion,
    customerBilling:input.customerBilling, mode:input.mode ?? null, address:input.address ?? null })).digest("hex");
  try {
    await client.query("begin");
    const location = (await client.query("select * from locations where id=$1 and company_id=$2 and active for update", [locationId, companyId])).rows[0];
    if (!location) throw new AuthError(404,"RESOURCE_NOT_FOUND","Location not found.");
    const prior = (await client.query("select request_hash,result from location_tax_setup_requests where location_id=$1 and actor_id=$2 and idempotency_key=$3", [locationId,actorId,input.idempotencyKey])).rows[0];
    if (prior) {
      if (prior.request_hash !== hash) throw new AuthError(409,"IDEMPOTENCY_KEY_CONFLICT","This request key was already used for different data.");
      await client.query("commit"); return prior.result;
    }
    const current = (await client.query("select * from location_tax_setups where location_id=$1 for update", [locationId])).rows[0];
    if ((current?.version || 0) !== input.expectedVersion) throw new AuthError(409,"LOCATION_TAX_VERSION_CONFLICT","Tax setup has changed. Refresh and try again.");
    if (input.address !== undefined) await client.query("update locations set address=nullif($2,''),updated_at=now() where id=$1", [locationId,input.address]);
    const currentAddress = input.address === undefined ? location.address : input.address || null;
    const sameAddress = currentAddress === location.address;
    if (dependencies.providerResult?.provider === "opentaxrate" && dependencies.providerResult.addressHash !== locationTaxAddressHash(currentAddress || "")) {
      throw new AuthError(409,"LOCATION_TAX_VERSION_CONFLICT","The address changed. Refresh and try again.");
    }
    const testVersionId = await provisionLocalTestTax(client, { companyId,locationId,address:currentAddress,
      customerBilling:true,actorId,currentVersionId:sameAddress && current?.provider === "local_fixture" ? current.tax_profile_version_id : null });
    const mode=dependencies.mode || input.mode || current?.tax_mode || (testVersionId ? "automatic" : "manual");
    const automatic = mode === "automatic" ? await provisionAutomaticTax(client,{companyId,locationId,actorId,result:dependencies.providerResult,
      locationName:location.name,currentVersionId:sameAddress ? current?.tax_profile_version_id : null,currentEvidence:sameAddress ? current?.automatic_evidence : null}) : null;
    const versionId=automatic?.versionId || testVersionId;
    const provider=automatic ? "opentaxrate" : testVersionId ? "local_fixture" : null;
    const saved = (await client.query(`insert into location_tax_setups(location_id,company_id,customer_billing,version,company_fallback_allowed,tax_profile_version_id,provider,tax_mode,automatic_evidence,lookup_error,default_transaction_context)
      values($1,$2,$3,1,$6,$4,$5,$7,$8::jsonb,$9,$10) on conflict(location_id) do update set customer_billing=excluded.customer_billing,
      company_fallback_allowed=excluded.company_fallback_allowed,tax_profile_version_id=excluded.tax_profile_version_id,provider=excluded.provider,
      tax_mode=excluded.tax_mode,automatic_evidence=excluded.automatic_evidence,lookup_error=excluded.lookup_error,
      default_transaction_context=location_tax_setups.default_transaction_context,
      version=location_tax_setups.version+1,updated_at=now() returning *`,
      [locationId,companyId,true,versionId,provider,current?.company_fallback_allowed ?? (mode === "manual"),mode,automatic ? JSON.stringify(automatic.evidence) : null,
        mode === "automatic" && !versionId ? dependencies.providerResult?.errorReason || "provider_not_configured" : null,
        current?.default_transaction_context || "review_required"])).rows[0];
    const result = { version:saved.version, customerBilling:saved.customer_billing, updatedAt:saved.updated_at, taxProfileVersionId:saved.tax_profile_version_id || null, provider:saved.provider || null, automaticEvidence:saved.automatic_evidence || null, errorReason:saved.lookup_error || null, defaultTransactionContext:saved.default_transaction_context || "review_required" };
    await client.query("insert into location_tax_setup_audit(location_id,actor_id,setup) values($1,$2,$3::jsonb)", [locationId,actorId,JSON.stringify({ ...result,address:input.address ?? location.address })]);
    await client.query("insert into location_tax_setup_requests(location_id,actor_id,idempotency_key,request_hash,result) values($1,$2,$3,$4,$5::jsonb)", [locationId,actorId,input.idempotencyKey,hash,JSON.stringify(result)]);
    await client.query("commit"); return result;
  } catch(error) { await client.query("rollback").catch(()=>{}); throw error; }
  finally { client.release(); }
}

// Called only after customer-document company/location authorization. Refreshing
// the same saved address does not grant staff permission to configure tax settings.
export async function refreshAutomaticLocationTax({companyId,locationId,actorId}, dependencies={}) {
  const rows=await (dependencies.listRows || listLocationTaxRows)([companyId]);
  const row=rows.find(item=>item.id===locationId);
  if (!row || row.tax_mode!=="automatic") return;
  const { automaticBindingState }=await import("../../modules/location-tax/automatic-tax-binding.js");
  const state=automaticBindingState(row);
  const { reviewedRepairRules }=await import("../../modules/customer-documents/automatic-repair-tax.js");
  const rules=reviewedRepairRules(row.automatic_evidence?.state);
  if (state.reason!=="rate_expired" || !rules || rules.policyVersion!==row.automatic_evidence?.rules?.policyVersion) return;
  if (row.lookup_error && Date.now()-new Date(row.updated_at).getTime() < 15*60*1000) return;
  const { lookupLocationTax }=await import("../../modules/location-tax/opentaxrate-provider.js");
  const providerResult=await (dependencies.lookup || lookupLocationTax)(row.address);
  if (!providerResult || providerResult.errorReason || providerResult.provider!=="opentaxrate" ||
      providerResult.addressHash!==locationTaxAddressHash(row.address || "") ||
      providerResult.state!==row.automatic_evidence.state ||
      providerResult.evidence?.effectiveDate!==new Date().toISOString().slice(0,10)) return;
  try {
    await (dependencies.save || saveLocationTaxSetup)(locationId,companyId,{expectedVersion:row.version,
      customerBilling:true,mode:"automatic",idempotencyKey:`rate-refresh:${row.version}:${new Date().toISOString().slice(0,10)}`},actorId,
      {mode:"automatic",providerResult});
  } catch(error) {
    if (error.code!=="LOCATION_TAX_VERSION_CONFLICT") throw error;
    // Another verified refresh/address change won the CAS. The canonical read
    // immediately following this call decides whether its current binding is usable.
  }
}

export async function getSavedTaxProfiles(companyId, {currency, profileVersionId, includeHistory=false} = {}) {
  const result=await query(`select v.id as profile_version_id,v.name,v.currency,v.jurisdiction,v.components,v.state,v.version,v.created_at,
    p.current_version_id=v.id as current, v.reason,
    exists(select 1 from location_tax_setups s where s.company_id=v.company_id and s.tax_profile_version_id=v.id and s.provider is not null) as generated
    from inventory_tax_profile_versions v join inventory_tax_profiles p on p.company_id=v.company_id and p.id=v.profile_id
    where v.company_id=$1 and ($2::text is null or v.currency=$2) and ($3::uuid is null or v.id=$3)
    order by v.created_at desc limit 100`,[companyId,currency || null,profileVersionId || null]);
  return result.rows.filter(row=>includeHistory || (row.current && row.state==='active' && !row.generated &&
    row.reason!=='Verified location rate from OpenTaxRate' && row.reason!=='Local test fixture only'));
}

export async function getLocationTaxProfileRows(companyId, locationId) {
  return (await query(`select s.*,l.address, v.name,v.currency,v.jurisdiction,v.components,v.state as tax_state,v.created_at as profile_created_at,
    p.current_version_id=v.id as tax_current
    from location_tax_setups s join locations l on l.company_id=s.company_id and l.id=s.location_id
    left join inventory_tax_profile_versions v on v.company_id=s.company_id and v.id=s.tax_profile_version_id
    left join inventory_tax_profiles p on p.company_id=v.company_id and p.id=v.profile_id
    where s.company_id=$1 and s.location_id=$2`,[companyId,locationId])).rows[0] || null;
}

export async function getLocationTaxHistory(companyId, locationId) {
  return (await query(`select a.id,a.created_at,a.setup,v.id as profile_version_id,v.name,v.currency,v.jurisdiction,v.components
    from location_tax_setup_audit a join location_tax_setups s on s.location_id=a.location_id and s.company_id=$1
    left join inventory_tax_profile_versions v on v.company_id=s.company_id and v.id=coalesce(nullif(a.setup->>'previousTaxProfileVersionId','')::uuid,nullif(a.setup->>'taxProfileVersionId','')::uuid,nullif(a.setup->>'tax_profile_version_id','')::uuid)
    where a.location_id=$2 order by a.id desc limit 12`,[companyId,locationId])).rows;
}

export async function applyLocationTaxProposal(companyId,locationId,actorId,proposal,input,dependencies={}) {
  const client=await (dependencies.pool || getPool()).connect();
  const requestHash=createHash('sha256').update(JSON.stringify({capability:input.capability,expectedVersion:input.expectedVersion})).digest('hex');
  try {
    await client.query('begin');
    const location=(await client.query('select * from locations where company_id=$1 and id=$2 and active for update',[companyId,locationId])).rows[0];
    if (!location) throw new AuthError(404,'RESOURCE_NOT_FOUND','Location not found.');
    const prior=(await client.query('select request_hash,result from location_tax_setup_requests where location_id=$1 and actor_id=$2 and idempotency_key=$3',[locationId,actorId,input.idempotencyKey])).rows[0];
    if (prior) {
      if (prior.request_hash!==requestHash) throw new AuthError(409,'IDEMPOTENCY_KEY_CONFLICT','This request key was already used for different data.');
      await client.query('commit'); return prior.result;
    }
    if (proposal.expired) throw new AuthError(409,'LOCATION_TAX_PREVIEW_EXPIRED','Preview this tax setup again.');
    await client.query('select pg_advisory_xact_lock(hashtext($1))',[`customer-document-profile:${companyId}:company`]);
    await client.query('select pg_advisory_xact_lock(hashtext($1))',[`customer-document-profile:${companyId}:${locationId}`]);
    const {getCustomerDocumentProfileForScope}=await import('./customer-documents.repo.js');
    const commercial=await getCustomerDocumentProfileForScope({companyId,locationId},{query:client.query.bind(client)});
    const commercialFingerprint=createHash('sha256').update(JSON.stringify({id:commercial?.id || null,currency:commercial?.defaultCurrency || 'USD',policy:commercial?.lineTaxPolicy || null})).digest('hex');
    if (commercialFingerprint!==proposal.commercialFingerprint) throw new AuthError(409,'LOCATION_TAX_POLICY_CHANGED','Commercial settings changed. Preview again.');
    const current=(await client.query('select * from location_tax_setups where company_id=$1 and location_id=$2 for update',[companyId,locationId])).rows[0];
    if ((current?.version || 0)!==input.expectedVersion || input.expectedVersion!==proposal.expectedVersion ||
        locationTaxAddressHash(location.address || '')!==proposal.currentAddressHash) throw new AuthError(409,'LOCATION_TAX_VERSION_CONFLICT','Tax setup changed. Refresh and try again.');
    const defaultTransactionContext=proposal.defaultTransactionContext || current?.default_transaction_context || 'review_required';
    const priorCommercial=proposal.commercialVersionId ? (await client.query('select tax_profile_version_id from customer_document_profile_versions where company_id=$1 and id=$2',[companyId,proposal.commercialVersionId])).rows[0] : null;
    const priorTaxId=current?.tax_profile_version_id || priorCommercial?.tax_profile_version_id || null;
    let versionId;
    if (proposal.kind==='existing') {
      const selected=(await client.query(`select v.id from inventory_tax_profile_versions v join inventory_tax_profiles p on p.company_id=v.company_id and p.id=v.profile_id
        where v.company_id=$1 and v.id=$2 and v.currency=$3 and v.state='active' and p.current_version_id=v.id
          and v.reason not in ('Verified location rate from OpenTaxRate','Local test fixture only')`,[companyId,proposal.profileVersionId,proposal.currency])).rows[0];
      if (!selected) throw new AuthError(409,'LOCATION_TAX_PROFILE_UNAVAILABLE','The selected tax profile changed.');
      versionId=selected.id;
    } else {
      if (proposal.result?.provider!=='opentaxrate' || proposal.result.addressHash!==locationTaxAddressHash(proposal.address) ||
          proposal.result.evidence?.effectiveDate!==new Date().toISOString().slice(0,10)) throw new AuthError(409,'LOCATION_TAX_PREVIEW_EXPIRED','Preview the rate again.');
      const {reviewedRepairRules}=await import('../../modules/customer-documents/automatic-repair-tax.js');
      if (!reviewedRepairRules(proposal.result.state) || reviewedRepairRules(proposal.result.state).policyVersion!==proposal.rulesVersion) throw new AuthError(409,'LOCATION_TAX_RULES_CHANGED','Tax rules changed. Preview again.');
      const bound=await provisionAutomaticTax(client,{companyId,locationId,actorId,result:proposal.result,locationName:location.name});
      versionId=bound?.versionId;
      if (!versionId) throw new AuthError(409,'LOCATION_TAX_PREVIEW_EXPIRED','Preview the rate again.');
      proposal.evidence=bound.evidence;
    }
    if (proposal.address!==location.address) await client.query('update locations set address=nullif($2,\'\'),updated_at=now() where id=$1',[locationId,proposal.address]);
    const nextVersion=(await client.query(`insert into location_tax_setups(location_id,company_id,customer_billing,company_fallback_allowed,version,tax_profile_version_id,provider,tax_mode,automatic_evidence,lookup_error,binding_address,address_changed_at,default_transaction_context)
      values($1,$2,true,false,1,$3,$4,$5,$6::jsonb,null,$7,null,$8)
      on conflict(location_id) do update set tax_profile_version_id=excluded.tax_profile_version_id,provider=excluded.provider,tax_mode=excluded.tax_mode,
        automatic_evidence=excluded.automatic_evidence,lookup_error=null,binding_address=excluded.binding_address,address_changed_at=null,
        default_transaction_context=excluded.default_transaction_context,
        company_fallback_allowed=false,version=location_tax_setups.version+1,updated_at=now() returning version`,
      [locationId,companyId,versionId,proposal.kind==='automatic'?'opentaxrate':null,proposal.kind==='automatic'?'automatic':'manual',proposal.evidence ? JSON.stringify(proposal.evidence) : null,proposal.address,defaultTransactionContext])).rows[0].version;
    const result={version:nextVersion,taxProfileVersionId:versionId,address:proposal.address,defaultTransactionContext};
    await client.query('insert into location_tax_setup_audit(location_id,actor_id,setup) values($1,$2,$3::jsonb)',[locationId,actorId,JSON.stringify({...result,event:'activated',mode:proposal.kind,previousTaxProfileVersionId:priorTaxId !== versionId ? priorTaxId : null})]);
    await client.query('insert into location_tax_setup_requests(location_id,actor_id,idempotency_key,request_hash,result) values($1,$2,$3,$4,$5::jsonb)',[locationId,actorId,input.idempotencyKey,requestHash,JSON.stringify(result)]);
    await client.query('commit'); return result;
  } catch(error) {await client.query('rollback').catch(()=>{});throw error;} finally {client.release();}
}

export async function getPublishedTaxSummary(companyId,locationId) {
  return (await query(`select v.id as profile_version_id,v.name,v.currency,v.jurisdiction,v.components,v.version,v.created_at,
    case when p.location_id is null then 'company_default' else 'location' end as scope
    from customer_document_profiles p join customer_document_profile_versions d on d.company_id=p.company_id and d.id=p.current_version_id
    join inventory_tax_profile_versions v on v.company_id=d.company_id and v.id=d.tax_profile_version_id
    left join location_tax_setups s on s.company_id=p.company_id and s.location_id=$2
    where p.company_id=$1 and (p.location_id=$2 or (p.location_id is null and (s.location_id is null or s.company_fallback_allowed)))
    order by p.location_id nulls last limit 1`,[companyId,locationId])).rows[0] || null;
}
