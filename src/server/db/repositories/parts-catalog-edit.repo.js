import { listPartCompatibility, savePartCompatibility } from "./part-compatibility.repo.js";
import { getPool } from "../pool.js";
import { normalizePartNumber } from "../../modules/parts/part.constants.js";

function preferredUom(row) { return row.inventory_display_uom_code || row.uom_code; }
export function nextProductTaxCategoryCode(current, requested) {
  return requested === undefined ? current || null : requested;
}

function state(row, references) {
  return { description: row.description, partNumber: row.part_number, manufacturer: row.manufacturer,
    category: row.category, barcode: row.barcode, uomCode: preferredUom(row), trackingMode: row.tracking_mode,
    taxCategoryCode: row.tax_category_code || null, referenceNumbers: references };
}

function editableFields(providerManaged, uomLocked) {
  if (providerManaged) return ["description", "manufacturer", "uomCode", "trackingMode", "taxCategoryCode", "referenceNumbers"];
  return ["description", "partNumber", "manufacturer", "category", "barcode", "uomCode", "trackingMode", "taxCategoryCode", "referenceNumbers"];
}

export async function lockCompanyPartIdentity(client, companyId) {
  await client.query("select pg_advisory_xact_lock(hashtext($1))", [`part-catalog-identities:${companyId}`]);
}

export async function assertPrimaryPartIdentityAvailable(client, companyId, normalizedPartNumber) {
  await lockCompanyPartIdentity(client, companyId);
  const conflict = await client.query(
    "select 1 from part_reference_numbers where company_id=$1 and normalized_reference_number=$2 limit 1",
    [companyId, normalizedPartNumber],
  );
  if (conflict.rows[0]) {
    const error = new Error("Part number conflicts with an existing reference number.");
    error.code = "PART_CATALOG_IDENTITY_CONFLICT";
    throw error;
  }
}

// Number-only inputs may reuse a legacy match only when it resolves to one catalog row.
export async function findUnambiguousCatalogPart(client, companyId, normalizedPartNumber, manufacturer = "") {
  await lockCompanyPartIdentity(client, companyId);
  const matches = await client.query(
    `select * from parts_catalog where company_id=$1 and normalized_part_number=$2
       and (btrim($3)='' or btrim(manufacturer)='' or lower(btrim(manufacturer))=lower(btrim($3)))
     order by id limit 2 for update`,
    [companyId, normalizedPartNumber, manufacturer],
  );
  if (matches.rows.length > 1) {
    const error = new Error("Multiple manufacturers use this part number. Select the exact catalog part.");
    error.code = "PART_CATALOG_IDENTITY_CONFLICT";
    throw error;
  }
  return matches.rows[0] || null;
}

export async function createCompanyCatalogPart({ companyId, actorId, description, partNumber, manufacturer, category, barcode, uomCode, trackingMode, taxCategoryCode = null, referenceNumbers }) {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    await lockCompanyPartIdentity(client, companyId);
    const normalizedPartNumber = normalizePartNumber(partNumber);
    const normalizedReferences = referenceNumbers.map(normalizePartNumber);
    const identities = [normalizedPartNumber, ...normalizedReferences];
    const normalizedBarcode = normalizePartNumber(barcode);
    const conflict = await client.query(
      `select 1 from parts_catalog c where c.company_id=$1 and (c.normalized_part_number=any($5::text[])
         or (c.normalized_part_number=($2::text[])[1] and
           (btrim(c.manufacturer)='' or btrim($6)='' or lower(btrim(c.manufacturer))=lower(btrim($6)))))
       union all select 1 from part_reference_numbers r where r.company_id=$1 and r.normalized_reference_number=any($2::text[])
       union all select 1 from parts_catalog c where c.company_id=$1 and lower(c.barcode)=lower($3) and $3<>''
       union all select 1 from odoo_product_mappings m where m.company_id=$1 and ((upper(regexp_replace(coalesce(m.default_code,''),'[^A-Za-z0-9]','','g'))=any($5::text[])
         or (upper(regexp_replace(coalesce(m.default_code,''),'[^A-Za-z0-9]','','g'))=($2::text[])[1]
           and not exists (
             select 1 from parts_catalog mapped
             where mapped.company_id=m.company_id and mapped.id=m.catalog_part_id
               and btrim(mapped.manufacturer)<>'' and btrim($6)<>''
               and lower(btrim(mapped.manufacturer))<>lower(btrim($6))
           ))) or upper(regexp_replace(coalesce(m.barcode,''),'[^A-Za-z0-9]','','g'))=any($2::text[]) or (lower(m.barcode)=lower($3) and $3<>''))
       union all select 1 from parts_catalog c where c.company_id=$1 and c.normalized_part_number=$4 and $4<>''
       union all select 1 from part_reference_numbers r where r.company_id=$1 and r.normalized_reference_number=$4 and $4<>'' limit 1`,
      [companyId, identities, barcode, normalizedBarcode, normalizedReferences, manufacturer],
    );
    if (conflict.rows[0]) { await client.query("rollback"); return { kind: "identity_conflict" }; }
    const inserted = await client.query(
      `insert into parts_catalog(company_id,normalized_part_number,part_number,description,manufacturer,category,barcode,uom_code,tracking_mode,tax_category_code,source_provider,created_by,updated_at)
       select $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'local',$11,now()
       where exists(select 1 from units_of_measure where code=$8 and active=true)
       returning *`,
      [companyId, normalizedPartNumber, partNumber, description, manufacturer, category, barcode, uomCode, trackingMode, taxCategoryCode, actorId],
    );
    const row = inserted.rows[0];
    if (!row) { await client.query("rollback"); return { kind: "uom_invalid" }; }
    if (referenceNumbers.length) await client.query(
      `insert into part_reference_numbers(company_id,catalog_part_id,reference_number,normalized_reference_number)
       select $1,$2,input.reference,input.normalized from unnest($3::text[],$4::text[]) input(reference,normalized)`,
      [companyId, row.id, referenceNumbers, normalizedReferences],
    );
    await client.query("commit");
    return { kind: "created", part: {
      id: row.id, catalogPartId: row.id, partNumber: row.part_number, normalizedPartNumber: row.normalized_part_number,
      description: row.description, manufacturer: row.manufacturer, category: row.category, barcode: row.barcode,
      uomCode: row.uom_code, canonicalUomCode: row.uom_code, trackingMode: row.tracking_mode, taxCategoryCode: row.tax_category_code || null,
      version: Number(row.version || 1), providerManaged: false,
      referenceNumbers, editableFields: ["description", "partNumber", "manufacturer", "category", "barcode", "uomCode", "trackingMode", "taxCategoryCode", "referenceNumbers"],
    } };
  } catch (error) {
    await client.query("rollback").catch(() => {});
    if (error?.constraint === "parts_catalog_time_requires_no_stock") return { kind: "tracking_uom_conflict" };
    if (error?.code === "23505") return { kind: "identity_conflict" };
    throw error;
  } finally { client.release(); }
}

export async function updateCompanyCatalogPart({ catalogPartId, companyIds, actorId, expectedVersion, description, partNumber, manufacturer, category, barcode, uomCode, trackingMode, taxCategoryCode, referenceNumbers, compatibilityKeys, compatibilityBaseKeys }) {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const scoped = await client.query("select company_id from parts_catalog where id=$1 and company_id=any($2::uuid[]) limit 1", [catalogPartId, companyIds]);
    if (!scoped.rows[0]) { await client.query("rollback"); return { kind: "not_found" }; }
    await lockCompanyPartIdentity(client, scoped.rows[0].company_id);
    const selected = await client.query(
      `select catalog.*,
              exists (select 1 from odoo_product_mappings mapping where mapping.company_id = catalog.company_id and mapping.catalog_part_id = catalog.id) as provider_managed,
              coalesce((select mapping.display_name from odoo_product_mappings mapping
                where mapping.company_id = catalog.company_id and mapping.catalog_part_id = catalog.id
                order by mapping.active desc, mapping.updated_at desc, mapping.external_id limit 1), '') as odoo_name
       from parts_catalog catalog where catalog.id = $1 and catalog.company_id = any($2::uuid[]) limit 1 for update`,
      [catalogPartId, companyIds],
    );
    const current = selected.rows[0];
    if (!current) { await client.query("rollback"); return { kind: "not_found" }; }
    if (Number(current.version) !== Number(expectedVersion)) { await client.query("rollback"); return { kind: "stale" }; }
    if (current.provider_managed && (partNumber !== current.part_number || category !== current.category || barcode !== current.barcode)) {
      await client.query("rollback"); return { kind: "provider_managed" };
    }
    const nextTrackingMode = trackingMode ?? current.tracking_mode;
    const nextTaxCategoryCode = nextProductTaxCategoryCode(current.tax_category_code, taxCategoryCode);
    if (current.tracking_mode !== nextTrackingMode) {
      const history = await client.query(
        `select
           (exists(select 1 from inventory_items item where item.company_id=$1 and item.catalog_part_id=$2)
            or exists(select 1 from local_inventory_receipt_lines line where line.company_id=$1 and line.catalog_part_id=$2)
            or exists(select 1 from inventory_receipt_lines line where line.company_id=$1 and line.catalog_part_id=$2)
            or exists(select 1 from inventory_stock_movements movement where movement.company_id=$1 and movement.catalog_part_id=$2)
            or exists(select 1 from inventory_serialization_batches batch where batch.company_id=$1 and batch.catalog_part_id=$2)
            or exists(select 1 from inventory_count_import_lines line where line.company_id=$1 and line.catalog_part_id=$2)
            or exists(select 1 from inventory_position_balances balance where balance.company_id=$1 and balance.catalog_part_id=$2)
            or exists(select 1 from inventory_position_movements movement where movement.company_id=$1 and movement.catalog_part_id=$2)
            or exists(select 1 from inventory_stocking_policies policy where policy.company_id=$1 and policy.catalog_part_id=$2)) as has_activity,
           exists(select 1 from inventory_serialized_units unit join inventory_receipt_lines line on line.company_id=unit.company_id and line.id=unit.receipt_line_id where unit.company_id=$1 and line.catalog_part_id=$2) as has_serial_history`,
        [current.company_id, catalogPartId],
      );
      if (nextTrackingMode !== "serialized" && history.rows[0]?.has_serial_history) { await client.query("rollback"); return { kind: "tracking_history_conflict" }; }
      if (history.rows[0]?.has_activity) { await client.query("rollback"); return { kind: "tracking_locked" }; }
    }
    const displayOnlyUom = current.uom_locked_at !== null;
    let canonicalUomCode = uomCode;
    let displayUomCode = null;
    if (displayOnlyUom) {
      const equivalent = await client.query(
        `select 1 from units_of_measure canonical
         join units_of_measure preferred on preferred.code = $2 and preferred.active
         where canonical.code = $1 and canonical.active
           and (preferred.code = canonical.code or (
             canonical.reference_code is not null
             and canonical.conversion_factor is not null
             and preferred.reference_code = canonical.reference_code
             and preferred.conversion_factor = canonical.conversion_factor
             and preferred.decimal_scale = canonical.decimal_scale
           )) limit 1`,
        [current.uom_code, uomCode],
      );
      if (!equivalent.rows[0]) { await client.query("rollback"); return { kind: "uom_incompatible" }; }
      canonicalUomCode = current.uom_code;
      displayUomCode = uomCode === current.uom_code ? null : uomCode;
    }
    const normalizedPartNumber = normalizePartNumber(partNumber);
    const normalizedReferences = referenceNumbers.map(normalizePartNumber);
    const identities = [normalizedPartNumber, ...normalizedReferences];
    const normalizedBarcode = normalizePartNumber(barcode);
    if (new Set(identities).size !== identities.length) { await client.query("rollback"); return { kind: "identity_conflict" }; }
    const conflict = await client.query(
      `select 1 from parts_catalog c where c.company_id = $1 and c.id <> $2 and (c.normalized_part_number=any($6::text[])
         or (c.normalized_part_number=($3::text[])[1] and
           (btrim(c.manufacturer)='' or btrim($7)='' or lower(btrim(c.manufacturer))=lower(btrim($7)))))
       union all select 1 from part_reference_numbers r where r.company_id = $1 and r.catalog_part_id <> $2 and r.normalized_reference_number = any($3::text[])
       union all select 1 from parts_catalog c where c.company_id = $1 and c.id <> $2 and upper(regexp_replace(coalesce(c.barcode, ''), '[^A-Za-z0-9]', '', 'g')) = any($3::text[])
       union all select 1 from odoo_product_mappings m where m.company_id = $1 and m.catalog_part_id <> $2 and ((upper(regexp_replace(coalesce(m.default_code,''),'[^A-Za-z0-9]','','g'))=any($6::text[])
         or (upper(regexp_replace(coalesce(m.default_code,''),'[^A-Za-z0-9]','','g'))=($3::text[])[1]
           and not exists (
             select 1 from parts_catalog mapped
             where mapped.company_id=m.company_id and mapped.id=m.catalog_part_id
               and btrim(mapped.manufacturer)<>'' and btrim($7)<>''
               and lower(btrim(mapped.manufacturer))<>lower(btrim($7))
           ))) or upper(regexp_replace(coalesce(m.barcode, ''), '[^A-Za-z0-9]', '', 'g')) = any($3::text[]))
       union all select 1 from parts_catalog c where c.company_id = $1 and c.id <> $2 and lower(c.barcode) = lower($4) and $4 <> ''
       union all select 1 from odoo_product_mappings m where m.company_id = $1 and m.catalog_part_id <> $2 and lower(m.barcode) = lower($4) and $4 <> ''
       union all select 1 from parts_catalog c where c.company_id = $1 and c.id <> $2 and c.normalized_part_number = $5 and $5 <> ''
       union all select 1 from part_reference_numbers r where r.company_id = $1 and r.catalog_part_id <> $2 and r.normalized_reference_number = $5 and $5 <> '' limit 1`,
      [current.company_id, catalogPartId, identities, barcode, normalizedBarcode, normalizedReferences, manufacturer],
    );
    if (conflict.rows[0]) { await client.query("rollback"); return { kind: "identity_conflict" }; }
    const oldRefs = await client.query("select reference_number from part_reference_numbers where company_id=$1 and catalog_part_id=$2 order by lower(reference_number), id", [current.company_id, catalogPartId]);
    const before = state(current, oldRefs.rows.map((row) => row.reference_number));
    const beforeCompatibility = await listPartCompatibility(client, current.company_id, catalogPartId);
    const updated = await client.query(
      `update parts_catalog set normalized_part_number=$3, part_number=$4, description=$5, manufacturer=$6, category=$7, barcode=$8, uom_code=$9, inventory_display_uom_code=$10, tracking_mode=$11, tax_category_code=$12, version=version+1, updated_at=now()
       where company_id=$1 and id=$2 returning *`,
      [current.company_id, catalogPartId, normalizedPartNumber, partNumber, description, manufacturer, category, barcode, canonicalUomCode, displayUomCode, nextTrackingMode, nextTaxCategoryCode],
    );
    await client.query("delete from part_reference_numbers where company_id=$1 and catalog_part_id=$2", [current.company_id, catalogPartId]);
    if (referenceNumbers.length) await client.query(
      `insert into part_reference_numbers(company_id,catalog_part_id,reference_number,normalized_reference_number)
       select $1,$2,input.reference,input.normalized from unnest($3::text[],$4::text[]) input(reference,normalized)`,
      [current.company_id, catalogPartId, referenceNumbers, normalizedReferences],
    );
    if (current.provider_managed) {
      await client.query(
        `update inventory_items set description=$3, manufacturer=$4, updated_at=now()
         where company_id=$1 and catalog_part_id=$2
           and source_provider <> 'odoo_legacy_reference' and external_id <> 'legacy:' || id::text`,
        [current.company_id, catalogPartId, description, manufacturer],
      );
    } else {
      await client.query(
        `update inventory_items set normalized_part_number=$3, part_number=$4, description=$5, manufacturer=$6, updated_at=now()
         where company_id=$1 and catalog_part_id=$2
           and source_provider <> 'odoo_legacy_reference' and external_id <> 'legacy:' || id::text`,
        [current.company_id, catalogPartId, normalizedPartNumber, partNumber, description, manufacturer],
      );
    }
    const row = updated.rows[0];
    if (compatibilityKeys !== undefined) {
      if (compatibilityBaseKeys && (compatibilityBaseKeys.length !== beforeCompatibility.length
        || beforeCompatibility.some(({ id }) => !compatibilityBaseKeys.includes(id)))) {
        await client.query("rollback");
        return { kind: "stale" };
      }
      if (beforeCompatibility.length && (row.normalized_part_number !== current.normalized_part_number
        || (current.manufacturer_part_identity_id && row.manufacturer_part_identity_id !== current.manufacturer_part_identity_id))) {
        await client.query("rollback");
        return { kind: "compatibility_identity_changed" };
      }
      const valid = await savePartCompatibility(client, {
        companyId: row.company_id, catalogPartId, keys: compatibilityKeys, actorId,
        current: beforeCompatibility,
        allowReconfirmation: compatibilityBaseKeys !== undefined,
      });
      if (!valid) { await client.query("rollback"); return { kind: "invalid_compatibility" }; }
    }
    const compatibility = await listPartCompatibility(client, row.company_id, catalogPartId);
    before.compatibility = beforeCompatibility;
    const after = { ...state(row, referenceNumbers), compatibility };
    await client.query(
      `insert into part_catalog_edit_events(company_id,catalog_part_id,actor_id,version_before,version_after,before_state,after_state)
       values($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)`,
      [current.company_id, catalogPartId, actorId, current.version, row.version, JSON.stringify(before), JSON.stringify(after)],
    );
    await client.query("commit");
    return { kind: "updated", part: { catalogPartId: row.id, partNumber: row.part_number, description: row.description, odooName: current.odoo_name || "", manufacturer: row.manufacturer, category: row.category, barcode: row.barcode, uomCode: preferredUom(row), canonicalUomCode: row.uom_code, trackingMode: row.tracking_mode, taxCategoryCode: row.tax_category_code || null, uomLocked: row.uom_locked_at !== null, version: Number(row.version), providerManaged: current.provider_managed === true, referenceNumbers, compatibility, editableFields: editableFields(current.provider_managed, row.uom_locked_at !== null) } };
  } catch (error) {
    await client.query("rollback").catch(() => {});
    if (error?.constraint === "parts_catalog_time_requires_no_stock") return { kind: "tracking_uom_conflict" };
    if (error?.constraint === "parts_catalog_no_stock_physical_history") return { kind: "tracking_locked" };
    if (error?.constraint === "parts_catalog_uom_locked" || error?.constraint === "catalog_uom_activity_uom_mismatch") return { kind: "uom_locked" };
    if (error?.constraint === "inventory_display_uom_not_equivalent") return { kind: "uom_incompatible" };
    if (error?.code === "23505") return { kind: "identity_conflict" };
    throw error;
  } finally { client.release(); }
}
