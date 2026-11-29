import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getPool, closePool } from "../../src/server/db/pool.js";
import {
  createCompanyCatalogPart,
  updateCompanyCatalogPart,
} from "../../src/server/db/repositories/parts-catalog-edit.repo.js";
import {
  createLocalLaborProduct,
  setLocalLaborProductTaxCategory,
} from "../../src/server/db/repositories/local-labor-products.repo.js";
import { seedWorkorderDocumentsFixture } from "./workorder-documents-fixture.js";
import { saveLocationTaxSetup } from "../../src/server/db/repositories/location-tax.repo.js";
import { getCustomerDocumentProfileForScope } from "../../src/server/db/repositories/customer-documents.repo.js";
import { locationTaxAddressHash } from "../../src/server/modules/location-tax/opentaxrate-provider.js";
import { provisionAutomaticTax } from "../../src/server/modules/location-tax/automatic-tax-binding.js";
import { seedInspectionMaintenanceBase } from "./inspection-maintenance-fixture.js";

const enabled = process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION === "1";

function assertDisposableDatabase() {
  const url = new URL(process.env.DATABASE_URL);
  assert.match(url.protocol, /^postgres(?:ql)?:$/);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  assert.match(url.pathname, /^\/inspection_maintenance_test_[a-f0-9]{32}$/);
}

function catalogEdit(part, overrides = {}) {
  return {
    catalogPartId: part.catalogPartId,
    companyIds: [part.companyId],
    actorId: part.actorId,
    expectedVersion: part.version,
    description: part.description,
    partNumber: part.partNumber,
    manufacturer: part.manufacturer,
    category: part.category,
    barcode: part.barcode,
    uomCode: part.uomCode,
    trackingMode: part.trackingMode,
    referenceNumbers: part.referenceNumbers,
    ...overrides,
  };
}

test("saved catalog and legacy labor tax categories persist with tenant-safe CAS and immutable evidence", { skip: !enabled }, async () => {
  assertDisposableDatabase();
  const pool = getPool();
  try {
    const fixture = await seedInspectionMaintenanceBase(pool);
    const suffix = randomUUID().slice(0, 8);
    const automaticClient = await pool.connect();
    try {
      const initialResult = { provider:'opentaxrate',addressHash:`address-${suffix}`,state:'CA',rate:'8.75',
        components:[{name:'CA',rate:'8.75',compound:false}],evidence:{effectiveDate:'2026-11-27'} };
      const initial = await provisionAutomaticTax(automaticClient,{companyId:fixture.companyId,locationId:fixture.locationId,
        actorId:fixture.officeId,result:initialResult,locationName:'Saved tax integration'});
      const refreshedResult = { ...initialResult,evidence:{effectiveDate:'2026-11-28'},
        components:[{compound:false,rate:'8.75',name:'CA'}] };
      const refreshed = await provisionAutomaticTax(automaticClient,{companyId:fixture.companyId,locationId:fixture.locationId,
        actorId:fixture.officeId,result:refreshedResult,currentVersionId:initial.versionId,currentEvidence:initial.evidence,
        locationName:'Saved tax integration'});
      assert.equal(refreshed.versionId,initial.versionId,'JSONB-equivalent fresh evidence reuses the active tax version');
      const profileId=(await automaticClient.query('select profile_id from inventory_tax_profile_versions where id=$1',[initial.versionId])).rows[0].profile_id;
      await automaticClient.query('update inventory_tax_profiles set current_version_id=null where company_id=$1 and id=$2',[fixture.companyId,profileId]);
      const afterArchive = await provisionAutomaticTax(automaticClient,{companyId:fixture.companyId,locationId:fixture.locationId,
        actorId:fixture.officeId,result:refreshedResult,currentVersionId:initial.versionId,currentEvidence:refreshed.evidence,
        locationName:'Saved tax integration'});
      assert.notEqual(afterArchive.versionId,initial.versionId,'an archived version is never reused');
    } finally {
      automaticClient.release();
    }
    const created = await createCompanyCatalogPart({
      companyId: fixture.companyId,
      actorId: fixture.officeId,
      description: "Saved tax integration part",
      partNumber: `TAX-${suffix}`,
      manufacturer: "QA",
      category: "Filter",
      barcode: "",
      uomCode: "ea",
      trackingMode: "quantity",
      taxCategoryCode: "replacement_part",
      referenceNumbers: [],
    });
    assert.equal(created.kind, "created");
    assert.equal(created.part.taxCategoryCode, "replacement_part");

    let part = {
      ...created.part,
      companyId: fixture.companyId,
      actorId: fixture.officeId,
    };
    const classified = await updateCompanyCatalogPart(catalogEdit(part, {
      taxCategoryCode: "shop_supply",
    }));
    assert.equal(classified.kind, "updated");
    assert.equal(classified.part.taxCategoryCode, "shop_supply");

    part = { ...part, ...classified.part };
    const omittedPreserves = await updateCompanyCatalogPart(catalogEdit(part, {
      description: "Saved tax integration part, renamed",
    }));
    assert.equal(omittedPreserves.kind, "updated");
    assert.equal(omittedPreserves.part.taxCategoryCode, "shop_supply");
    assert.equal((await pool.query(
      "select tax_category_code from parts_catalog where company_id=$1 and id=$2",
      [fixture.companyId, part.catalogPartId],
    )).rows[0].tax_category_code, "shop_supply");

    part = { ...part, ...omittedPreserves.part };
    const stale = await updateCompanyCatalogPart(catalogEdit(part, {
      expectedVersion: part.version - 1,
      taxCategoryCode: "fee",
    }));
    assert.equal(stale.kind, "stale");

    await pool.query(
      `insert into odoo_product_mappings(company_id,external_id,catalog_part_id,default_code,display_name)
       values($1,$2,$3,$4,$5)`,
      [fixture.companyId, `odoo-${suffix}`, part.catalogPartId, part.partNumber, part.description],
    );
    const providerTaxEdit = await updateCompanyCatalogPart(catalogEdit(part, {
      taxCategoryCode: "core_charge",
    }));
    assert.equal(providerTaxEdit.kind, "updated");
    assert.equal(providerTaxEdit.part.providerManaged, true);
    assert.equal(providerTaxEdit.part.taxCategoryCode, "core_charge");

    part = { ...part, ...providerTaxEdit.part };
    const providerIdentityEdit = await updateCompanyCatalogPart(catalogEdit(part, {
      partNumber: `${part.partNumber}-changed`,
    }));
    assert.equal(providerIdentityEdit.kind, "provider_managed");
    const foreignTenant = await updateCompanyCatalogPart(catalogEdit(part, {
      companyIds: [fixture.otherCompanyId],
      taxCategoryCode: "fee",
    }));
    assert.equal(foreignTenant.kind, "not_found");

    await assert.rejects(
      pool.query(
        "update parts_catalog set tax_category_code='ordinary_repair_labor' where company_id=$1 and id=$2",
        [fixture.companyId, part.catalogPartId],
      ),
      (error) => error?.code === "23514" && error?.constraint === "parts_catalog_labor_tax_category_tracking_check",
    );
    const catalogEvent = (await pool.query(
      `select before_state,after_state from part_catalog_edit_events
       where company_id=$1 and catalog_part_id=$2 order by version_after desc limit 1`,
      [fixture.companyId, part.catalogPartId],
    )).rows[0];
    assert.equal(catalogEvent.before_state.taxCategoryCode, "shop_supply");
    assert.equal(catalogEvent.after_state.taxCategoryCode, "core_charge");

    const laborCreated = await createLocalLaborProduct({
      companyId: fixture.companyId,
      name: `Saved tax labor ${suffix}`,
      code: `LAB-${suffix}`,
      description: "Disposable integration labor",
      uomCode: "hr",
      taxCategoryCode: "ordinary_repair_labor",
      actorId: fixture.officeId,
    });
    assert.equal(laborCreated.kind, "created");
    assert.equal(laborCreated.product.version, 1);
    assert.equal(laborCreated.product.taxCategoryCode, "ordinary_repair_labor");

    const laborUpdated = await setLocalLaborProductTaxCategory({
      companyId: fixture.companyId,
      locationId: fixture.locationId,
      productId: laborCreated.product.id,
      expectedVersion: 1,
      taxCategoryCode: "fabrication_labor",
      actorId: fixture.officeId,
    });
    assert.equal(laborUpdated.kind, "updated");
    assert.equal(laborUpdated.product.version, 2);
    assert.equal(laborUpdated.product.taxCategoryCode, "fabrication_labor");

    const laborStale = await setLocalLaborProductTaxCategory({
      companyId: fixture.companyId,
      locationId: fixture.locationId,
      productId: laborCreated.product.id,
      expectedVersion: 1,
      taxCategoryCode: "other_review",
      actorId: fixture.officeId,
    });
    assert.equal(laborStale.kind, "stale");
    const laborForeignTenant = await setLocalLaborProductTaxCategory({
      companyId: fixture.otherCompanyId,
      locationId: fixture.locationId,
      productId: laborCreated.product.id,
      expectedVersion: 2,
      taxCategoryCode: "other_review",
      actorId: fixture.otherOfficeId,
    });
    assert.equal(laborForeignTenant.kind, "not_found");

    const laborEvent = (await pool.query(
      `select id,actor_id,version_before,version_after,tax_category_code_before,tax_category_code_after
       from local_labor_product_tax_events where company_id=$1 and labor_product_id=$2`,
      [fixture.companyId, laborCreated.product.id],
    )).rows[0];
    assert.equal(laborEvent.actor_id, fixture.officeId);
    assert.equal(Number(laborEvent.version_before), 1);
    assert.equal(Number(laborEvent.version_after), 2);
    assert.equal(laborEvent.tax_category_code_before, "ordinary_repair_labor");
    assert.equal(laborEvent.tax_category_code_after, "fabrication_labor");
    await assert.rejects(
      pool.query("update local_labor_product_tax_events set tax_category_code_after='other_review' where id=$1", [laborEvent.id]),
      /Labor product tax events are immutable/,
    );
    await assert.rejects(
      pool.query(
        "update local_labor_products set tax_category_code='replacement_part' where company_id=$1 and id=$2",
        [fixture.companyId, laborCreated.product.id],
      ),
      (error) => error?.code === "23514" && error?.constraint === "local_labor_products_tax_category_code_check",
    );
    assert.equal((await pool.query(
      "select tax_category_code,version from local_labor_products where company_id=$1 and id=$2",
      [fixture.companyId, laborCreated.product.id],
    )).rows[0].tax_category_code, "fabrication_labor");
    // Exercise the actual joined profile query, not only the binding mapper.
    const documents = await seedWorkorderDocumentsFixture(pool, fixture);
    const manualBinding = (await pool.query(
      `select version.tax_profile_version_id,location.address
         from customer_document_profile_versions version
         join locations location on location.company_id=version.company_id and location.id=$2
        where version.company_id=$1 and version.id=$3`,
      [fixture.companyId, fixture.locationId, documents.profileVersionId],
    )).rows[0];
    await pool.query(
      `insert into location_tax_setups(location_id,company_id,customer_billing,company_fallback_allowed,version,tax_mode,
         tax_profile_version_id,binding_address,default_transaction_context)
       values($1,$2,true,true,1,'manual',$3,$4,'ordinary_retail_repair')
       on conflict(location_id) do update set tax_mode='manual',tax_profile_version_id=excluded.tax_profile_version_id,
         binding_address=excluded.binding_address,address_changed_at=null,default_transaction_context=excluded.default_transaction_context`,
      [fixture.locationId, fixture.companyId, manualBinding.tax_profile_version_id, manualBinding.address || ''],
    );
    const manualProfile=await getCustomerDocumentProfileForScope({companyId:fixture.companyId,locationId:fixture.locationId});
    assert.equal(manualProfile.manualTax.state,'ready');
    assert.equal(manualProfile.manualTax.defaultTransactionContext,'ordinary_retail_repair');
    assert.ok(manualProfile.manualTax.setupVersion >= 1);
    const address = "13220 Central Ave, Chino, CA 91710";
    const setup = (await pool.query('select version from location_tax_setups where location_id=$1',[fixture.locationId])).rows[0];
    await saveLocationTaxSetup(fixture.locationId,fixture.companyId,{
      expectedVersion:Number(setup?.version || 0), customerBilling:true, mode:'automatic', address,
      defaultTransactionContext:'ordinary_retail_repair', idempotencyKey:randomUUID(),
    },fixture.officeId,{providerResult:{provider:'opentaxrate',state:'CA',rate:'8.75',addressHash:locationTaxAddressHash(address),
      components:[{name:'CA',rate:'8.75',compound:false}],evidence:{effectiveDate:new Date().toISOString().slice(0,10)}}});
    // The preview/apply browser suite owns context authorization; seed its persisted result here.
    await pool.query("update location_tax_setups set default_transaction_context='ordinary_retail_repair' where company_id=$1 and location_id=$2",[fixture.companyId,fixture.locationId]);
    const scopedProfile=await getCustomerDocumentProfileForScope({companyId:fixture.companyId,locationId:fixture.locationId});
    assert.equal(scopedProfile.automaticTax.state,'ready');
    assert.equal(scopedProfile.automaticTax.defaultTransactionContext,'ordinary_retail_repair');
    assert.ok(scopedProfile.automaticTax.setupVersion >= 1);
  } finally {
    await closePool();
  }
});
