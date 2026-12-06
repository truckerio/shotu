import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { demoWetServiceDefinition, seedDemoServiceScenarios } from './service-scenarios.js';
import { checkDemoTarget } from './demo-scope.js';

test('wet service identifies the demo-only variant and the complete recipe', () => {
  const ids = new Map();
  const f = {
    id: key => { if (!ids.has(key)) ids.set(key, randomUUID()); return ids.get(key); },
    locations: { chino: { id: randomUUID() } }, localLaborProductId: randomUUID(),
    parts: Object.fromEntries([['fuelFilter', 'ea'], ['oilFilter', 'ea'], ['oil', 'gal']].map(([key, uomCode]) => [key, { id: randomUUID(), uomCode }])),
  };
  const definition = demoWetServiceDefinition(f);
  assert.equal(definition.variant, 'DEMO dual-filter variant');
  assert.equal(definition.labor.quantity, 2);
  assert.deepEqual(definition.parts.map(({ catalogPartId, quantity, uomCode }) => [catalogPartId, quantity, uomCode]), [
    [f.parts.fuelFilter.id, 2, 'ea'], [f.parts.oilFilter.id, 1, 'ea'], [f.parts.oil.id, 2.5, 'gal'],
  ]);
  assert.deepEqual(demoWetServiceDefinition(f), definition);
});

test('service seeder rejects an incomplete foundation before writes', async () => {
  await assert.rejects(seedDemoServiceScenarios(), /fixture is incomplete/);
});

test('preset creation recovers an interrupted draft without duplicating it', async () => {
  const { ensureDemoWetPreset } = await import('./service-scenarios.js');
  const ids = new Map();
  const f = {
    id: key => { if (!ids.has(key)) ids.set(key, randomUUID()); return ids.get(key); },
    companyId: randomUUID(), context: () => ({}), step: async (_name, callback) => callback(),
    locations: { chino: { id: randomUUID() } }, localLaborProductId: randomUUID(),
    parts: Object.fromEntries([['fuelFilter', 'ea'], ['oilFilter', 'ea'], ['oil', 'gal']].map(([key, uomCode]) => [key, { id: randomUUID(), uomCode }])),
  };
  let preset;
  let creates = 0;
  let failPublish = true;
  const api = {
    readAdminServicePresets: async () => ({ items: preset ? [preset] : [] }),
    addServicePreset: async (_context, { definition }) => {
      creates += 1;
      preset = { id: randomUUID(), templateId: randomUUID(), versionNumber: 1, optimisticVersion: 1, state: 'draft', definition };
      return preset;
    },
    makeServicePresetAvailable: async () => {
      if (failPublish) { failPublish = false; throw new Error('interrupted'); }
      preset = { ...preset, state: 'published' };
      return preset;
    },
  };
  await assert.rejects(ensureDemoWetPreset(f, api), /interrupted/);
  const result = await ensureDemoWetPreset(f, api);
  assert.equal(result.id, preset.id);
  assert.equal(creates, 1);
  assert.equal(preset.state, 'published');
  preset.definition.parts[0].quantity = 9;
  await assert.rejects(ensureDemoWetPreset(f, api), /does not match/);
});


test('disposable PostgreSQL service lifecycle', { skip: process.env.RUN_DEMO_SERVICE_TEST !== '1' }, async () => {
  assert.equal(checkDemoTarget(process.env).local, true);
  const { getPool, closePool } = await import('../../src/server/db/pool.js');
  const { seedDemoFoundation } = await import('./foundation.js');
  const saved = new Map();
  const step = async (name, callback) => {
    if (saved.has(name)) return saved.get(name);
    const value = await callback(); saved.set(name, value); return value;
  };
  try {
    const f = await seedDemoFoundation(getPool(), { step });
    const result = await seedDemoServiceScenarios(f);
    assert.equal(result.completed.length, 6);
    assert.ok(result.completed.every(job => job.invoiceId && job.estimateId && job.workorderId));
    assert.ok(result.readyDraftId && result.pending.estimateId && result.active.workorderId);
    const pool = getPool();
    const ids = result.completed.map(job => job.workorderId);
    const rows = await pool.query(`select id,status,form_data from operational_workorders where company_id=$1 and id=any($2::uuid[])`, [f.companyId, ids]);
    assert.equal(rows.rowCount, 6);
    assert.ok(rows.rows.every(row => row.status === 'closed'));
    assert.ok(rows.rows.every(row => row.form_data.servicePresetApplication?.versionId === result.preset.id));
    const invoices = await pool.query(`select document.workorder_id,revision.total_amount,revision.invoice_readiness
      from customer_documents document join customer_document_revisions revision on revision.document_id=document.id
      where document.company_id=$1 and document.document_type='invoice' and document.workorder_id=any($2::uuid[])`, [f.companyId, ids]);
    assert.equal(invoices.rowCount, 6);
    assert.deepEqual(invoices.rows.map(row => Number(row.total_amount)).sort((a,b) => a-b), [383.13,383.13,383.13,383.13,383.13,438.13]);
    assert.deepEqual(invoices.rows.map(row => row.invoice_readiness.authorizationBasis).sort(),
      ['accepted_estimate','accepted_estimate','accepted_estimate','approval_not_required','approval_not_required','approval_not_required']);
    const stock = await pool.query(`select count(*)::int n from workorder_aggregate_part_usages where company_id=$1 and workorder_id=any($2::uuid[]) and status='consumed'`, [f.companyId, ids]);
    assert.equal(stock.rows[0].n, 18);
    const pending = await pool.query(`select count(*)::int n from operational_workorders where company_id=$1 and id=(select submitted_workorder_id from workorder_drafts where id=$2)`, [f.companyId, result.pending.draftId]);
    assert.equal(pending.rows[0].n, 0);
    assert.ok(result.pending.documentLinkFragment.startsWith('#customerDocument='));
    assert.ok(result.completed.every(job => job.invoiceLinkFragment.startsWith('#customerDocument=')));
    assert.ok(result.active.repairLinkFragment.startsWith('#customerRepair='));
    assert.ok(result.inspections.workorderId);
    assert.deepEqual(await seedDemoServiceScenarios(f), result);
  } finally { await closePool(); }
});

test('disposable PostgreSQL inspection finding links to an open workorder', { skip: process.env.RUN_DEMO_SERVICE_TEST !== '1' }, async () => {
  assert.equal(checkDemoTarget(process.env).local, true);
  const { getPool, closePool } = await import('../../src/server/db/pool.js');
  const { seedDemoFoundation } = await import('./foundation.js');
  const { seedDemoInspectionScenarios } = await import('./service-scenarios.js');
  const saved = new Map();
  const step = async (name, callback) => { if (saved.has(name)) return saved.get(name); const value = await callback(); saved.set(name, value); return value; };
  try {
    const pool = getPool(); const f = await seedDemoFoundation(pool, { step });
    const result = await seedDemoInspectionScenarios(f);
    const inspections = await pool.query('select id,status from inspections where company_id=$1 and id=any($2::uuid[])', [f.companyId, [result.requestedId, result.inProgressId, result.completedId]]);
    assert.deepEqual(Object.fromEntries(inspections.rows.map(row => [row.id, row.status])), {
      [result.requestedId]: 'requested', [result.inProgressId]: 'in_progress', [result.completedId]: 'completed',
    });
    const linked = await pool.query('select workorder_id from inspection_workorder_links where company_id=$1 and inspection_id=$2 and finding_id=$3', [f.companyId, result.completedId, result.findingId]);
    assert.equal(linked.rows[0].workorder_id, result.workorderId);
    assert.deepEqual(await seedDemoInspectionScenarios(f), result);
  } finally { await closePool(); }
});


test('applied preset produces form data accepted by the workorder domain schema', async () => {
  const { buildDemoPresetPatch } = await import('./service-scenarios.js');
  const { createWorkorderSchema } = await import('../../src/server/modules/workorders/workorder.schemas.js');
  const { buildServicePresetPatch } = await import('../../shared/service-preset-application.js');
  const versionId = randomUUID(), partId = randomUUID(), applicationId = randomUUID();
  const resolved = { versionId, label: 'DEMO service', instructions: 'DEMO only', labor: null,
    parts: [{ catalogPartId: partId, partNo: 'DEMO-FILTER', qty: 2, uomCode: 'ea', trackingMode: 'quantity', presetLineId: randomUUID() }] };
  const raw = buildServicePresetPatch({ parts: [] }, resolved, { applicationId, confirmed: true });
  const command = formData => ({ companyId: randomUUID(), locationId: randomUUID(), concern: 'DEMO service', formData, pricing: { mode: 'quotation', parts: [{ partIndex: 0, selection: 'selling_price' }] } });
  assert.equal(createWorkorderSchema.safeParse(command(raw)).success, false);
  const patch = buildDemoPresetPatch(resolved, applicationId);
  assert.equal(createWorkorderSchema.safeParse(command(patch)).success, true);
  assert.equal(patch.servicePresetApplication.versionId, versionId);
  assert.equal(patch.parts[0].catalogPartId, partId);
});
