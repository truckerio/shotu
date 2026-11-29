import test from 'node:test';
import assert from 'node:assert/strict';
import { projectLoadedProtectedWorkorderDetail } from './workorder-module-runtime.service.js';
const detail={workorder:{id:'job',companyId:'company',locationId:'shop',formData:{quotationVersion:1,laborHours:'2',laborProduct:{productId:'labor',uomCode:'hr'},parts:[]}}};
const decisions={parts:{access:'read'},diagnosisRepair:{access:'read'}};
const summary={status:'complete',basis:'estimated',currency:'USD',partsTotal:'0.0000',laborTotal:'500.1900',grandTotal:'500.1900',missingCount:0,rowCount:4};
function dependencies(){return {listInstalledParts:async()=>[],listAggregateUsages:async()=>[],readLaborPricing:async()=>({laborPrice:null,currentLaborRates:{}}),readQuotation:async()=>quote};}
test('financial staff receive the original estimated summary without private quotation evidence',async()=>{
 const result=await projectLoadedProtectedWorkorderDetail(detail,decisions,{viewerRole:'office',canReadCustomerFinancials:true},dependencies());
 assert.deepEqual(result.workorderPricing,summary);assert.equal(Object.hasOwn(result.workorder.formData,'customerQuote'),false);
});
test('mechanic detail never reads or projects the quotation summary',async()=>{
 const deps=dependencies();deps.readQuotation=async()=>assert.fail('financial quote lookup must not run for mechanic');
 const result=await projectLoadedProtectedWorkorderDetail(detail,decisions,{viewerRole:'mechanic'},deps);
 assert.equal(result.workorderPricing,undefined);
});

const revisionId = "11111111-1111-4111-8111-111111111111";
const laborProductId = "22222222-2222-4222-8222-222222222222";
const catalogPartId = "33333333-3333-4333-8333-333333333333";
const hourlyPartId = "44444444-4444-4444-8444-444444444444";
const quote = {
  version: 1,
  revisionId,
  authorization: "PRIVATE-AUTHORIZATION",
  plannedParts: [{ receiptLineId: "PRIVATE-RECEIPT" }],
  snapshot: {
    customer: { address: "PRIVATE-CUSTOMER" },
    totals: { currency: "USD" },
    lines: [
      { id: "labor", type: "labor", quantity: "2", unit: "hr", unitPrice: "50", gross: "100",
        source: { kind: "labor_rate", id: laborProductId, priceVersionId: "PRIVATE-VERSION" } },
      { id: "first", type: "labor", quantity: "1.5", unit: "hr", unitPrice: "100.1234", gross: "150.19",
        source: { kind: "inventory_part", id: hourlyPartId } },
      { id: "second", type: "labor", quantity: "2", unit: "hr", unitPrice: "125", gross: "250",
        source: { kind: "inventory_part", id: hourlyPartId } },
      { id: "part:0", type: "part", quantity: "2", unit: "ea", unitPrice: "0", gross: "0",
        description: "PRIVATE-NOTE", source: { kind: "inventory_part", id: catalogPartId } },
    ],
  },
};
const quotedPrices = {
  revisionId,
  currency: "USD",
  lines: [
    { lineId: "labor", type: "labor", laborProductId, quantity: "2", unit: "hr", unitPrice: "50" },
    { lineId: "first", type: "labor", catalogPartId: hourlyPartId, quantity: "1.5", unit: "hr", unitPrice: "100.1234" },
    { lineId: "second", type: "labor", catalogPartId: hourlyPartId, quantity: "2", unit: "hr", unitPrice: "125" },
    { lineId: "part:0", type: "part", catalogPartId, quantity: "2", unit: "ea", unitPrice: "0" },
  ],
};

test("a readable Parts module exposes only frozen Estimate line identities, quantities and rates", async () => {
  for (const viewerRole of ["office", "admin"]) {
    const result = await projectLoadedProtectedWorkorderDetail(detail, { parts: { access: "read" } },
      { viewerRole, canReadCustomerFinancials: true }, {
        ...dependencies(),
        readQuotation: async (scope) => {
          assert.deepEqual(scope, { companyId: "company", locationId: "shop", workorderId: "job" });
          return quote;
        },
      });
    assert.deepEqual(result.quotedPrices, quotedPrices);
    assert.deepEqual(result.workorder.quotedPrices, quotedPrices);
    assert.deepEqual(result.modules.parts.data.quotedPrices, quotedPrices);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE-|customerQuote/);
  }
});

test("the Parts module denies quote rates for restricted readers or hidden Parts", async () => {
  const injected = { ...detail, quotedPrices, workorder: {
    ...detail.workorder, quotedPrices, formData: { ...detail.workorder.formData, customerQuote: quote },
  } };
  for (const [options, parts] of [
    [{ viewerRole: "office", canReadCustomerFinancials: false }, { access: "read" }],
    [{ viewerRole: "mechanic", canReadCustomerFinancials: true }, { access: "read" }],
    [{ viewerRole: "surveillance", canReadCustomerFinancials: true }, { access: "read" }],
    [{ viewerRole: "admin", canReadCustomerFinancials: true }, { access: "hidden" }],
  ]) {
    const result = await projectLoadedProtectedWorkorderDetail(injected, { parts }, options, {
      ...dependencies(), readQuotation: async () => assert.fail("quote read is outside the viewer's scope"),
    });
    assert.doesNotMatch(JSON.stringify(result), /quotedPrices|PRIVATE-|customerQuote/);
  }
});

test("an ordinary Workorder omits frozen prices while a quoted job without usable rates declares them unavailable", async () => {
  const access = { viewerRole: "office", canReadCustomerFinancials: true };
  const parts = { parts: { access: "read" } };
  const regular = { workorder: { ...detail.workorder, formData: { parts: [] } } };
  const result = await projectLoadedProtectedWorkorderDetail(regular, parts, access, {
    ...dependencies(), readQuotation: async () => assert.fail("ordinary Workorders have no frozen quote"),
  });
  assert.equal(result.quotedPrices, undefined);
  for (const source of [null, ...[
    [...quote.snapshot.lines, quote.snapshot.lines[0]],
    [{ ...quote.snapshot.lines[0], unitPrice: { private: "PRIVATE-OBJECT" } }],
    [{ ...quote.snapshot.lines[0], source: { kind: "unexpected", id: laborProductId } }],
  ].map((lines) => ({ ...quote, snapshot: { ...quote.snapshot, lines } }))]) {
    const invalid = await projectLoadedProtectedWorkorderDetail(detail, parts, access, {
      ...dependencies(), readQuotation: async () => source,
    });
    assert.deepEqual(invalid.quotedPrices, { status: "unavailable" });
    assert.deepEqual(invalid.workorder.quotedPrices, invalid.quotedPrices);
    assert.deepEqual(invalid.modules.parts.data.quotedPrices, invalid.quotedPrices);
    assert.doesNotMatch(JSON.stringify(invalid), /quotationVersion|PRIVATE-|customerQuote/);
  }
});
