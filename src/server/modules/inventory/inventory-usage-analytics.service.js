const EVIDENCE_PAGE_SIZE = 25;

export const ACTUAL_USAGE_CTE = `actual_usage as (
  select 'aggregate:'||aggregate_usage.id::text usage_key,'aggregate'::text source,
    aggregate_usage.workorder_id,aggregate_usage.catalog_part_id,
    aggregate_usage.quantity+aggregate_usage.adjustment_total quantity,
    aggregate_usage.uom_code,aggregate_usage.consumed_at used_at
  from workorder_aggregate_part_usages aggregate_usage
  where aggregate_usage.company_id=$1 and aggregate_usage.location_id=$2
    and aggregate_usage.status='consumed'
    and aggregate_usage.quantity+aggregate_usage.adjustment_total>0
    and aggregate_usage.consumed_at>=($3::date::timestamp at time zone $5)
    and aggregate_usage.consumed_at<(($4::date+1)::timestamp at time zone $5)
  union all
  select 'serialized:'||serialized_usage.id::text,installed_event.source,
    serialized_usage.workorder_id,serialized_usage.catalog_part_id,1::numeric,
    serialized_usage.uom_code,installed_event.used_at
  from workorder_serialized_part_usages serialized_usage
  join lateral (
    select min(evidence.used_at) used_at,
      case when bool_or(evidence.kind='installed') then 'serialized'::text
        else 'serialized_pending_removed_consumed'::text end source
    from (
      select unit_event.created_at used_at,'installed'::text kind
      from inventory_unit_events unit_event
      where unit_event.company_id=serialized_usage.company_id
        and unit_event.usage_id=serialized_usage.id and unit_event.event_type='installed'
      union all
      select pending_event.created_at,'pending_removed'::text
      from inventory_unit_events pending_event
      where pending_event.company_id=serialized_usage.company_id
        and pending_event.usage_id=serialized_usage.id
        and pending_event.event_type='installed_pending_approval'
        and exists (
          select 1 from inventory_reuse_cases pending_reuse
          where pending_reuse.company_id=serialized_usage.company_id
            and pending_reuse.usage_id=serialized_usage.id
            and pending_reuse.installation_status='installed_pending_approval'
        )
        and exists (
          select 1 from inventory_stock_movements pending_issue
          where pending_issue.company_id=serialized_usage.company_id
            and pending_issue.usage_id=serialized_usage.id and pending_issue.movement_type='issue'
            and pending_issue.quantity_delta=-1
            and pending_issue.idempotency_key='reuse-pending:'||serialized_usage.id::text
        )
    ) evidence
  ) installed_event on installed_event.used_at is not null
  where serialized_usage.company_id=$1 and serialized_usage.location_id=$2
    and serialized_usage.status in ('installed','removed')
    and installed_event.used_at>=($3::date::timestamp at time zone $5)
    and installed_event.used_at<(($4::date+1)::timestamp at time zone $5)
)`;

export const COST_CTES = `${ACTUAL_USAGE_CTE}, cost_rows as (
  select actual_usage.usage_key,1::numeric allocated_quantity,
    case when line.uom_code=actual_usage.uom_code then line.unit_cost::numeric end cost_amount,
    case when line.uom_code=actual_usage.uom_code then line.currency::text end cost_currency,
    (line.uom_code<>actual_usage.uom_code or line.unit_cost is null or line.currency is null) cost_unknown
  from actual_usage
  join workorder_serialized_part_usages serialized_usage
    on actual_usage.source like 'serialized%' and actual_usage.usage_key='serialized:'||serialized_usage.id::text
  join inventory_serialized_units unit
    on unit.company_id=serialized_usage.company_id and unit.id=serialized_usage.unit_id
  join inventory_receipt_lines line
    on line.company_id=unit.company_id and line.id=unit.receipt_line_id
  union all
  select actual_usage.usage_key,coalesce(cost_allocation.quantity,0)::numeric allocated_quantity,
    case when cost_allocation.id is null or cost_layer.uom_code<>aggregate_usage.uom_code then null
      else cost_allocation.quantity*coalesce(revision.unit_cost,line.unit_cost,cost_layer.unit_cost) end,
    case when cost_layer.uom_code=aggregate_usage.uom_code
      then coalesce(revision.currency,line.currency,cost_layer.currency)::text end,
    (cost_allocation.id is null
      or cost_layer.uom_code<>aggregate_usage.uom_code
      or coalesce(revision.unit_cost,line.unit_cost,cost_layer.unit_cost) is null
      or coalesce(revision.currency,line.currency,cost_layer.currency) is null)
  from actual_usage
  join workorder_aggregate_part_usages aggregate_usage
    on actual_usage.source='aggregate' and actual_usage.usage_key='aggregate:'||aggregate_usage.id::text
  left join lateral (
    select allocation.cost_layer_id,allocation.quantity,allocation.cost_layer_id as id
    from inventory_aggregate_usage_cost_allocations allocation
    where allocation.company_id=aggregate_usage.company_id
      and allocation.usage_id=aggregate_usage.id and allocation.status='consumed'
  ) cost_allocation on true
  left join inventory_aggregate_cost_layers cost_layer
    on cost_layer.company_id=aggregate_usage.company_id and cost_layer.id=cost_allocation.cost_layer_id
  left join inventory_receipt_lines line
    on line.company_id=cost_layer.company_id and line.id=cost_layer.receipt_line_id
  left join lateral (
    select correction.unit_cost,correction.currency
    from inventory_aggregate_cost_layer_revisions correction
    where correction.company_id=cost_layer.company_id and correction.cost_layer_id=cost_layer.id
    order by correction.version desc limit 1
  ) revision on true
), cost_by_usage as (
  select actual_usage.usage_key,
    sum(cost_rows.cost_amount) filter(where cost_rows.cost_currency=$6) selected_cost,
    bool_or(cost_rows.cost_amount is not null and cost_rows.cost_currency=$6) has_selected_cost,
    (bool_or(cost_rows.cost_unknown)
      or coalesce(sum(cost_rows.allocated_quantity),0)<>max(actual_usage.quantity)) has_unknown_cost,
    bool_or(cost_rows.cost_amount is not null and cost_rows.cost_currency<>$6) has_other_currency,
    coalesce(array_agg(distinct cost_rows.cost_currency)
      filter(where cost_rows.cost_amount is not null and cost_rows.cost_currency<>$6),'{}'::text[]) other_currencies,
    coalesce(array_agg(distinct cost_rows.cost_currency)
      filter(where cost_rows.cost_amount is not null),'{}'::text[]) known_currencies
  from actual_usage left join cost_rows on cost_rows.usage_key=actual_usage.usage_key
  group by actual_usage.usage_key
)`;

function number(value) {
  return Number(value || 0);
}

function daysInclusive(from, to) {
  return Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
}

function part(row) {
  return {
    catalogPartId: row.catalog_part_id,
    partNumber: row.part_number || "",
    description: row.description || "",
    manufacturer: row.manufacturer || "",
  };
}

export async function queryInventoryUsageAnalytics(client, input) {
  const bucket = daysInclusive(input.from, input.to) > 62 ? "week" : "day";
  const values = [input.companyId, input.locationId, input.from, input.to, input.timezone, input.currency];
  const mostUsed = await client.query(`/* usage analytics: most used */ with ${ACTUAL_USAGE_CTE}
    select catalog.id catalog_part_id,catalog.part_number,catalog.description,catalog.manufacturer,
      count(distinct actual_usage.workorder_id)::integer workorder_count
    from actual_usage join parts_catalog catalog
      on catalog.company_id=$1 and catalog.id=actual_usage.catalog_part_id
    group by catalog.id,catalog.part_number,catalog.description,catalog.manufacturer
    order by workorder_count desc,catalog.part_number,catalog.id limit 10`, values.slice(0, 5));
  const trend = await client.query(`/* usage analytics: trend */ with ${ACTUAL_USAGE_CTE}, buckets as (
      select generate_series(
        date_trunc($6,$3::date::timestamp),date_trunc($6,$4::date::timestamp),
        ('1 '||$6)::interval
      ) bucket_start
    )
    select to_char(buckets.bucket_start::date,'YYYY-MM-DD') period_start,
      count(distinct actual_usage.workorder_id)::integer workorder_count
    from buckets left join actual_usage
      on date_trunc($6,actual_usage.used_at at time zone $5)=buckets.bucket_start
    group by buckets.bucket_start order by buckets.bucket_start`, [...values.slice(0, 5), bucket]);
  const highestCost = await client.query(`/* usage analytics: highest cost */ with ${COST_CTES}
    select catalog.id catalog_part_id,catalog.part_number,catalog.description,catalog.manufacturer,
      $6::text currency,coalesce(sum(cost_by_usage.selected_cost),0) known_cost_total,
      count(distinct actual_usage.usage_key) filter(where cost_by_usage.has_selected_cost)::integer known_cost_usage_count,
      count(distinct actual_usage.usage_key) filter(where cost_by_usage.has_unknown_cost)::integer unknown_cost_usage_count,
      count(distinct actual_usage.usage_key) filter(where cost_by_usage.has_selected_cost
        and (cost_by_usage.has_unknown_cost or cost_by_usage.has_other_currency))::integer partial_cost_usage_count,
      count(distinct actual_usage.usage_key) filter(where cost_by_usage.has_other_currency)::integer other_currency_usage_count,
      count(distinct actual_usage.workorder_id)::integer workorder_count
    from actual_usage join cost_by_usage using(usage_key)
    join parts_catalog catalog on catalog.company_id=$1 and catalog.id=actual_usage.catalog_part_id
    group by catalog.id,catalog.part_number,catalog.description,catalog.manufacturer
    having count(*) filter(where cost_by_usage.has_selected_cost)>0
    order by known_cost_total desc,unknown_cost_usage_count desc,catalog.part_number,catalog.id limit 10`, values);
  const coverageResult = await client.query(`/* usage analytics: coverage */ with ${COST_CTES}
    select count(*)::integer usage_count,count(distinct actual_usage.workorder_id)::integer workorder_count,
      count(*) filter(where cost_by_usage.has_selected_cost)::integer known_cost_usage_count,
      count(*) filter(where cost_by_usage.has_unknown_cost)::integer unknown_cost_usage_count,
      count(*) filter(where cost_by_usage.has_selected_cost
        and (cost_by_usage.has_unknown_cost or cost_by_usage.has_other_currency))::integer partial_cost_usage_count,
      count(*) filter(where cost_by_usage.has_other_currency)::integer other_currency_usage_count,
      (select count(distinct legacy_usage.id)::integer
       from workorder_serialized_part_usages legacy_usage
       join inventory_serialized_units legacy_unit
         on legacy_unit.company_id=legacy_usage.company_id and legacy_unit.id=legacy_usage.unit_id
       join inventory_receipts legacy_receipt
         on legacy_receipt.company_id=legacy_unit.company_id and legacy_receipt.id=legacy_unit.receipt_id
       join inventory_unit_events legacy_removed
         on legacy_removed.company_id=legacy_usage.company_id and legacy_removed.usage_id=legacy_usage.id
          and legacy_removed.event_type='removed'
       where legacy_usage.company_id=$1 and legacy_usage.location_id=$2
         and legacy_receipt.provider='legacy_tracking'
         and legacy_removed.created_at>=($3::date::timestamp at time zone $5)
         and legacy_removed.created_at<(($4::date+1)::timestamp at time zone $5)
         and not exists (
           select 1 from inventory_unit_events installed_proof
           where installed_proof.company_id=legacy_usage.company_id
             and installed_proof.usage_id=legacy_usage.id and installed_proof.event_type='installed'
         )
         and not exists (
           select 1 from inventory_unit_events pending_proof
           where pending_proof.company_id=legacy_usage.company_id
             and pending_proof.usage_id=legacy_usage.id
             and pending_proof.event_type='installed_pending_approval'
             and exists (
               select 1 from inventory_reuse_cases pending_reuse_proof
               where pending_reuse_proof.company_id=legacy_usage.company_id
                 and pending_reuse_proof.usage_id=legacy_usage.id
                 and pending_reuse_proof.installation_status='installed_pending_approval'
             )
             and exists (
               select 1 from inventory_stock_movements pending_issue_proof
               where pending_issue_proof.company_id=legacy_usage.company_id
                 and pending_issue_proof.usage_id=legacy_usage.id
                 and pending_issue_proof.movement_type='issue' and pending_issue_proof.quantity_delta=-1
                 and pending_issue_proof.idempotency_key='reuse-pending:'||legacy_usage.id::text
             )
         )
      ) legacy_removal_without_install_evidence_count,
      coalesce((select array_agg(distinct currency order by currency)
        from cost_by_usage cross join lateral unnest(known_currencies) currency),'{}'::text[]) currencies
    from actual_usage join cost_by_usage using(usage_key)`, values);
  const coverage = coverageResult.rows[0] || {};
  const output = {
    period: { from: input.from, to: input.to, timezone: input.timezone, currency: input.currency, bucket },
    mostUsedParts: mostUsed.rows.map((row) => ({ ...part(row), workorderCount: number(row.workorder_count) })),
    usageOverTime: trend.rows.map((row) => ({ periodStart: String(row.period_start), workorderCount: number(row.workorder_count) })),
    highestPartsCost: highestCost.rows.map((row) => ({
      ...part(row), currency: row.currency || input.currency,
      knownCostTotal: String(row.known_cost_total || "0"),
      knownCostUsageCount: number(row.known_cost_usage_count),
      unknownCostUsageCount: number(row.unknown_cost_usage_count),
      partialCostUsageCount: number(row.partial_cost_usage_count),
      otherCurrencyUsageCount: number(row.other_currency_usage_count),
      workorderCount: number(row.workorder_count),
    })),
    coverage: {
      usageCount: number(coverage.usage_count), workorderCount: number(coverage.workorder_count),
      knownCostUsageCount: number(coverage.known_cost_usage_count),
      unknownCostUsageCount: number(coverage.unknown_cost_usage_count),
      partialCostUsageCount: number(coverage.partial_cost_usage_count),
      otherCurrencyUsageCount: number(coverage.other_currency_usage_count),
      legacyRemovalWithoutInstallEvidenceCount: number(coverage.legacy_removal_without_install_evidence_count),
      currencies: coverage.currencies || [],
    },
  };
  if (!input.includeEvidence) return output;

  const evidenceFrom = input.evidenceFrom || input.from;
  const evidenceTo = input.evidenceTo || input.to;
  const evidenceValues = [...values, input.catalogPartId || null, evidenceFrom, evidenceTo, EVIDENCE_PAGE_SIZE, (input.page - 1) * EVIDENCE_PAGE_SIZE];
  const evidence = await client.query(`/* usage analytics: evidence */ with ${COST_CTES}
    select actual_usage.workorder_id,workorder.serial workorder_serial,actual_usage.used_at,
      actual_usage.source,actual_usage.quantity,actual_usage.uom_code,
      catalog.id catalog_part_id,catalog.part_number,catalog.description,catalog.manufacturer,
      cost_by_usage.selected_cost recorded_cost,$6::text currency,
      cost_by_usage.has_unknown_cost,cost_by_usage.other_currencies,
      count(*) over()::integer total
    from actual_usage join cost_by_usage using(usage_key)
    join operational_workorders workorder
      on workorder.company_id=$1 and workorder.id=actual_usage.workorder_id
    join parts_catalog catalog on catalog.company_id=$1 and catalog.id=actual_usage.catalog_part_id
    where ($7::uuid is null or actual_usage.catalog_part_id=$7)
      and actual_usage.used_at>=($8::date::timestamp at time zone $5)
      and actual_usage.used_at<(($9::date+1)::timestamp at time zone $5)
    order by actual_usage.used_at desc,actual_usage.workorder_id,actual_usage.usage_key
    limit $10 offset $11`, evidenceValues);
  const total = number(evidence.rows[0]?.total);
  output.evidence = {
    items: evidence.rows.map((row) => ({
      workorderId: row.workorder_id, workorderSerial: row.workorder_serial || "",
      usedAt: row.used_at, source: row.source, quantity: number(row.quantity), uomCode: row.uom_code,
      ...part(row), recordedCost: row.recorded_cost === null ? null : String(row.recorded_cost),
      currency: input.currency, hasUnknownCost: row.has_unknown_cost === true,
      otherCurrencies: row.other_currencies || [],
    })),
    page: input.page, pageSize: EVIDENCE_PAGE_SIZE, total,
    pageCount: Math.ceil(total / EVIDENCE_PAGE_SIZE),
  };
  return output;
}
