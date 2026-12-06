import { isDeepStrictEqual } from 'node:util';
import { randomBytes, randomUUID } from 'node:crypto';
import { createInventoryTaxProfile } from '../../src/server/modules/inventory/inventory-tax-profiles.service.js';
import { updateInventoryLocationPartPrice } from '../../src/server/modules/inventory/inventory-part-prices.service.js';
import { writeSellingPolicy } from '../../src/server/modules/inventory/inventory-selling-policy.service.js';
import { previewLocationTax, applyLocationTax } from '../../src/server/modules/location-tax/location-tax.service.js';
import { reviseLaborProductRate } from '../../src/server/modules/labor/labor-products.service.js';
import { createUserWorkorderDraft, getUserWorkorderDraft, submitUserWorkorderDraft } from '../../src/server/modules/workorders/workorder-drafts.service.js';
import { activateApprovedCustomerEstimate, createCustomerDocumentGrant, issueCustomerDocument, previewCustomerDocument, publishCustomerDocumentProfile, respondToCustomerDocument, readCustomerPortalDocument } from '../../src/server/modules/customer-documents/customer-documents.service.js';
import { createCustomerDocumentGrant as createGrantRepo } from '../../src/server/db/repositories/customer-documents.repo.js';
import { createCustomerRepairLink, revokeCustomerRepairLink, readCustomerRepairPortal } from '../../src/server/modules/customer-repair-portal/customer-repair-portal.service.js';
import { createInspectionTemplate, listInspectionTemplates, publishAndAssignInspectionTemplate } from '../../src/server/modules/templates/template.service.js';
import { requestInspection, readInspection, startInspection, patchInspectionResponses, createInspectionFindingWorkorder, completeInspection } from '../../src/server/modules/inspections/inspection.service.js';
import { markOperationalWorkorderDone, closeOperationalWorkorder } from '../../src/server/db/repositories/operational-workorders.repo.js';
import { buildServicePresetPatch } from '../../shared/service-preset-application.js';
import { resolveServicePreset } from '../../src/server/modules/service-presets/service-presets.service.js';
import { servicePresetDefinitionSchema } from '../../src/server/modules/service-presets/service-presets.schemas.js';

// This definition is synthetic. The variant is deliberately explicit because a
// generic Full Wet Service name would imply the recipe fits every vehicle.
export function demoWetServiceDefinition(f) {
  return servicePresetDefinitionSchema.parse({
    schemaVersion: 1,
    label: 'DEMO Full Wet Service',
    instructions: 'DEMO dual-filter variant: replace both fuel filters, oil filter, and engine oil; inspect for leaks.',
    unitType: 'Truck',
    variant: 'DEMO dual-filter variant',
    locationId: f.locations.chino.id,
    labor: { productId: f.localLaborProductId, quantity: 2 },
    parts: [
      { id: f.id('service:preset:fuel-filter'), catalogPartId: f.parts.fuelFilter.id, quantity: 2, uomCode: f.parts.fuelFilter.uomCode },
      { id: f.id('service:preset:oil-filter'), catalogPartId: f.parts.oilFilter.id, quantity: 1, uomCode: f.parts.oilFilter.uomCode },
      { id: f.id('service:preset:oil'), catalogPartId: f.parts.oil.id, quantity: 2.5, uomCode: f.parts.oil.uomCode },
    ],
  });
}


// The service API does not support caller-provided IDs or an idempotency key.
// Discover its draft after an interrupted create, and refuse ambiguous or
// mismatched existing data rather than silently rewriting an operator's preset.
export async function ensureDemoWetPreset(f, services) {
  const api = services ?? await import('../../src/server/modules/service-presets/service-presets.service.js');
  const definition = demoWetServiceDefinition(f);
  const admin = f.context('admin', 'chino');
  return f.step('service:wet-preset', async () => {
    const { items } = await api.readAdminServicePresets(admin, f.companyId);
    const matches = items.filter(item => item.definition.label === definition.label
      && item.definition.variant === definition.variant && item.definition.locationId === definition.locationId);
    if (matches.length > 1) throw new Error('Ambiguous DEMO wet-service preset; stop for review.');
    let preset = matches[0];
    if (preset && !isDeepStrictEqual(preset.definition, definition)) {
      throw new Error('Existing DEMO wet-service preset does not match its expected recipe.');
    }
    if (!preset) preset = await api.addServicePreset(admin, { companyId: f.companyId, definition });
    if (preset.state === 'draft') {
      preset = await api.makeServicePresetAvailable(admin, preset.id, {
        companyId: f.companyId, expectedVersion: preset.optimisticVersion,
      });
    }
    if (preset.state !== 'published') throw new Error('DEMO wet-service preset is not published.');
    return { id: preset.id, templateId: preset.templateId, versionNumber: preset.versionNumber, definition };
  });
}

async function configureServiceFinancials(f) {
  const admin = f.context('admin', 'chino');
  const locationId = f.locations.chino.id;
  const tax = await f.step('service:tax-profile', async () => {
    const result = await createInventoryTaxProfile({ companyId: f.companyId,
      name: 'DEMO synthetic sales tax', currency: 'USD', jurisdiction: 'DEMO only',
      components: [{ name: 'DEMO sales tax', rate: '8.75', compound: false }],
      reason: 'Synthetic DEMO tax profile', idempotencyKey: f.key('service:tax-profile'),
    }, admin);
    return { id: result.profile.current.id };
  });
  const profile = await f.step('service:document-profile', async () => {
    const result = await publishCustomerDocumentProfile(admin, {
      companyId: f.companyId, locationId, expectedVersion: 0,
      shopIdentity: { legalName: 'DEMO Truck Service' },
      documentTerms: { estimate: 'DEMO estimate only.', invoice: 'DEMO invoice only.', warranty: '', footer: 'Synthetic training data' },
      authorizationText: 'I authorize the DEMO repairs shown.',
      discountPolicy: { maxOfficePercentage: '10', reasonRequired: true },
      lineTaxPolicy: { labor: 'exempt', part: 'exclusive', shop_supply: 'exclusive', fee: 'exempt', core_charge: 'exclusive', credit: 'exempt' },
      documentNumbering: { estimate: { prefix: 'DEMO-EST-', digits: 6 }, invoice: { prefix: 'DEMO-INV-', digits: 6 } },
      estimateValidityDays: 30, defaultCurrency: 'USD', taxProfileVersionId: tax.id,
      idempotencyKey: f.key('service:document-profile'),
    });
    return { id: result.profileVersion.id };
  });
  const pomonaProfile = await f.step('service:document-profile:pomona', async () => {
    const result = await publishCustomerDocumentProfile(f.context('admin', 'pomona'), {
      companyId: f.companyId, locationId: f.locations.pomona.id, expectedVersion: 0,
      shopIdentity: { legalName: 'DEMO Truck Service — Pomona' },
      documentTerms: { estimate: 'DEMO estimate only.', invoice: 'DEMO invoice only.', warranty: '', footer: 'Synthetic training data' },
      authorizationText: 'I authorize the DEMO repairs shown.',
      discountPolicy: { maxOfficePercentage: '10', reasonRequired: true },
      lineTaxPolicy: { labor: 'exempt', part: 'exclusive', shop_supply: 'exclusive', fee: 'exempt', core_charge: 'exclusive', credit: 'exempt' },
      documentNumbering: { estimate: { prefix: 'DEMO-P-EST-', digits: 6 }, invoice: { prefix: 'DEMO-P-INV-', digits: 6 } },
      estimateValidityDays: 30, defaultCurrency: 'USD', taxProfileVersionId: tax.id,
      idempotencyKey: f.key('service:document-profile:pomona'),
    });
    return { id: result.profileVersion.id };
  });
  for (const locationKey of ['chino', 'pomona']) {
    const adminAtLocation = f.context('admin', locationKey);
    const target = f.locations[locationKey].id;
    await f.step(`service:tax-setup:${locationKey}`, async () => {
      const existing = await f.pool.query(`select result from location_tax_setup_requests
        where location_id=$1 and actor_id=$2 and idempotency_key=$3`,
      [target, f.actorIds.admin, f.key(`service:tax-setup:${locationKey}`)]);
      if (existing.rowCount) {
        const current = existing.rows[0].result;
        if (current.taxProfileVersionId !== tax.id || current.defaultTransactionContext !== 'ordinary_retail_repair') {
          throw new Error(`DEMO ${locationKey} tax setup differs`);
        }
        return { id: target, mode: 'manual' };
      }
      const proposal = await previewLocationTax(adminAtLocation, target, {
        kind: 'existing', profileVersionId: tax.id, expectedVersion: 0, defaultTransactionContext: 'ordinary_retail_repair',
      });
      const location = await applyLocationTax(adminAtLocation, target, { capability: proposal.capability,
        expectedVersion: 0, idempotencyKey: f.key(`service:tax-setup:${locationKey}`) });
      return { id: location.id, mode: location.taxSetup.mode };
    });
  }
  for (const [kind, amount] of [['selling_price', '110'], ['internal_cost', '55']]) {
    await f.step(`service:labor:${kind}`, async () => {
      const result = await reviseLaborProductRate(f.localLaborProductId, {
        locationId, priceKind: kind, expectedVersion: 0, amount, currency: 'USD',
        reason: 'Synthetic DEMO labor rate', idempotencyKey: f.key(`service:labor:${kind}`),
      }, admin);
      return { id: result.rate?.id ?? null };
    });
  }
  for (const name of ['laborDiagnostic', 'laborGeneral']) {
    const part = f.parts[name];
    await f.step(`service:${name}:selling`, async () => {
      const result = await writeSellingPolicy(part.id, locationId, {
        expectedVersion: 0, method: 'fixed', value: String(part.sellingPrice), currency: 'USD',
        reason: 'Synthetic DEMO hourly service rate', idempotencyKey: f.key(`service:${name}:selling`),
      }, admin);
      return { id: result.policy?.id ?? null };
    });
    await f.step(`service:${name}:cost`, async () => {
      const result = await updateInventoryLocationPartPrice(part.id, locationId, 'internal', {
        expectedVersion: 0, amount: String(part.cost), currency: 'USD', taxTreatment: 'not_configured',
        reason: 'Synthetic DEMO hourly service cost', idempotencyKey: f.key(`service:${name}:cost`),
      }, admin);
      return { id: result.price?.id ?? null };
    });
  }
  return { tax, profile, pomonaProfile };
}

function demoRows(f, hourly) {
  const rows = [['fuelFilter', '2'], ['oilFilter', '1'], ['oil', '2.5']].map(([name, qty]) => ({
    catalogPartId: f.parts[name].id, partNo: f.parts[name].partNumber, qty,
    uomCode: f.parts[name].uomCode, trackingMode: f.parts[name].trackingMode,
    repairOrder: `DEMO replace ${name}`,
  }));
  if (hourly) rows.push({ catalogPartId: f.parts.laborDiagnostic.id, partNo: f.parts.laborDiagnostic.partNumber,
    qty: '0.5', uomCode: f.parts.laborDiagnostic.uomCode, trackingMode: 'no_stock', repairOrder: 'DEMO diagnostic check' });
  return rows;
}

export function buildDemoPresetPatch(resolved, applicationId) {
  const patch = buildServicePresetPatch({ parts: [] }, resolved, { applicationId, confirmed: true });
  if (!patch) throw new Error('DEMO preset could not be applied');
  // The UI reset patch uses an empty string; persisted draft schema expects
  // an omitted classification until a user explicitly selects one.
  if (patch.partsTaxKind === '') delete patch.partsTaxKind;
  return patch;
}

async function scenarioDraft(f, name, assetKey, customerKey, classification, hourly = false, preset) {
  const asset = f.assets[assetKey];
  const customer = f.customers[customerKey];
  const locationId = f.locations.chino.id;
  const office = f.context('office', 'chino');
  const concern = `DEMO ${name}: dual-filter wet service`;
  const resolved = await resolveServicePreset(office, preset.id, { locationId, unitType: 'Truck', variant: 'DEMO dual-filter variant' });
  const patch = buildDemoPresetPatch(resolved, f.id(`service:${name}:preset-application`));
  const rows = patch.parts;
  if (hourly) rows.push(demoRows(f, true).at(-1));
  return f.step(`service:${name}:draft`, async () => {
    const found = await f.pool.query(`select id from workorder_drafts where company_id=$1 and location_id=$2
      and created_by_user_id=$3 and payload->>'concern'=$4`, [f.companyId, locationId, f.actorIds.office, concern]);
    if (found.rowCount > 1) throw new Error(`Ambiguous DEMO draft ${name}`);
    if (found.rowCount === 1) return getUserWorkorderDraft(office, found.rows[0].id);
    return createUserWorkorderDraft(office, { type: 'workorder', locationId, authorizationClassification: classification,
      payload: { companyId: f.companyId, locationId, assetId: asset.id, concern, mechanicUserIds: [f.actorIds.mechanic],
        formData: { unitNo: asset.unitNo, unitType: assetKey.startsWith('trailer') ? 'Trailer' : 'Truck',
          customerCompanyName: customer.name, customerAccountId: customer.id,
          ...patch, parts: rows },
        pricing: { mode: 'quotation', parts: rows.map((_, partIndex) => ({ partIndex, selection: 'selling_price' })),
          labor: { selection: 'selling_price' } },
      },
    });
  });
}

async function issueDemoEstimate(f, name, draft, customerKey) {
  const locationId = f.locations.chino.id;
  const office = f.context('office', 'chino');
  const source = { kind: 'draft', id: draft.id, expectedVersion: draft.version };
  return f.step(`service:${name}:estimate`, async () => {
    const { projection } = await previewCustomerDocument(office, { companyId: f.companyId, locationId, source });
    const { revision } = await issueCustomerDocument(office, {
      companyId: f.companyId, locationId, source, draftId: draft.id, documentType: 'estimate',
      expectedFinancialFingerprint: projection.financialFingerprint,
      recipient: { channel: 'link', customerId: f.customers[customerKey].id },
      idempotencyKey: f.key(`service:${name}:estimate`),
    });
    return { id: revision.id, totals: revision.snapshot.totals, pricingFingerprint: projection.sourceEvidence.pricingFingerprint };
  });
}

async function demoDocumentGrant(f, name, revisionId) {
  const office = f.context('office', 'chino');
  const scope = { companyId: f.companyId, locationId: f.locations.chino.id };
  const token = await f.step(`service:${name}:grant-token`, async () => ({ value: randomBytes(32).toString('base64url'), expiresAt: new Date(Date.now() + 30 * 86400000).toISOString() }));
  const grant = await f.step(`service:${name}:grant`, async () => {
    const { grant } = await createCustomerDocumentGrant(office, { ...scope, revisionId,
      expiresAt: token.expiresAt, idempotencyKey: f.key(`service:${name}:grant`),
    }, { issueGrant: command => createGrantRepo(command, { tokenFactory: () => token.value }) });
    return { id: grant.id };
  });
  const portal = await readCustomerPortalDocument(token.value, { idempotencyKey: f.key(`service:${name}:view`) });
  if (!portal?.document) throw new Error('DEMO customer document link cannot be read');
  return { grantId: grant.id, token: token.value, expiresAt: token.expiresAt };
}

async function approveDemoEstimate(f, name, estimate) {
  const token = await demoDocumentGrant(f, name, estimate.id);
  await f.step(`service:${name}:approval`, async () => {
    const result = await respondToCustomerDocument(token.token, { response: 'accepted', customerName: 'DEMO Fleet Manager',
      idempotencyKey: f.key(`service:${name}:approval`) });
    return { responseType: result.responseType };
  });
}

async function activateDemoWorkorder(f, name, draft, estimate, classification) {
  const office = f.context('office', 'chino');
  const scope = { companyId: f.companyId, locationId: f.locations.chino.id };
  if (classification === 'required_external_customer') await approveDemoEstimate(f, name, estimate);
  return f.step(`service:${name}:activate`, async () => {
    if (classification === 'required_external_customer') {
      const result = await activateApprovedCustomerEstimate(office, estimate.id, { ...scope,
        expectedDraftVersion: draft.version, idempotencyKey: f.key(`service:${name}:activate`) });
      return { id: result.workorderId };
    }
    const result = await submitUserWorkorderDraft(office, draft.id, { version: draft.version,
      pricing: { ...draft.payload.pricing, expectedFingerprint: estimate.pricingFingerprint } });
    return { id: result.workorder.id };
  });
}

async function finishDemoWorkorder(f, name, workorder, customerKey) {
  const office = f.context('office', 'chino');
  const scope = { companyId: f.companyId, locationId: f.locations.chino.id };
  const source = await f.step(`service:${name}:finish`, async () => {
    const current = (await f.pool.query('select status,progress_version from operational_workorders where company_id=$1 and id=$2', [f.companyId, workorder.id])).rows[0];
    if (!current) throw new Error(`Missing DEMO workorder ${name}`);
    if (['accepted', 'in_progress'].includes(current.status)) {
      await markOperationalWorkorderDone(workorder.id, f.actorIds.mechanic, {
        diagnosis: 'DEMO scheduled preventive maintenance',
        workPerformed: 'DEMO dual-filter wet service completed and checked for leaks', confirmPartsInstalled: true,
      });
    } else if (!['mechanic_done', 'closed'].includes(current.status)) throw new Error(`Unexpected DEMO workorder status: ${current.status}`);
    const done = (await f.pool.query('select status,progress_version from operational_workorders where company_id=$1 and id=$2', [f.companyId, workorder.id])).rows[0];
    if (done.status === 'mechanic_done') await closeOperationalWorkorder(workorder.id, f.actorIds.manager, 'DEMO manager verified completed service');
    const closed = (await f.pool.query('select progress_version from operational_workorders where company_id=$1 and id=$2', [f.companyId, workorder.id])).rows[0];
    return { kind: 'workorder', id: workorder.id, expectedVersion: Number(closed.progress_version) };
  });
  return f.step(`service:${name}:invoice`, async () => {
    const input = { ...scope, documentType: 'invoice', source };
    const { projection, reconciliation } = await previewCustomerDocument(office, input);
    if (!reconciliation.invoiceEligible) throw new Error(`DEMO invoice is not eligible: ${name}`);
    const { revision } = await issueCustomerDocument(office, { ...input, workorderId: workorder.id,
      expectedFinancialFingerprint: projection.financialFingerprint,
      expectedReconciliationHash: reconciliation.reconciliationHash,
      recipient: { channel: 'link', customerId: f.customers[customerKey].id },
      idempotencyKey: f.key(`service:${name}:invoice`),
    });
    return { id: revision.id, totals: revision.snapshot.totals };
  });
}

async function runDemoJob(f, config, preset) {
  const draft = await scenarioDraft(f, config.name, config.asset, config.customer, config.classification, config.hourly, preset);
  const estimate = await issueDemoEstimate(f, config.name, draft, config.customer);
  if (config.state === 'pending') {
    const link = await demoDocumentGrant(f, `${config.name}:customer`, estimate.id);
    return { draftId: draft.id, estimateId: estimate.id, totals: estimate.totals, documentLinkFragment: `#customerDocument=${link.token}`, expiresAt: link.expiresAt };
  }
  const workorder = await activateDemoWorkorder(f, config.name, draft, estimate, config.classification);
  if (config.state === 'active') {
    const link = await demoRepairGrant(f, config.name, workorder.id);
    return { draftId: draft.id, estimateId: estimate.id, workorderId: workorder.id, totals: estimate.totals, repairLinkFragment: `#customerRepair=${link.token}`, expiresAt: link.expiresAt };
  }
  const invoice = await finishDemoWorkorder(f, config.name, workorder, config.customer);
  const link = await demoDocumentGrant(f, `${config.name}:invoice-customer`, invoice.id);
  return { draftId: draft.id, estimateId: estimate.id, workorderId: workorder.id, invoiceId: invoice.id, totals: invoice.totals, invoiceLinkFragment: `#customerDocument=${link.token}`, expiresAt: link.expiresAt };
}

export async function seedDemoServiceScenarios(f) {
  if (!f?.pool || !f?.companyId || !f?.step || !f?.key || !f?.id || !f?.context) throw new Error('DEMO service fixture is incomplete.');
  const config = await configureServiceFinancials(f);
  const preset = await ensureDemoWetPreset(f);
  const completed = [];
  for (const [index, asset] of ['truck1', 'truck2', 'truck3', 'truck4', 'truck2', 'truck1'].entries()) {
    completed.push(await runDemoJob(f, { name: `completed-${index + 1}`, asset,
      customer: index % 2 ? 'fleetB' : 'fleetA',
      classification: index % 2 ? 'approval_not_required' : 'required_external_customer', hourly: index === 0 }, preset));
  }
  const draft = await scenarioDraft(f, 'ready-draft', 'truck2', 'fleetA', 'approval_not_required', false, preset);
  const pending = await runDemoJob(f, { name: 'pending-approval', asset: 'truck3', customer: 'fleetB', classification: 'required_external_customer', state: 'pending' }, preset);
  const active = await runDemoJob(f, { name: 'active-reserved', asset: 'truck1', customer: 'fleetA', classification: 'approval_not_required', state: 'active' }, preset);
  const inspections = await seedDemoInspectionScenarios(f);
  return { config, preset, completed, readyDraftId: draft.id, pending, active, inspections };
}

function inspectionDefinition(assetType) {
  return { familyKey: 'inspection', inspectionType: 'weekly', presetKey: `weekly-${assetType.toLowerCase()}`,
    label: `DEMO ${assetType} weekly inspection`, assetType, schemaVersion: 1, rendererVersion: 'inspection-slip-v1',
    sections: [{ key: 'condition', title: 'Condition', items: [
      { key: 'air-leak', label: 'Air lines and fittings', required: true, allowNa: false, requireNaReason: false },
      { key: 'lights', label: 'Lights and electrical', required: true, allowNa: false, requireNaReason: false },
    ] }],
  };
}

async function ensureInspectionTemplate(f, type) {
  const definition = inspectionDefinition(type);
  const admin = f.context('admin', 'chino');
  return f.step(`service:inspection-template:${type}`, async () => {
    const existing = await listInspectionTemplates(admin, f.companyId);
    const matches = existing.templates.filter(item => item.name === definition.label && item.applicabilityKey === type);
    if (matches.length > 1) throw new Error(`Ambiguous DEMO ${type} inspection templates`);
    let version = matches[0]?.version;
    if (version && !isDeepStrictEqual(version.definition, definition)) throw new Error(`DEMO ${type} inspection template differs`);
    if (!version) {
      const created = await createInspectionTemplate(admin, { companyId: f.companyId, name: definition.label,
        applicabilityKey: type, presetKey: definition.presetKey, definition });
      version = created.version;
    }
    if (version.state === 'draft') {
      const published = await publishAndAssignInspectionTemplate(admin, f.companyId, version.id, version.optimisticVersion, definition, {
        companyId: f.companyId, locationId: f.locations.chino.id, familyKey: 'inspection', inspectionType: 'weekly',
        applicabilityKey: type, templateVersionId: version.id, expectedVersion: 0,
      });
      version = published.version;
    } else {
      const assignment = existing.assignments.find(item => item.locationId === f.locations.chino.id && item.applicabilityKey === type && item.inspectionType === 'weekly');
      if (!assignment || assignment.templateVersionId !== version.id) throw new Error(`DEMO ${type} inspection assignment is missing or changed`);
    }
    return { id: version.id };
  });
}

async function requestDemoInspection(f, name, assetKey, assigned) {
  return f.step(`service:inspection:${name}:request`, async () => {
    const result = await requestInspection(f.context('office', 'chino'), {
      companyId: f.companyId, locationId: f.locations.chino.id, assetId: f.assets[assetKey].id,
      inspectionType: 'weekly', mechanicUserIds: assigned ? [f.actorIds.mechanic] : [],
      customerAccountId: f.customers.fleetA.id, customerCompanyName: f.customers.fleetA.name,
      officeInstructions: `DEMO ${name} inspection`, idempotencyKey: f.key(`service:inspection:${name}:request`),
    });
    return { id: result.id };
  });
}

async function startDemoInspection(f, name, record) {
  return f.step(`service:inspection:${name}:start`, async () => {
    const mechanic = f.context('mechanic', 'chino');
    const current = await readInspection(mechanic, record.id);
    if (current.status === 'assigned') {
      const started = await startInspection(mechanic, record.id, { expectedVersion: current.version, previousReportReviewed: true, ...(current.unitType === 'Truck' ? { odometerMiles: 100000 } : {}) });
      return { id: record.id, version: started.version };
    }
    if (current.status !== 'in_progress') throw new Error(`Unexpected DEMO inspection start status ${current.status}`);
    return { id: record.id, version: current.version };
  });
}

export async function seedDemoInspectionScenarios(f) {
  await ensureInspectionTemplate(f, 'Truck');
  await ensureInspectionTemplate(f, 'Trailer');
  const requested = await requestDemoInspection(f, 'requested', 'truck2', false);
  const progress = await requestDemoInspection(f, 'in-progress', 'truck3', true);
  await startDemoInspection(f, 'in-progress', progress);
  const completed = await requestDemoInspection(f, 'finding', 'trailer1', true);
  await startDemoInspection(f, 'finding', completed);
  const mechanic = f.context('mechanic', 'chino');
  const finding = await f.step('service:inspection:finding:responses', async () => {
    let current = await readInspection(mechanic, completed.id);
    const existing = current.findings?.find(item => item.note === 'DEMO air line fitting leaks under pressure.');
    if (existing) return { id: existing.id };
    current = await patchInspectionResponses(mechanic, completed.id, { expectedVersion: current.version, responses: [
      { itemKey: 'air-leak', response: 'issue', naReason: '', finding: { severity: 'repair_required', note: 'DEMO air line fitting leaks under pressure.', disposition: 'new_workorder', noWorkorderReason: '', deferral: null } },
      { itemKey: 'lights', response: 'pass', naReason: '', finding: null },
    ] });
    const item = current.findings.find(entry => entry.note === 'DEMO air line fitting leaks under pressure.');
    if (!item) throw new Error('DEMO finding was not saved');
    return { id: item.id };
  });
  const workorder = await f.step('service:inspection:finding:workorder', async () => {
    const current = await readInspection(mechanic, completed.id);
    const linked = current.workorderLinks?.find(item => item.findingId === finding.id);
    if (linked) return { id: linked.workorderId };
    const result = await createInspectionFindingWorkorder(mechanic, completed.id, { expectedVersion: current.version,
      findingIds: [finding.id], concern: 'DEMO repair leaking air line fitting', officeNotes: 'DEMO inspection follow-up',
      idempotencyKey: f.key('service:inspection:finding:workorder') });
    return { id: result.workorderId };
  });
  await f.step('service:inspection:finding:complete', async () => {
    const current = await readInspection(mechanic, completed.id);
    if (current.status === 'completed') return { id: completed.id };
    if (current.status !== 'in_progress') throw new Error(`Unexpected DEMO inspection status ${current.status}`);
    await completeInspection(mechanic, completed.id, { expectedVersion: current.version, finalNotes: 'DEMO fitting sent to repair.' });
    return { id: completed.id };
  });
  return { requestedId: requested.id, inProgressId: progress.id, completedId: completed.id, findingId: finding.id, workorderId: workorder.id };
}

async function demoRepairGrant(f, name, workorderId) {
  const office = f.context('office', 'chino');
  const scope = { companyId: f.companyId, locationId: f.locations.chino.id };
  const expiry = await f.step(`service:${name}:repair-expiry`, async () => ({ value: new Date(Date.now() + 30 * 86400000).toISOString() }));
  return f.step(`service:${name}:repair-link`, async () => {
    // Repair-link tokens are generated inside the repository and are not returned
    // on replay. If a crash happens after commit but before this private checkpoint,
    // revoke any orphaned grants for this synthetic workorder before replacement.
    const existing = await f.pool.query(`select id from customer_repair_access_grants
      where company_id=$1 and location_id=$2 and workorder_id=$3 and issued_by_user_id=$4 and revoked_at is null`,
    [scope.companyId, scope.locationId, workorderId, f.actorIds.office]);
    for (const row of existing.rows) await revokeCustomerRepairLink(office, row.id, { ...scope, workorderId });
    const result = await createCustomerRepairLink(office, workorderId, { ...scope, expiresAt: expiry.value,
      idempotencyKey: f.key(`service:${name}:repair:${randomUUID()}`) }, { baseURL: 'http://localhost' });
    if (!result.rawToken) throw new Error('DEMO repair link secret unavailable');
    const portal = await readCustomerRepairPortal(result.rawToken);
    if (!portal) throw new Error('DEMO repair portal link unavailable');
    return { id: result.grant.id, token: result.rawToken, expiresAt: expiry.value };
  });
}
