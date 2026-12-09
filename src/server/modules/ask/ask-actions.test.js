import test from 'node:test'; import assert from 'node:assert/strict';
import { deriveReportAction } from './ask-actions.js';
const id='11111111-1111-4111-8111-111111111111'; const loc='22222222-2222-4222-8222-222222222222';
const source={id,conversation_id:'c',status:'complete',result:{type:'report',plan:{metric:'received_quantity',locationIds:[loc],filters:{},period:{from:'2026-11-01',to:'2026-11-30'},timezone:'UTC'},report:{charts:[{points:[{filter:{locationIds:[loc],period:{from:'2026-11-06',to:'2026-11-06'}}}]}]}}};
test('chart action narrows saved report and refresh preserves original plan',()=>{
 assert.deepEqual(deriveReportAction(`report:${id}:0:0`,source,'c').period,{from:'2026-11-06',to:'2026-11-06'});
 assert.deepEqual(deriveReportAction(`refresh:${id}`,source,'c'),source.result.plan);
});
test('actions reject tampering and outside-scope filters',()=>{
 assert.equal(deriveReportAction(`report:${id}:0:9`,source,'c'),null);
 assert.equal(deriveReportAction(`refresh:${id}`,source,'other'),null);
 const outside=structuredClone(source); outside.result.report.charts[0].points[0].filter.locationIds=['33333333-3333-4333-8333-333333333333'];
 assert.equal(deriveReportAction(`report:${id}:0:0`,outside,'c'),null);
});

test('comparison actions select and narrow only the represented cohort', () => {
 const compared=structuredClone(source);
 compared.result.plan.comparisonPeriod={from:'2026-10-01',to:'2026-10-31'};
 compared.result.plan.filters={assetType:'Truck',partFamilyId:'9ad20000-0000-4000-8000-000000000001'};
 const point=compared.result.report.charts[0].points[0];
 point.filter={comparisonSide:'baseline',locationIds:[loc],period:{from:'2026-10-05',to:'2026-10-11'}};
 const derived=deriveReportAction(`report:${id}:0:0`,compared,'c');
 assert.deepEqual(derived.period,point.filter.period);
 assert.deepEqual(derived.filters,compared.result.plan.filters);
 assert.equal(derived.comparisonPeriod,undefined);
 assert.deepEqual(deriveReportAction(`refresh:${id}`,compared,'c'),compared.result.plan);
 point.filter.period={from:'2026-10-05',to:'2026-11-02'};
 assert.equal(deriveReportAction(`report:${id}:0:0`,compared,'c'),null);
 point.filter.period={from:'2026-10-05',to:'2026-10-11'};
 delete point.filter.comparisonSide;
 assert.equal(deriveReportAction(`report:${id}:0:0`,compared,'c'),null);
});
