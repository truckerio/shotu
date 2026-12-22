import { paymentNotice } from './ask-record-totals.js';
import { AuthError } from '../../auth/errors.js';
import { PERMISSION } from '../../auth/permissions.js';
import { effectiveCompanyContext } from '../../auth/company-role.js';
import { withReportReadTransaction } from '../reports/reports.service.js';
import { authorizeProductModule } from '../access/product-module-access.service.js';
import { listProductModuleAccessRules } from '../../db/repositories/product-module-access.repo.js';
import { authorizeAskAccess } from './ask-access.js';
import { authorizeAskFillAccess } from './ask-fills.service.js';

const label = value => value ? value[0].toUpperCase() + value.slice(1).replaceAll('_', ' ') : null;
const day = value => value ? new Date(value).toISOString().slice(0, 10) : null;
const field = (id, name, format) => ({ id, label: name, ...(format ? { format } : {}) });
const documentTarget = row => ({ kind: 'invoice', id: row.revisionId || row.id, companyId: row.companyId, locationId: row.locationId, workorderId: row.workorderId, documentId: row.documentId });
const inventoryHref = (section, fields) => '/?' + new URLSearchParams({ view: 'inventory', adminView: 'inventory', inventorySection: section, ...fields });
const documentJoin = `customer_documents d join lateral (
  select * from customer_document_revisions candidate
  where candidate.company_id=d.company_id and candidate.document_id=d.id
  order by candidate.revision_number desc limit 1
) r on true`;
const estimateStatus = `case when exists(select 1 from customer_document_events event where event.company_id=r.company_id and event.revision_id=r.id and event.event_type='voided') then 'voided' else 'issued' end`;
const blindDestination = 't.blind_receiving and not(t.location_id=any($2::uuid[]))';
const workorderKinds = new Set(['estimate', 'payment', 'service_plan', 'fill']);

// Fixed projections only: user text is always a bound value, never SQL or a field name.
const queries = {
  supplier: { id: 's.id', company: 's.company_id', from: 'inventory_suppliers s', status: "case when s.active then 'active' else 'inactive' end",
    select: 's.name,s.contact,s.active', search: ['s.name', 's.contact'] },
  estimate: { id: 'r.id', company: 'r.company_id', location: 'r.location_id', date: 'r.issued_at', customer: "r.recipient_snapshot->>'customerId'", status: estimateStatus,
    from: documentJoin, where: "d.document_type='estimate'",
    select: `d.document_number as number,d.id as "documentId",d.workorder_id as "workorderId",r.issued_at as issued,r.revision_number as revision,
      coalesce(nullif(r.recipient_snapshot->>'company',''),r.recipient_snapshot->>'name') as customer,r.total_amount::text as total,r.currency,${estimateStatus} as status`,
    search: ['d.document_number', "r.recipient_snapshot->>'name'", "r.recipient_snapshot->>'company'"] },
  payment: { id: 'e.id', company: 'e.company_id', location: 'e.location_id', date: 'e.occurred_on', dateOnly: true, status: 'e.kind', customer: "r.recipient_snapshot->>'customerId'",
    from: 'customer_invoice_payment_events e join customer_document_revisions r on r.company_id=e.company_id and r.id=e.revision_id join customer_documents d on d.company_id=e.company_id and d.id=e.document_id',
    where: "d.document_type='invoice' and e.kind in ('receipt','refund','reversal')",
    select: `d.document_number as number,e.revision_id as "revisionId",d.id as "documentId",d.workorder_id as "workorderId",e.kind,e.amount::text,e.currency,e.method,e.reference,e.payer,e.occurred_on as occurred,
      coalesce(nullif(r.recipient_snapshot->>'company',''),r.recipient_snapshot->>'name') as customer`,
    search: ['d.document_number', 'e.reference', 'e.payer', "r.recipient_snapshot->>'company'", "r.recipient_snapshot->>'name'"] },
  service_plan: { id: 'p.id', company: 'p.company_id', location: 'p.origin_location_id', date: 'p.created_at', status: 'p.state', asset: 'p.asset_id', assetType: 'a.unit_type', customer: 'p.customer_id::text',
    from: 'vehicle_service_plans p join assets a on a.company_id=p.company_id and a.id=p.asset_id',
    select: `p.work_description as description,p.state as status,p.origin_workorder_id as "workorderId",p.created_at as created,coalesce(nullif(a.unit_no,''),a.name) as unit`,
    search: ['p.work_description', 'a.unit_no', 'a.vin'] },
  stock_task: { id: 't.id', company: 't.company_id', location: 't.location_id', destination: 't.destination_id', date: 't.created_at', status: 't.status',
    visibleLocation: 'case when t.location_id=any($2::uuid[]) then t.location_id else t.destination_id end',
    from: 'inventory_stock_tasks t join parts_catalog p on p.company_id=t.company_id and p.id=t.catalog_part_id',
    select: `p.part_number as part,t.kind,t.status,t.created_at as created,t.uom_code as unit,
      case when ${blindDestination} then null else t.reason end as reason,
      case when ${blindDestination} then null else t.quantity::text end as quantity`,
    search: ['p.part_number', 'p.description', `case when ${blindDestination} then '' else t.reason end`] },
  receipt: { id: 'r.id', company: 'r.company_id', location: 'r.location_id', date: 'r.posted_at', status: 'r.status', from: `local_inventory_receipts r
      left join lateral (
        select array_agg(distinct d.order_id order by d.order_id) as orders,
               (array_agg(distinct d.id order by d.id))[1] as delivery
        from inventory_receipt_lines l
        join inventory_purchase_delivery_lines dl on dl.company_id=l.company_id and dl.receipt_line_id=l.id
        join inventory_purchase_deliveries d on d.company_id=dl.company_id and d.id=dl.delivery_id
        where l.company_id=r.company_id and l.receipt_id=r.id and d.location_id=r.location_id
          and d.status='posted' and d.order_id is not null
      ) linked on true`,
    select: `r.source_reference as reference,r.source_type as source,r.status,r.line_count as lines,r.posted_at as posted,
      r.invoice_run_id as "invoiceRunId",coalesce(linked.orders,'{}'::uuid[]) as "orderIds",
      case when r.posting_route='purchase_order' then linked.delivery end as "deliveryId"`, search: ['r.source_reference'] },
  fill: { id: 'e.id', company: 'e.company_id', location: 'e.location_id', date: 'e.occurred_at', status: 'e.evidence_status', asset: 'e.asset_id', assetType: 'a.unit_type',
    from: 'inventory_bulk_fill_evidence e join parts_catalog p on p.company_id=e.company_id and p.id=e.catalog_part_id join assets a on a.company_id=e.company_id and a.id=e.asset_id',
    select: `p.part_number as part,p.id as "partId",coalesce(nullif(a.unit_no,''),a.name) as vehicle,e.quantity::text,e.uom_code as unit,e.evidence_status as status,e.occurred_at as occurred,e.source_kind as source`,
    search: ['p.part_number', 'p.description', 'a.unit_no', 'a.vin'] },
  serialized_unit: { id: 'u.id', company: 'u.company_id', location: 'u.location_id', date: 'u.created_at', status: 'u.status',
    from: 'inventory_serialized_units u join inventory_receipt_lines l on l.company_id=u.company_id and l.id=u.receipt_line_id',
    select: 'u.serial_number as serial,l.part_number as part,l.catalog_part_id as "partId",u.status,u.created_at as created', search: ['u.serial_number', 'l.part_number'] },
};

export async function searchOperationalRecords(kind, input, context, dependencies = {}) {
  const config = Object.hasOwn(queries, kind) ? queries[kind] : null;
  const company = effectiveCompanyContext(context, input.companyId);
  const financial = ['estimate', 'payment'].includes(kind);
  if (!config || context.sessionMode !== 'standard' || !['office', 'admin'].includes(company.actor.role)
    || (financial && !company.permissions.has(PERMISSION.CUSTOMER_DOCUMENT_READ))) {
    throw new AuthError(403, 'ASK_RECORD_FORBIDDEN', 'You do not have access to these records.');
  }
  const read = async client => {
    await authorizeAskAccess(input, company, client);
    if (workorderKinds.has(kind)) for (const locationId of input.locationIds) {
      await authorizeProductModule(company, { companyId: input.companyId, locationId, moduleKey: 'workorders' }, 'read', {
        listRules: params => listProductModuleAccessRules(params, { query: client.query.bind(client) }),
      });
    }
    if (kind === 'fill') await authorizeAskFillAccess(input, company, { client });
    const location = config.location ? `${config.location}=any($2::uuid[])` : 'cardinality($2::uuid[])>0';
    const date = config.date ? (config.dateOnly ? config.date : `(${config.date} at time zone $7)::date`) : 'null::date';
    const text = [`${config.id}::text=$4`, ...config.search.map(column => `strpos(lower(${column}),lower($4))>0`)].join(' or ');
    const rows = await client.query(`select ${config.id} as id,${config.company} as "companyId",
      ${config.visibleLocation || config.location || 'null::uuid'} as "locationId",${config.select}
      from ${config.from} where ${config.company}=$1 and (${location}${config.destination ? ` or ${config.destination}=any($2::uuid[])` : ''})
      and (${config.where || 'true'}) and ($3::uuid[] is null or ${config.id}=any($3)) and ($4::text='' or ${text})
      and ($5::date is null or ${date} between $5 and $6) and $7::text is not null
      and ($8::text is null or ${config.status || 'null::text'}=$8)
      and ($9::uuid is null or ${config.asset || 'null::uuid'}=$9)
      and ($10::text is null or ${config.customer || 'null::text'}=$10)
      and ($12::text is null or lower(${config.assetType || 'null::text'})=lower($12))
      order by ${config.date || config.id} desc,${config.id} desc limit $11`,
    [input.companyId, input.locationIds, input.ids || null, input.text || '', input.period?.from || null, input.period?.to || null,
      input.period?.timezone || 'UTC', input.status || null, input.vehicleId || null, input.customerId || null, Math.min(input.limit || 11, 11), input.unitType || null]);
    return rows.rows;
  };
  // A supplied client belongs to the caller's existing read transaction.
  return dependencies.client ? read(dependencies.client) : withReportReadTransaction(dependencies, read);
}

const definitions = {
  supplier: ['supplier', 'Suppliers', [field('name', 'Supplier'), field('contact', 'Contact'), field('status', 'Status')], row => ({ name: row.name, contact: row.contact, href: inventoryHref('purchases',{companyId:row.companyId,supplierId:row.id}), status: row.active ? 'Active' : 'Inactive' })],
  estimate: ['estimate', 'Estimates', [field('number', 'Estimate'), field('customer', 'Customer'), field('status', 'Status'), field('revision', 'Current revision'), field('issued', 'Issued (UTC)'), field('total', 'Total', 'money')], row => ({ number: row.number, customer: row.customer, status: label(row.status), revision: row.revision, issued: day(row.issued), total: row.total, currency: row.currency, target: documentTarget(row) })],
  payment: ['payment', 'Invoice payments', [field('number', 'Invoice'), field('customer', 'Customer'), field('kind', 'Entry'), field('amount', 'Amount', 'money'), field('method', 'Method'), field('reference', 'Reference'), field('payer', 'Payer'), field('occurred', 'Payment date')], row => ({ number: row.number, customer: row.customer, amount: row.amount, currency: row.currency, kind: label(row.kind), method: label(row.method), reference: row.reference, payer: row.payer, occurred: day(row.occurred), target: documentTarget(row) })],
  service_plan: ['planned service', 'Planned services', [field('description', 'Planned work'), field('unit', 'Unit'), field('status', 'Status'), field('created', 'Created (UTC)')], row => ({ description: row.description, unit: row.unit, status: label(row.status), created: day(row.created), href: '/?' + new URLSearchParams({ workorder: row.workorderId, section: 'service', servicePlanId: row.id }) })],
  stock_task: ['stock task', 'Stock tasks', [field('part', 'Part'), field('kind', 'Task'), field('status', 'Status'), field('quantity', 'Quantity'), field('unit', 'Unit'), field('reason', 'Reason')], row => ({ part: row.part, kind: label(row.kind), status: label(row.status), quantity: row.quantity, unit: row.unit, reason: row.reason, href: inventoryHref('tasks', { taskOwner: row.kind, taskId: row.id, taskLocation: row.locationId }) })],
  receipt: ['stock receipt', 'Stock receipts', [field('reference', 'Reference'), field('source', 'Source'), field('status', 'Status'), field('lines', 'Lines'), field('posted', 'Posted (UTC)')], row => ({ reference: row.reference || row.id, source: label(row.source), status: label(row.status), lines: row.lines, posted: day(row.posted), href: inventoryHref('inbound', { ...(row.deliveryId ? { deliveryId: row.deliveryId } : { receiptId: row.id }), taskLocation: row.locationId }) })],
  fill: ['fill entry', 'Fill entries', [field('part', 'Part'), field('vehicle', 'Unit'), field('quantity', 'Quantity'), field('unit', 'Unit'), field('status', 'Status'), field('occurred', 'Occurred (UTC)'), field('source', 'Source')], row => ({ part: row.part, vehicle: row.vehicle, quantity: row.quantity, unit: row.unit, status: label(row.status), source: label(row.source), occurred: day(row.occurred), href:inventoryHref('stock',{companyId:row.companyId,fillLocation:row.locationId,fillPart:row.partId,fillEvent:row.id,fillSource:row.source}), target: { kind: 'part', id: row.partId, companyId: row.companyId, locationId: row.locationId } })],
  serialized_unit: ['serialized part', 'Serialized parts', [field('serial', 'Serial'), field('part', 'Part'), field('status', 'Status'), field('created', 'Created (UTC)')], row => ({ serial: row.serial, part: row.part, status: label(row.status), created: day(row.created), href:inventoryHref('stock',{companyId:row.companyId,taskLocation:row.locationId,partId:row.partId,serialUnitId:row.id}), target: { kind: 'part', id: row.partId, companyId: row.companyId, locationId: row.locationId } })],
};
const notices = {
  supplier: ['Suppliers are a company-wide directory, not a record of purchases at each selected shop.'],
  estimate: ['Only the current issued revision is shown for each estimate. Voided revisions are labeled; estimates are not invoice charges or payments.'],
  payment: [paymentNotice],
  service_plan: ['Plans use their originating shop, creation date and current state. This list does not infer due status from unverified mileage.'],
  stock_task: ['Blind destination transfers hide expected quantities and source details. Open the task to record the physical handoff.'],
  receipt: ['These are physical stock receipts, not a spending report. Reversed receipts remain labeled in history.'],
  fill: ['Explicit fill evidence includes confirmed, voided and needs-review entries with their saved labels. Only confirmed entries belong in physical fill totals.'],
};
export const operationalRecordSources = Object.freeze(Object.fromEntries(Object.entries(definitions).map(([kind, [singular, plural, columns, project]]) => [kind, {
  label: singular, plural, columns, notices: notices[kind] || [],
  ...(workorderKinds.has(kind) ? { module: 'workorders' } : {}),
  search: (input, context, dependencies) => searchOperationalRecords(kind, input, context, dependencies),
  project: row => ({ id: row.id, ...project(row) }),
  identities: row => [row.id, row.name, row.number, row.reference, row.serial, row.description],
}])));
