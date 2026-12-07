import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildSync } from 'esbuild';
const { outputFiles } = buildSync({ stdin: { contents: `import {createElement} from 'react';import {renderToStaticMarkup} from 'react-dom/server';import {WorkorderCustomerDocumentsPanel} from './WorkorderCustomerDocumentsPanel.jsx';export const render=p=>renderToStaticMarkup(createElement(WorkorderCustomerDocumentsPanel,p));`,resolveDir:fileURLToPath(new URL('.',import.meta.url)),loader:'jsx'},bundle:true,write:false,platform:'node',format:'cjs',packages:'external',jsx:'automatic',loader:{'.css':'empty'},logLevel:'silent'});
const compiled={exports:{}};new Function('require','module','exports',outputFiles[0].text)(createRequire(import.meta.url),compiled,compiled.exports);
function render(overrides={},props={}) { return compiled.exports.render({actorRole:'admin',canWrite:true,companyId:'company',locationId:'location',workorderId:'workorder',controller:{busy:false,estimate:{id:'est',documentNumber:'EST-001',revisionNumber:1,response:{status:'pending'}},invoice:null,projection:{type:'estimate',number:'EST-001',revision:'R1',revisionId:'est',currency:'USD',total:'100',lines:[]},canPreviewRevision:true,canPreviewInvoice:false,summary:{estimateChanges:{state:"current",requiresUpdate:false}},reconciliation:{requiresRevisedEstimate:false},...overrides},...props}); }
test('Documents removes duplicate headings, empty invoice card, internal explanations and chat',()=>{const html=render();assert.doesNotMatch(html,/Customer documents|Customer messages|Customer audience|Internal cost and inventory data|Available after Work done|Not issued/);assert.doesNotMatch(html,/>Invoice<\/button>/);assert.match(html,/aria-label="Document type"/);});
test('update needed is a subtle conditional status with one direct update action',()=>{assert.doesNotMatch(render(),/Estimate needs updating/);const html=render({summary:{estimateChanges:{state:'changed',requiresUpdate:true}}});assert.match(html,/Estimate needs updating/);assert.match(html,/>Update estimate<\/button>/);assert.doesNotMatch(html,/Workorder scope or pricing changed|wait for acceptance before issuing/);});
test('issued invoice is selectable alongside the Estimate',()=>{const html=render({invoice:{id:'inv',documentNumber:'INV-001',revisionNumber:1}});assert.match(html,/>Invoice<\/button>/);assert.match(html,/>Estimate<\/button>/);});
test('read-only documents retain previews without mutation controls',()=>{const html=render({summary:{estimateChanges:{state:'changed',requiresUpdate:true}},previewType:'estimate',projection:{type:'estimate',financialFingerprint:'hash',lines:[]}}, {canWrite:false});assert.doesNotMatch(html,/>Update estimate<\/button>|Issue revised Estimate|Create customer link/);assert.match(html,/Estimate needs updating/);});
test('Invoice creation remains gated by server eligibility',()=>{assert.doesNotMatch(render({canPreviewInvoice:false}),/>Review Invoice<\/span><\/button>/);assert.match(render({canPreviewInvoice:true}),/>Review Invoice<\/span><\/button>/);});
test('Estimate differences do not imply a required revision when Invoice review is available', () => {
  const changes = { summary: { estimateChanges: { state: 'changed', requiresUpdate: true, changedFields: ['scope'] } } };
  const ready = render({ ...changes, canPreviewInvoice: true, canPreviewRevision: false });
  assert.match(ready, /Workorder details differ from the issued Estimate/);
  assert.match(ready, />Review Invoice<\/span><\/button>/);
  assert.doesNotMatch(ready, /Estimate needs updating|>Update estimate<\/button>/);
  const blocked = render(changes);
  assert.match(blocked, /Estimate needs updating/);
  assert.match(blocked, />Update estimate<\/button>/);
});
test('a pending Estimate with no customer facing changes needs approval rather than another revision',()=>{assert.doesNotMatch(render({summary:{estimateChanges:{state:'current',requiresUpdate:false}},reconciliation:{requiresRevisedEstimate:true}}),/Estimate needs updating/);assert.match(render({summary:{estimateChanges:{state:'changed',requiresUpdate:true}}}),/Estimate needs updating/);});

test('only backend-confirmed customer facing changes show update notice',()=>{assert.doesNotMatch(render({summary:{estimateChanges:{state:'current',requiresUpdate:false}},reconciliation:{requiresRevisedEstimate:true}}),/Estimate needs updating/);assert.match(render({summary:{estimateChanges:{state:'changed',requiresUpdate:true}}}),/Estimate needs updating/);assert.match(render(),/>Print<\/button>/);assert.match(render(),/>Download PDF<\/button>/);});
test('displayed revision response wins over a newer summary response',()=>{const html=render({estimate:{id:'r2',response:{status:'pending'}},projection:{type:'estimate',number:'EST-001',revision:'R1',revisionId:'r1',response:{status:'accepted'},lines:[]}});assert.match(html,/>Accepted</);assert.doesNotMatch(html,/>Awaiting approval</);});
test('an older pending revision never inherits the latest revision approval exemption',()=>{const html=render({summary:{approvalRequired:false},estimate:{id:'r2',response:{status:'not_applicable'}},projection:{type:'estimate',number:'EST-001',revision:'R1',revisionId:'r1',response:{status:'pending'},lines:[]}});assert.doesNotMatch(html,/>No approval required</);assert.match(html,/>Approval unavailable</);});

test('an existing Workorder without documents offers its first Estimate preview', () => {
  const state = { estimate: null, invoice: null, projection: null, previewType: '', canPreviewRevision: false };
  assert.match(render(state), />Review Estimate<\/span><\/button>/);
  assert.doesNotMatch(render(state, { canWrite: false }), />Review Estimate<\/span><\/button>/);
  assert.match(render({ ...state, sourceDirty: true }), /Save changes to update estimate/);
});

test('first and revised Estimate previews use the matching issue action', () => {
  const preview = { type: 'estimate', financialFingerprint: 'server-validated', lines: [] };
  assert.match(render({ estimate: null, projection: preview, previewType: 'estimate' }), />Issue Estimate<\/span><\/button>/);
  assert.match(render({ projection: preview, previewType: 'estimate' }), />Issue revised Estimate<\/span><\/button>/);
});

test('historical invoices show their recorded terminal state in Documents', () => {
  for (const [event, label] of [['voided', 'Voided'], ['superseded', 'Superseded']]) {
    const html = render({
      invoice: { id: 'inv', documentNumber: 'INV-001', response: { status: event } },
      projection: { type: 'invoice', number: 'INV-001', revisionId: 'inv', lines: [] },
    });
    assert.match(html, new RegExp(`class="workorder-document-status">${label}<`));
    assert.doesNotMatch(html, /class="workorder-document-status">Issued</);
    assert.match(html, />Download PDF<\/button>/);
    assert.match(html, />Historical copy</);
    assert.match(html, />Original invoice total</);
    assert.doesNotMatch(html, />Amount due</);
  }
});
