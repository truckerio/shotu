const BASE_SELECT = `select
  delivery_line.id as delivery_line_id,delivery.id as delivery_id,delivery.invoice_run_id,
  delivery_line.receipt_line_id,delivery_line.purchase_line_id,
  delivery.received_at,delivery.reference,delivery.status as delivery_status,
  delivery_line.outcome,delivery_line.usable_quantity,delivery_line.held_quantity,
  delivery_line.rejected_quantity,
  case when delivery_line.outcome='shortage' then delivery_line.expected_quantity else 0 end as shortage_quantity,
  delivery_line.uom_code,delivery_line.reason,
  purchase.id as purchase_order_id,purchase.number as order_number,purchase.currency as po_currency,
  purchase_line.unit_price as po_unit_price,purchase.created_by as purchaser_id,
  purchaser.display_name as purchaser_name,
  supplier.id as supplier_id,supplier.name as supplier_name,
  location.id as location_id,location.name as location_name,
  coalesce(receipt_line.catalog_part_id,purchase_line.catalog_part_id) as catalog_part_id,purchase_line.part_number,purchase_line.description,
  coalesce(catalog.manufacturer,'') as manufacturer,
  receipt_line.currency,receipt_line.unit_cost,receipt_line.line_total,receipt_line.cost_source,
  receipt_line.uom_code as receipt_uom_code
from inventory_purchase_delivery_lines delivery_line
join inventory_purchase_deliveries delivery
  on delivery.company_id=delivery_line.company_id and delivery.id=delivery_line.delivery_id
join inventory_purchase_lines purchase_line
  on purchase_line.company_id=delivery_line.company_id and purchase_line.id=delivery_line.purchase_line_id
join inventory_purchase_orders purchase
  on purchase.company_id=purchase_line.company_id and purchase.id=purchase_line.order_id and purchase.id=delivery.order_id
join inventory_suppliers supplier
  on supplier.company_id=purchase.company_id and supplier.id=purchase.supplier_id
join locations location
  on location.company_id=delivery.company_id and location.id=delivery.location_id
left join inventory_receipt_lines receipt_line
  on receipt_line.company_id=delivery_line.company_id and receipt_line.id=delivery_line.receipt_line_id
left join parts_catalog catalog
  on catalog.company_id=purchase_line.company_id
  and catalog.id=coalesce(receipt_line.catalog_part_id,purchase_line.catalog_part_id)
left join user_profiles purchaser on purchaser.id=purchase.created_by`;

export async function readPurchaseReceiptRows(client, definition, scope, { maximumRows = 5000, catalogPartIds = null, includeUnknownCurrency = false } = {}) {
  if (catalogPartIds !== null && (!Array.isArray(catalogPartIds) || catalogPartIds.length > 1000 || catalogPartIds.some(id => !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)))) throw new TypeError("Use at most 1,000 valid catalog part IDs.");
  if (typeof includeUnknownCurrency !== "boolean") throw new TypeError("Unknown-currency inclusion must be explicit.");
  const filters = definition.filters || {};
  const values = [scope.companyId, scope.locationIds, definition.period.from, definition.period.to, definition.timezone,
    filters.supplierId || null, filters.catalogPartId || null, filters.currency || null,
    filters.minUnitPrice || null, maximumRows + 1];
  const expensive = definition.kind === "expensive_received_purchases";
  const result = await client.query(`${BASE_SELECT}
where delivery.company_id=$1 and delivery.location_id=any($2::uuid[])
  and delivery.status='posted' and delivery_line.purchase_line_id is not null
  and delivery.received_at >= ($3::date::timestamp at time zone $5)
  and delivery.received_at < (($4::date + 1)::timestamp at time zone $5)
  and ($6::uuid is null or purchase.supplier_id=$6)
  and ($7::uuid is null or coalesce(receipt_line.catalog_part_id,purchase_line.catalog_part_id)=$7)
  and ($8::text is null or receipt_line.currency=$8 or ($13::boolean and receipt_line.currency is null))
  and ($12::uuid[] is null or coalesce(receipt_line.catalog_part_id,purchase_line.catalog_part_id)=any($12::uuid[]))
  and ($9::numeric is null or not $11::boolean or receipt_line.unit_cost >= $9::numeric)
order by delivery.received_at desc,delivery_line.id desc
limit $10`, [...values, expensive, catalogPartIds, includeUnknownCurrency]);
  return { rows: result.rows.slice(0, maximumRows), overflow: result.rows.length > maximumRows };
}

export async function readReportSupplierOptions(client, definition, scope) {
  const result = await client.query(`select distinct supplier.id,supplier.name
    from inventory_purchase_deliveries delivery
    join inventory_purchase_delivery_lines delivery_line
      on delivery_line.company_id=delivery.company_id and delivery_line.delivery_id=delivery.id
    join inventory_purchase_lines purchase_line
      on purchase_line.company_id=delivery_line.company_id and purchase_line.id=delivery_line.purchase_line_id
    join inventory_purchase_orders purchase
      on purchase.company_id=purchase_line.company_id and purchase.id=purchase_line.order_id
    join inventory_suppliers supplier
      on supplier.company_id=purchase.company_id and supplier.id=purchase.supplier_id
    where delivery.company_id=$1 and delivery.location_id=any($2::uuid[]) and delivery.status='posted'
      and delivery.received_at >= ($3::date::timestamp at time zone $5)
      and delivery.received_at < (($4::date + 1)::timestamp at time zone $5)
    order by supplier.name,supplier.id`, [scope.companyId, scope.locationIds, definition.period.from, definition.period.to, definition.timezone]);
  return result.rows.map((row) => ({ id: row.id, name: row.name }));
}

export async function resolveReportEntities(client, searches, scope) {
  const results = [];
  for (const search of searches) {
    if (search.kind === "supplier") {
      const rows = (await client.query(`select id,name from inventory_suppliers
        where company_id=$1 and active=true and (lower(name)=lower($2) or name ilike '%'||$2||'%')
        order by (lower(name)=lower($2)) desc,name,id limit 11`, [scope.companyId, search.text])).rows;
      results.push({ ...search, choices: rows.slice(0, 10).map((row) => ({ id: row.id, label: row.name })), overflow: rows.length > 10 });
    } else if (search.kind === "part") {
      const normalized = search.text.toUpperCase().replace(/[^A-Z0-9]/g, "");
      const rows = (await client.query(`select id,part_number,manufacturer,description from parts_catalog
        where company_id=$1 and (normalized_part_number=$2 or part_number ilike '%'||$3||'%' or description ilike '%'||$3||'%')
        order by (normalized_part_number=$2) desc,part_number,id limit 11`, [scope.companyId, normalized, search.text])).rows;
      results.push({ ...search, choices: rows.slice(0, 10).map((row) => ({ id: row.id, label: [row.manufacturer, row.part_number, row.description].filter(Boolean).join(" · ") })), overflow: rows.length > 10 });
    } else if (search.kind === "location") {
      const text = search.text.toLocaleLowerCase("en-US");
      const rows = scope.locations.filter((location) => location.name.toLocaleLowerCase("en-US").includes(text));
      results.push({ ...search, choices: rows.map((row) => ({ id: row.id, label: row.name })), overflow: false });
    } else {
      results.push({ ...search, choices: [], overflow: false, unsupported: true });
    }
  }
  return results;
}
