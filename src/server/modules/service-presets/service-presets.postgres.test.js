import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { closePool, query } from "../../db/pool.js";
import { handleServicePresetsApi } from "../../routes/service-presets.routes.js";

const enabled = process.env.RUN_SERVICE_PRESETS_POSTGRES === "1";
after(async () => { if (enabled) await closePool(); });

test("PostgreSQL keeps published service presets scoped, immutable and independent of stock", { skip: !enabled }, async () => {
  const url = new URL(process.env.DATABASE_URL);
  assert.match(url.hostname, /^(127\.0\.0\.1|localhost)$/);
  assert.match(url.pathname, /^\/service_presets_test_[a-z0-9_]+$/);

  const companyId = randomUUID();
  const foreignCompanyId = randomUUID();
  const locationId = randomUUID();
  const secondLocationId = randomUUID();
  const foreignLocationId = randomUUID();
  const actorId = randomUUID();
  const catalogPartId = randomUUID();
  const foreignPartId = randomUUID();
  const laborProductId = randomUUID();
  const presetLineId = randomUUID();
  const slug = `service-preset-${companyId}`;
  await query("insert into user_profiles(id, display_name) values ($1,'Service preset test')", [actorId]);
  await query("insert into companies(id, slug, name) values ($1,$3,'Preset shop'),($2,$4,'Other shop')",
    [companyId, foreignCompanyId, slug, `${slug}-other`]);
  await query("insert into locations(id, company_id, name) values ($1,$3,'Shop'),($2,$3,'Second shop'),($4,$5,'Foreign shop')",
    [locationId, secondLocationId, companyId, foreignLocationId, foreignCompanyId]);
  await query(`insert into parts_catalog
    (id, company_id, normalized_part_number, part_number, uom_code, tracking_mode, repair_template)
    values ($1,$3,'p1','P1','gal','measured_bulk','Install the part.'),($2,$4,'p2','P2','gal','measured_bulk','')`,
  [catalogPartId, foreignPartId, companyId, foreignCompanyId]);
  await query(`insert into local_labor_products (id,company_id,name,normalized_name,code,normalized_code,uom_code)
    values ($1,$2,'Service labor','service labor','SERVICE','service','hr')`, [laborProductId, companyId]);

  const admin = {
    actor: { id: actorId, role: "admin" }, sessionMode: "standard", companyIds: new Set([companyId]),
    companyRoles: new Map([[companyId, "admin"]]), locationIds: new Set([locationId, secondLocationId]),
  };
  const office = {
    ...admin, companyRoles: new Map([[companyId, "office"]]), locationIds: new Set([locationId]),
  };
  const adminPath = "/api/admin/service-presets";
  const publicPath = "/api/service-presets";
  async function call(method, path, body, requestContext = admin) {
    let response;
    const handled = await handleServicePresetsApi({ method }, {}, new URL(path, "http://localhost"), {
      requestContext, readBody: async () => body, sendJson: (_res, status, data) => { response = { status, data }; },
    });
    assert.equal(handled, true);
    assert.ok(response);
    return response.data;
  }
  const definition = {
    schemaVersion: 1, label: "Engine service", instructions: "Inspect the engine.", unitType: "Truck",
    locationId, variant: "Engine A", labor: { productId: laborProductId, quantity: 1.25 },
    parts: [{ id: presetLineId, catalogPartId, quantity: 2.5, uomCode: "gal" }],
  };
  const publishedPath = `${publicPath}?locationId=${locationId}&unitType=Truck`;
  const command = (version) => ({ companyId, expectedVersion: version.optimisticVersion });
  const details = (version) => `${adminPath}/${version.id}`;
  const resolve = (version) => call("POST", `${publicPath}/${version.id}/resolve`,
    { locationId, unitType: "Truck", variant: "engine a" }, office);
  const list = async () => (await call("GET", publishedPath, null, office)).items;

  const { version: draft } = await call("POST", adminPath, { companyId, definition });
  assert.deepEqual(await list(), []);
  await assert.rejects(resolve(draft), { statusCode: 404 });
  await assert.rejects(call("POST", adminPath, { companyId, definition }), { code: "SERVICE_PRESET_DUPLICATE" });
  await assert.rejects(call("POST", details(draft) + "/publish", {
    ...command(draft), definition: { ...definition, parts: [{ ...definition.parts[0], catalogPartId: foreignPartId }] },
  }), { code: "SERVICE_PRESET_CATALOG_CHANGED" });

  const { version: published } = await call("POST", details(draft) + "/publish", command(draft));
  assert.equal((await list())[0].id, published.id);
  assert.deepEqual(await call("GET", `${publicPath}?locationId=${secondLocationId}`), { items: [] });
  await assert.rejects(call("GET", `${publicPath}?locationId=${secondLocationId}`, null, office), { statusCode: 403 });
  await assert.rejects(call("GET", `${publicPath}?locationId=${foreignLocationId}`), { statusCode: 404 });
  assert.deepEqual(await call("GET", `${publishedPath}&variant=Engine%20B`, null, office), { items: [] });
  assert.deepEqual(await call("GET", `${publishedPath.replace("Truck", "Trailer")}`, null, office), { items: [] });
  const resolved = await resolve(published);
  assert.equal(resolved.labor.product.productId, laborProductId);
  assert.deepEqual(resolved.parts, [{
    presetLineId, catalogPartId, partNo: "P1", qty: 2.5, uomCode: "gal",
    trackingMode: "measured_bulk", repairOrder: "Install the part.",
  }]);
  assert.equal((await query("select count(*) from inventory_items where company_id = $1", [companyId])).rows[0].count, "0");

  const revisions = await Promise.all([
    call("POST", details(published) + "/revisions", command(published)),
    call("POST", details(published) + "/revisions", command(published)),
  ]);
  const revision = revisions[0].version;
  assert.equal(revision.id, revisions[1].version.id, "simultaneous revision retries create one draft");
  const { version: saved } = await call("PATCH", details(revision), {
    ...command(revision), definition: { ...definition, instructions: "Inspect the revised engine procedure." },
  });
  await assert.rejects(call("PATCH", details(revision), { ...command(revision), definition }), { statusCode: 409 });
  assert.equal((await resolve(published)).instructions, definition.instructions);
  const { items: adminItems } = await call("GET", `${adminPath}?companyId=${companyId}`);
  assert.deepEqual(adminItems.map((item) => item.state), ["draft", "published"]);
  assert.deepEqual(adminItems[0].catalogLabels, {
    labor: { productId: laborProductId, code: "SERVICE", name: "Service labor", uomCode: "hr" },
    parts: [{ id: presetLineId, partNumber: "P1" }],
  });

  const { version: replacement } = await call("POST", details(saved) + "/publish", command(saved));
  assert.equal((await list())[0].id, replacement.id);
  await assert.rejects(resolve(published), { statusCode: 404 });
  assert.equal((await resolve(replacement)).instructions, saved.definition.instructions);
  let old = (await query("select state, definition from template_versions where id = $1", [published.id])).rows[0];
  assert.equal(old.state, "archived");
  assert.deepEqual(old.definition, definition);

  await query("update units_of_measure set active = false where code = 'gal'");
  await assert.rejects(resolve(replacement), { code: "SERVICE_PRESET_CATALOG_CHANGED" });
  await query("update units_of_measure set active = true where code = 'gal'");
  await query("update local_labor_products set active = false where id = $1", [laborProductId]);
  await assert.rejects(resolve(replacement), { code: "SERVICE_PRESET_CATALOG_CHANGED" });

  await call("POST", details(replacement) + "/archive", command(replacement));
  assert.deepEqual(await list(), []);
  assert.deepEqual((await call("GET", `${adminPath}?companyId=${companyId}`)).items.map((item) => item.state), ["archived"]);
  const { rows: events } = await query("select event_type from template_audit_events where company_id=$1", [companyId]);
  assert.deepEqual(events.map((row) => row.event_type).sort(),
    ["archived", "draft_created", "draft_saved", "published", "published", "revision_created", "superseded"]);
});
