import assert from "node:assert/strict";
import test from "node:test";
import { readLockedWorkorderFinancialSource } from "./customer-document-workorder-source.repo.js";

const ids = {
  company: "11111111-1111-4111-8111-111111111111",
  location: "22222222-2222-4222-8222-222222222222",
  workorder: "33333333-3333-4333-8333-333333333333",
};

function client({ priceQuantity = "2.000", uomCode = "hr", snapshotUom = uomCode, laborHours = "1", status = "mechanic_done", missingPartPrice = false, noLaborSnapshot = false } = {}) {
  let call = 0;
  return {
    async query(sql) {
      call += 1;
      if (call === 1) return { rows: [{
        id: ids.workorder, company_id: ids.company, location_id: ids.location,
        status, progress_version: 7, concern: "Repair", work_performed: "Installed",
        form_data: { customerCompanyName: "Customer", laborHours, laborProduct: { productId: "99999999-9999-4999-8999-999999999999", uomCode } }, unit_no: "T-1",
      }] };
      if (call === 2) return { rows: [] };
      if (call === 3) return { rows: [{
        id: "44444444-4444-4444-8444-444444444444", status: "consumed", catalog_part_id: "55555555-5555-4555-8555-555555555555",
        uom_code: "ea", effective_quantity: "2.000", part_number: "P-1", description: "Part",
        price_snapshot_id: missingPartPrice ? null : "66666666-6666-4666-8666-666666666666", selection: "selling_price",
        unit_price: "5.0000", price_quantity: priceQuantity, total_price: "10.0000", currency: "USD",
        selling_policy_version_id: "77777777-7777-4777-8777-777777777777",
        tax_category_code: "replacement_part",
      }] };
      if (call === 4) {
        assert.match(sql, /no_stock_line_id is not null/);
        return { rows: [] };
      }
      assert.match(sql, /workorder_labor_price_snapshots/);
      if (noLaborSnapshot) return { rows: [] };
      return { rows: [{
        id: "88888888-8888-4888-8888-888888888888", labor_product_id: "99999999-9999-4999-8999-999999999999",
        rate_version_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", selection: "selling_price", hours: "1.00",
        unit_price: "100.0000", total_price: "100.0000", currency: "USD", product_name: "Labor",
        uom_code: snapshotUom,
        tax_category_code: "ordinary_repair_labor",
      }] };
    },
  };
}

test("removed labor never projects or fingerprints a historical labor snapshot", async () => {
  const input = { companyId: ids.company, locationId: ids.location, workorderId: ids.workorder };
  for (const laborHours of ["", "0"]) {
    const historical = await readLockedWorkorderFinancialSource(input, client({ laborHours }));
    const absent = await readLockedWorkorderFinancialSource(input, client({ laborHours, noLaborSnapshot: true }));
    assert.equal(historical.labor, null);
    assert.equal(historical.pricingFingerprint, absent.pricingFingerprint);
  }
});

test("missing part prices identify the usage and distinguish closed history from editable workorders", async () => {
  const input = { companyId: ids.company, locationId: ids.location, workorderId: ids.workorder };
  for (const [status, guidance] of [["mechanic_done", /select.*price/i], ["closed", /closed.*historical/i]]) {
    await assert.rejects(readLockedWorkorderFinancialSource(input, client({ status, missingPartPrice: true })), (error) => {
      assert.equal(error.code, "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED");
      assert.match(error.message, /P-1/);
      assert.match(error.message, /44444444-4444-4444-8444-444444444444/);
      assert.match(error.message, guidance);
      return true;
    });
  }
});

test("missing labor and part prices are both identified without accepting incomplete pricing", async () => {
  const input = { companyId: ids.company, locationId: ids.location, workorderId: ids.workorder };
  await assert.rejects(readLockedWorkorderFinancialSource(input, client({ noLaborSnapshot: true, missingPartPrice: true })), (error) => {
    assert.equal(error.code, "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED");
    assert.match(error.message, /Labor/);
    assert.match(error.message, /P-1/);
    return true;
  });
});

test("transaction reader locks one exact Workorder source and fingerprints labor plus canonical usage prices", async () => {
  const source = await readLockedWorkorderFinancialSource({
    companyId: ids.company, locationId: ids.location, workorderId: ids.workorder,
  }, client());
  assert.equal(source.workorder.progressVersion, 7);
  assert.equal(source.parts[0].quantity, "2.000");
  assert.equal(source.labor.hours, "1.00");
  assert.equal(source.labor.taxCategoryCode, "ordinary_repair_labor");
  assert.equal(source.parts[0].taxCategoryCode, "replacement_part");
  assert.match(source.pricingFingerprint, /^[0-9a-f]{64}$/);
});

test("quoted rows carry the immutable estimate tax evidence instead of current catalog tax", async () => {
  const base = client({ laborHours: "0", noLaborSnapshot: true });
  let call = 0;
  const quotedClient = { async query(sql) {
    if (sql.includes("id=any($2::uuid[])")) return { rows: [{
      id: "55555555-5555-4555-8555-555555555555", tracking_mode: "quantity", tax_category_code: "other_review",
    }] };
    call += 1;
    const result = await base.query(sql);
    if (call === 1) result.rows[0].form_data.customerQuote = {
      version: 1,
      revisionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      snapshot: { taxProfileVersionId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", totals: { currency: "USD" }, lines: [{
        id: "part:0", type: "part", description: "Quoted part", quantity: "2", unit: "ea", unitPrice: "5",
        priceBasis: "selling_price", taxCategory: "replacement_part", taxTreatment: "exclusive",
        taxComponents: [{ name: "Issued tax", rate: "10", compound: false }],
        source: { kind: "inventory_part", id: "55555555-5555-4555-8555-555555555555",
          transactionContext: "ordinary_retail_repair", taxSetupVersion: "12", taxPolicyVersion: "issued-policy" },
      }] },
    };
    if (call === 3) result.rows[0].tax_category_code = "other_review";
    return result;
  } };
  const source = await readLockedWorkorderFinancialSource(
    { companyId: ids.company, locationId: ids.location, workorderId: ids.workorder }, quotedClient,
  );
  assert.deepEqual(source.parts[0].frozenTaxEvidence, {
    taxCategory: "replacement_part", taxTreatment: "exclusive",
    taxComponents: [{ name: "Issued tax", rate: "10", compound: false }],
    transactionContext: "ordinary_retail_repair", taxSetupVersion: "12", taxPolicyVersion: "issued-policy",
  });
  assert.equal(source.parts[0].taxCategoryCode, "other_review");
  assert.equal(source.parts[0].trackingMode, "quantity");
  assert.equal(source.quoteTaxProfileVersionId, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
});

test("flat labor source retains immutable unit and rejects stale hourly pricing", async () => {
  const input = { companyId: ids.company, locationId: ids.location, workorderId: ids.workorder };
  const hourly = await readLockedWorkorderFinancialSource(input, client());
  const flat = await readLockedWorkorderFinancialSource(input, client({ uomCode: "ea" }));
  assert.equal(flat.labor.uomCode, "ea");
  assert.notEqual(flat.pricingFingerprint, hourly.pricingFingerprint);
  await assert.rejects(readLockedWorkorderFinancialSource(input, client({ uomCode: "ea", snapshotUom: "hr" })), (error) => error.code === "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED");
});

test("transaction reader rejects a price snapshot whose quantity is stale for its usage", async () => {
  await assert.rejects(
    readLockedWorkorderFinancialSource({ companyId: ids.company, locationId: ids.location, workorderId: ids.workorder }, client({ priceQuantity: "1.000" })),
    (error) => error.code === "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED",
  );
});

test("removed no-stock lines retain audit snapshots without reappearing in customer documents", async () => {
  let call = 0;
  const historicalClient = {
    async query() {
      call += 1;
      if (call === 1) return { rows: [{
        id: ids.workorder, company_id: ids.company, location_id: ids.location,
        status: "mechanic_done", progress_version: 8, concern: "Service", work_performed: "Complete",
        form_data: { customerCompanyName: "Customer", laborHours: "", parts: [] }, unit_no: "T-1",
      }] };
      if (call === 2 || call === 3 || call === 5) return { rows: [] };
      return { rows: [{
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        no_stock_line_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        catalog_part_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        uom_code: "hr", quantity: "1.5", selection: "selling_price",
        unit_price: "100.0000", total_price: "150.0000", currency: "USD",
        part_number: "REMOVED-SERVICE", description: "Removed service",
      }] };
    },
  };
  const source = await readLockedWorkorderFinancialSource({
    companyId: ids.company, locationId: ids.location, workorderId: ids.workorder,
  }, historicalClient);
  assert.deepEqual(source.parts, []);
});


test("every current no-stock line requires its own exact snapshot", async () => {
  const lineId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const catalogId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  for (const snapshot of [null, { quantity: "1" }, { quantity: "2", uom_code: "hr" }]) {
    const base = client();
    let call = 0;
    const scopedClient = { async query(sql) {
      const result = await base.query(sql);
      call += 1;
      if (call === 1) result.rows[0].form_data.parts = [{ noStockLineId: lineId, catalogPartId: catalogId, qty: "2", uomCode: "ea", partNo: "SERVICE" }];
      if (call === 4 && snapshot) result.rows = [{ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", no_stock_line_id: lineId, catalog_part_id: catalogId, uom_code: "ea", selection: "selling_price", unit_price: "5", total_price: "10", currency: "USD", part_number: "SERVICE", ...snapshot }];
      return result;
    } };
    await assert.rejects(readLockedWorkorderFinancialSource({ companyId: ids.company, locationId: ids.location, workorderId: ids.workorder }, scopedClient), error => {
      assert.equal(error.code, "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED");
      assert.ok(error.message.includes(lineId));
      return true;
    });
  }
});
