import { CustomerDirectoryIdentityError } from "./customer-directory.repo.js";

function value(raw, maximum, label) {
  const normalized = String(raw || "").trim();
  if (normalized.length > maximum) {
    throw new CustomerDirectoryIdentityError("CUSTOMER_UNIT_INPUT_INVALID", `${label} must be ${maximum} characters or less.`, 400);
  }
  return normalized;
}

function key(raw) {
  return String(raw || "").trim().toLocaleLowerCase("en-US").replace(/[^a-z0-9]/g, "");
}

export class CustomerUnitIdentityError extends CustomerDirectoryIdentityError {
  constructor(code, message) {
    super(code, message);
    this.name = "CustomerUnitIdentityError";
    this.code = code;
    this.statusCode = 409;
  }
}

async function lockIdentity(client, companyId, identities) {
  for (const identity of [...new Set(identities.filter(Boolean))].sort()) {
    await client.query("select pg_advisory_xact_lock(hashtext($1),hashtext($2))", [String(companyId), identity]);
  }
}

/**
 * Resolves a typed customer unit only while a workorder is being committed.
 * Draft autosaves intentionally do not call this function.  A customer-linked
 * asset is the canonical identity; the original intake form remains a snapshot.
 */
export async function resolveCustomerUnitIdentity(input, client) {
  const formData = input.formData && typeof input.formData === "object" ? input.formData : {};
  if (input.assetId) {
    const selected = (await client.query(
      "select id,unit_type,vin,license_plate from assets where id=$1 and company_id=$2",
      [input.assetId, input.companyId],
    )).rows[0];
    if (!selected) {
      throw new CustomerUnitIdentityError("CUSTOMER_UNIT_SELECTION_INVALID", "The selected unit is unavailable at this company. Refresh and try again.");
    }
    const suppliedType = value(formData.unitType, 100, "Unit type");
    const suppliedVin = value(formData.vinNo, 100, "VIN");
    const suppliedPlate = value(formData.licenseNo, 100, "License");
    if ((suppliedType && selected.unit_type && suppliedType.toLocaleLowerCase("en-US") !== String(selected.unit_type).trim().toLocaleLowerCase("en-US"))
      || (suppliedVin && selected.vin && key(suppliedVin) !== key(selected.vin))
      || (suppliedPlate && selected.license_plate && key(suppliedPlate) !== key(selected.license_plate))) {
      throw new CustomerUnitIdentityError("CUSTOMER_UNIT_IDENTITY_CONFLICT", "The selected unit does not match the supplied type, VIN, or license plate. Refresh and try again.");
    }
    const unknownVin = selected.vin ? "" : key(suppliedVin);
    const unknownPlate = selected.license_plate ? "" : key(suppliedPlate);
    if (unknownVin || unknownPlate) {
      const collision = (await client.query(
        `select id from assets where company_id=$1 and id<>$2
          and (($3<>'' and regexp_replace(lower(coalesce(vin,'')),'[^a-z0-9]','','g')=$3)
            or ($4<>'' and regexp_replace(lower(coalesce(license_plate,'')),'[^a-z0-9]','','g')=$4)) limit 1`,
        [input.companyId, input.assetId, unknownVin, unknownPlate],
      )).rows[0];
      if (collision) throw new CustomerUnitIdentityError("CUSTOMER_UNIT_IDENTITY_CONFLICT", "The supplied VIN or license plate belongs to another saved unit. Select the correct unit or correct the details.");
    }
    return { assetId: input.assetId, formData };
  }
  if (!input.customerId) return { assetId: null, formData };

  const unitNo = value(formData.unitNo, 200, "Unit no.");
  const unitType = value(formData.unitType, 100, "Unit type");
  const vin = value(formData.vinNo, 100, "VIN");
  const licensePlate = value(formData.licenseNo, 100, "License");
  const model = value(formData.model, 200, "Model");
  // Incomplete free-text intake is still a valid workorder; do not invent a unit type.
  if (!unitNo || !unitType) return { assetId: null, formData };
  // PostgreSQL's legacy identity indexes are ASCII-normalized. Skip automatic
  // linking for other scripts rather than collapsing distinct unit identities.
  if (![unitNo, vin, licensePlate].every((entry) => /^[\x20-\x7E]*$/.test(entry))) return { assetId: null, formData };

  const unitKey = key(unitNo);
  const vinKey = key(vin);
  const plateKey = key(licensePlate);
  if (!unitKey) return { assetId: null, formData };
  await lockIdentity(client, input.companyId, [
    `customer-unit:${input.customerId}:${unitType.toLocaleLowerCase("en-US")}:${unitKey}`,
    vinKey && `vin:${vinKey}`,
    plateKey && `plate:${plateKey}`,
  ]);

  const candidates = (await client.query(
    `select asset.id, asset.company_id, asset.location_id, asset.customer_account_id, asset.unit_type, asset.unit_no, asset.vin, asset.license_plate,
            exists(
              select 1 from operational_workorders prior
               where prior.company_id=asset.company_id and prior.asset_id=asset.id
                 and prior.status in ('closed','odoo_entered')
                 and prior.form_data->>'customerAccountId'=$2::text
            ) as confirmed_customer
       from assets asset
      where company_id=$1
        and ((customer_account_id=$2::uuid and lower(coalesce(unit_type,''))=lower($3)
              and regexp_replace(lower(coalesce(unit_no,'')),'[^a-z0-9]','','g')=$4)
          or (customer_account_id is null and lower(coalesce(unit_type,''))=lower($3)
              and regexp_replace(lower(coalesce(unit_no,'')),'[^a-z0-9]','','g')=$4
              and exists(select 1 from operational_workorders prior where prior.company_id=asset.company_id and prior.asset_id=asset.id
                and prior.status in ('closed','odoo_entered') and prior.form_data->>'customerAccountId'=$2::text))
          or ($5 <> '' and regexp_replace(lower(coalesce(vin,'')),'[^a-z0-9]','','g')=$5)
          or ($6 <> '' and regexp_replace(lower(coalesce(license_plate,'')),'[^a-z0-9]','','g')=$6))
      order by asset.created_at,asset.id`,
    [input.companyId, input.customerId, unitType, unitKey, vinKey, plateKey],
  )).rows;

  const strong = candidates.filter((row) => (vinKey && key(row.vin) === vinKey) || (plateKey && key(row.license_plate) === plateKey));
  if (strong.some((row) => row.customer_account_id !== input.customerId
    && !(row.customer_account_id == null && row.confirmed_customer && key(row.unit_no) === unitKey))) {
    throw new CustomerUnitIdentityError("CUSTOMER_UNIT_IDENTITY_CONFLICT", "This VIN or license plate is already linked to another customer. Select the existing unit or correct the intake.");
  }
  if (strong.length > 1) {
    throw new CustomerUnitIdentityError("CUSTOMER_UNIT_IDENTITY_AMBIGUOUS", "More than one unit matches this VIN or license plate. Select the correct existing unit.");
  }
  if (strong[0] && String(strong[0].unit_type || "").toLocaleLowerCase("en-US") !== unitType.toLocaleLowerCase("en-US")) {
    throw new CustomerUnitIdentityError("CUSTOMER_UNIT_IDENTITY_CONFLICT", "This VIN or license plate is already linked to a different unit type. Select the existing unit or correct the intake.");
  }
  const unitMatches = candidates.filter((row) => (row.customer_account_id === input.customerId
      || (row.customer_account_id == null && row.confirmed_customer))
    && String(row.unit_type || "").toLocaleLowerCase("en-US") === unitType.toLocaleLowerCase("en-US")
    && key(row.unit_no) === unitKey);
  if (unitMatches.length > 1) {
    throw new CustomerUnitIdentityError("CUSTOMER_UNIT_IDENTITY_AMBIGUOUS", "More than one saved unit matches this customer and unit number. Select the correct existing unit.");
  }
  const unitMatch = unitMatches[0];
  if (unitMatch && vinKey && key(unitMatch.vin) && key(unitMatch.vin) !== vinKey) {
    throw new CustomerUnitIdentityError("CUSTOMER_UNIT_IDENTITY_CONFLICT", "This customer unit has a different saved VIN. Select the existing unit or correct the intake.");
  }
  if (unitMatch && plateKey && key(unitMatch.license_plate) && key(unitMatch.license_plate) !== plateKey) {
    throw new CustomerUnitIdentityError("CUSTOMER_UNIT_IDENTITY_CONFLICT", "This customer unit has a different saved license plate. Select the existing unit or correct the intake.");
  }
  if (strong[0] && unitMatch && strong[0].id !== unitMatch.id) {
    throw new CustomerUnitIdentityError("CUSTOMER_UNIT_IDENTITY_AMBIGUOUS", "The supplied unit number and VIN or license plate identify different saved units. Select the correct existing unit.");
  }
  if (strong[0] && (key(strong[0].unit_no) !== unitKey
    || (vinKey && key(strong[0].vin) && key(strong[0].vin) !== vinKey)
    || (plateKey && key(strong[0].license_plate) && key(strong[0].license_plate) !== plateKey))) {
    throw new CustomerUnitIdentityError("CUSTOMER_UNIT_IDENTITY_CONFLICT", "This VIN or license plate belongs to a unit with different saved details. Select the existing unit or correct the intake.");
  }
  const matched = strong[0] || unitMatch;
  if (matched) return { assetId: matched.id, formData };

  const created = await client.query(
    `insert into assets(company_id,location_id,provider,customer_account_id,unit_type,owner_name,name,unit_no,vin,license_plate,model)
     values($1,$2,'manual',$3,$4,$5,$6,$7,nullif($8,''),nullif($9,''),nullif($10,''))
     returning id`,
    [input.companyId, input.locationId || null, input.customerId, unitType, input.customerName || null,
      unitNo, unitNo, vin, licensePlate, model],
  );
  return { assetId: created.rows[0].id, formData };
}
