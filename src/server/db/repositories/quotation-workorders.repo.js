import { AuthError } from '../../auth/errors.js';
import { reserveSerializedUnitsForCreatedWorkorder } from './inventory-unit-workorder-usage.repo.js';
import { createHash, randomUUID } from 'node:crypto';
import { reserveAggregateWorkorderUsage } from './inventory-aggregate-workorder-usage.repo.js';
import { parseFinancialDecimal, roundHalfUp } from '../../modules/customer-documents/financial-money.js';
import { isQuotedCatalogLaborLine } from '../../modules/customer-documents/quotation-actuals.js';

// Called only from a locked draft submission transaction; never from request data.
export async function loadQuotationForActivation(client, {companyId,draftId,revisionId}) {
  const row=(await client.query(`select r.snapshot from customer_document_revisions r join customer_documents d on d.company_id=r.company_id and d.id=r.document_id where r.company_id=$1 and r.id=$2 and d.draft_id=$3 and d.document_type='estimate' and not exists(select 1 from customer_document_events e where e.company_id=r.company_id and e.revision_id=r.id and e.event_type in ('voided','superseded','declined','changes_requested')) and not exists(select 1 from customer_document_revisions newer where newer.company_id=r.company_id and newer.document_id=r.document_id and newer.revision_number>r.revision_number) for share of r`,[companyId,revisionId,draftId])).rows[0];
  if(!row?.snapshot?.lines?.length) throw new AuthError(409,'CUSTOMER_DOCUMENT_DRAFT_NOT_ISSUABLE','This estimate is no longer usable. Update the draft and issue a replacement estimate.');
  return {version:1,revisionId,snapshot:row.snapshot};
}

export async function reserveQuotationParts(client, {workorderId,input,parts}) {
  for(const [index,part] of [...parts.entries()].sort((a,b)=>a[1].catalogPartId.localeCompare(b[1].catalogPartId)||a[0]-b[0])) {
    if(part.trackingMode==='no_stock') continue;
    let remaining=Number(part.qty);
    if(part.trackingMode==='serialized' && part.serializedUnitIds?.length) {
      const result=await reserveSerializedUnitsForCreatedWorkorder({workorderId,companyId:input.companyId,locationId:input.locationId,actorId:input.createdByUserId,actorRole:input.createdByRole,selections:[{partIndex:index,catalogPartId:part.catalogPartId,unitIds:part.serializedUnitIds,repairOrder:part.repairOrder||''}],requestHash:createHash('sha256').update(JSON.stringify(part.serializedUnitIds)).digest('hex')},client);
      if(result.kind!=='reserved')throw new Error(`Selected serialized quotation units could not be reserved: ${result.kind}`);
      remaining-=part.serializedUnitIds.length;
    }

    if(['quantity','measured_bulk'].includes(part.trackingMode)) {
      // Match the canonical reservation lock order: stock item before positions.
      await client.query(`select id from inventory_items where company_id=$1 and location_id=$2 and catalog_part_id=$3 and uom_code=$4 and source_provider='local' order by id for update`,[input.companyId,input.locationId,part.catalogPartId,part.uomCode]);
      const positions=(await client.query(`select p.id, b.quantity-b.quantity_reserved available from inventory_positions p join inventory_position_balances b on b.company_id=p.company_id and b.position_id=p.id join inventory_items item on item.company_id=b.company_id and item.id=b.inventory_item_id where p.company_id=$1 and p.location_id=$2 and b.catalog_part_id=$3 and b.uom_code=$4 and p.is_active and p.can_store and p.is_pickable and p.usage='storage' and item.source_provider='local' and b.quantity>b.quantity_reserved order by p.code,p.id,b.inventory_item_id for update of p,b`,[input.companyId,input.locationId,part.catalogPartId,part.uomCode])).rows;
      for(const position of positions) {
        const quantity=Math.min(remaining,Number(position.available));if(quantity<=0)continue;
        const command={workorderId,catalogPartId:part.catalogPartId,sourcePositionId:position.id,quantity,uomCode:part.uomCode,repairOrder:part.repairOrder||'',actorId:input.pricingActorId||input.createdByUserId,companyIds:[input.companyId],locationIds:[input.locationId],isAdmin:input.createdByRole==='admin',idempotencyKey:`quote-reserve:${workorderId}:${index}:${position.id}`};
        const result=await reserveAggregateWorkorderUsage({...command,requestHash:createHash('sha256').update(JSON.stringify(command)).digest('hex')},client);
        if(!['reserved','replay'].includes(result.kind))throw new Error(`Quotation reservation failed: ${result.kind}`);
        remaining=Number((remaining-quantity).toFixed(3));if(remaining<=0)break;
      }
    }
    if(remaining>0) {
      const requestId=randomUUID();
      await client.query(`insert into workorder_part_requests(id,workorder_id,requested_by_user_id,catalog_part_id,raw_query,part_number,normalized_part_number,description,quantity,uom_code,repair_order,fitment_status,approval_status,raw_context) values($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10,'unknown','approved',$11::jsonb)`,[requestId,workorderId,input.createdByUserId,part.catalogPartId,part.partNo,part.partNo.toUpperCase().replace(/[^A-Z0-9]/g,''),part.repairOrder||part.partNo,remaining,part.uomCode,part.repairOrder||'',JSON.stringify({source:'quoted_workorder',quoteRevisionId:input.customerQuote.revisionId,quoteLineId:part.quoteLineId||`part:${index}`,allocationRequired:part.trackingMode==='serialized'})]);
      await client.query(`insert into part_request_events(workorder_id,part_request_id,event_type,actor_user_id,note,metadata) values($1,$2,'submitted',$3,'Approved quoted requirement awaiting stock or exact unit allocation',$4::jsonb)`,[workorderId,requestId,input.createdByUserId,JSON.stringify({source:'quoted_workorder'})]);
    }
  }
}

function addAllocation(allocations, { catalogPartId, uomCode, trackingMode, repairOrder, unitId = null, quantity }) {
  const key = JSON.stringify([catalogPartId, uomCode, trackingMode, repairOrder, unitId]);
  const units = roundHalfUp(parseFinancialDecimal(String(quantity), { maximumIntegerDigits: 15 }), 3);
  allocations.set(key, (allocations.get(key) || 0n) + units);
}

function confirmedQuoteAllocations(form, quote, parts) {
  if (form.repairTaxConfirmed !== true || form.partsTaxKind !== 'replacement_parts'
    || quote.snapshot?.sourceEvidence?.kind !== 'draft') return null;
  const partLines = quote.snapshot.lines.filter(line => line.type === 'part' || isQuotedCatalogLaborLine(line));
  if (!partLines.length || partLines.length !== parts.length) return null;
  const laborLine = quote.snapshot.lines.find(line => line.id === 'labor' && line.type === 'labor' && line.source?.kind !== 'inventory_part');
  if (laborLine && (laborLine.source?.repairTaxConfirmed !== true
    || laborLine.source.laborTaxKind !== form.laborTaxKind || !laborLine.source.taxPolicyVersion)) return null;

  const expected = new Map();
  for (const [index, part] of parts.entries()) {
    const line = partLines.find(candidate => candidate.id === (part.quoteLineId || `part:${index}`));
    if (line?.source?.kind !== 'inventory_part' || line.source.repairTaxConfirmed !== true
      || !line.source.taxPolicyVersion
      || line.source.id !== part.catalogPartId || line.unit !== part.uomCode
      || Number(line.quantity) !== Number(part.qty)
      || line.description !== (part.repairOrder || part.partNo || 'Part')) return null;
    if (isQuotedCatalogLaborLine(line)) {
      if (part.trackingMode !== 'no_stock' || line.source.laborTaxKind !== form.laborTaxKind) return null;
    } else if (line.source.partsTaxKind !== form.partsTaxKind) return null;
    if (part.trackingMode === 'no_stock') continue;
    const identity = { ...part, repairOrder: part.repairOrder || '' };
    if (part.trackingMode === 'serialized') {
      if (part.serializedUnitIds?.length !== Number(part.qty)
        || new Set(part.serializedUnitIds).size !== part.serializedUnitIds.length) return null;
      for (const unitId of part.serializedUnitIds) addAllocation(expected, { ...identity, unitId, quantity: 1 });
    } else {
      addAllocation(expected, { ...identity, quantity: part.qty });
    }
  }
  return expected.size ? expected : null;
}

async function restoreConfirmedQuotationTax(client, { companyId, workorderId, locationId, assetId, expected }) {
  const { rows } = await client.query(
    `select location_id, catalog_part_id, uom_code, tracking_mode, repair_order, status,
            quantity + adjustment_total quantity, null::uuid unit_id, null::uuid asset_id
       from workorder_aggregate_part_usages where company_id=$1 and workorder_id=$2
     union all
     select location_id, catalog_part_id, uom_code, 'serialized', repair_order, status,
            1::numeric, unit_id, asset_id
       from workorder_serialized_part_usages where company_id=$1 and workorder_id=$2`,
    [companyId, workorderId],
  );
  const actual = new Map();
  for (const row of rows) {
    if (row.location_id !== locationId || row.status !== 'reserved'
      || (row.unit_id && row.asset_id !== assetId)) return;
    addAllocation(actual, {
      catalogPartId: row.catalog_part_id, uomCode: row.uom_code, trackingMode: row.tracking_mode,
      repairOrder: row.repair_order, unitId: row.unit_id, quantity: row.quantity,
    });
  }
  if (actual.size !== expected.size || [...actual].some(([key, quantity]) => expected.get(key) !== quantity)) return;
  // Only the original, confirmed ordinary repair with exactly its quoted parts
  // can carry its confirmation through initial inventory reservation.
  await client.query(
    `update operational_workorders
        set form_data = form_data || '{"partsTaxKind":"replacement_parts","repairTaxConfirmed":true}'::jsonb
      where company_id=$1 and id=$2`,
    [companyId, workorderId],
  );
}

export async function reserveCreatedQuotationWorkorder(client, { companyId, workorderId, actorId }) {
  const { rows: [row] } = await client.query(
    'select asset_id, location_id, form_data from operational_workorders where company_id=$1 and id=$2 for update',
    [companyId, workorderId],
  );
  const quote = row?.form_data?.customerQuote;
  if (quote?.version !== 1) return;
  const parts = quote.plannedParts || [];
  const expected = confirmedQuoteAllocations(row.form_data, quote, parts);
  await reserveQuotationParts(client, {
    workorderId, parts,
    input: { companyId, locationId: row.location_id, createdByUserId: actorId, createdByRole: 'office', customerQuote: quote },
  });
  if (row.form_data.repairTaxConfirmed !== true || !parts.some(part => part.trackingMode !== 'no_stock')) return;
  const shortage = await client.query(
    "select 1 from workorder_part_requests where workorder_id=$1 and approval_status='approved' limit 1",
    [workorderId],
  );
  if (shortage.rowCount) {
    // No usage trigger runs when every requested part is out of stock.
    await client.query(
      `update operational_workorders
          set form_data = form_data - 'partsTaxKind' - 'repairTaxConfirmed',
              progress_version = progress_version + 1
        where company_id=$1 and id=$2 and (form_data ? 'partsTaxKind' or form_data ? 'repairTaxConfirmed')`,
      [companyId, workorderId],
    );
    return;
  }
  if (expected) {
    await restoreConfirmedQuotationTax(client, {
      companyId, workorderId, locationId: row.location_id, assetId: row.asset_id, expected,
    });
  }
}

// Exact unit selections have one authoritative, schema-validated representation.
// Raw nested IDs are display data and must never authorize reservations.
export function quotationUnitIds(part, selection) {
  if(!selection)return [];
  if(selection.catalogPartId!==part.catalogPartId || selection.unitIds.length!==Number(part.qty)) throw new AuthError(422,'WORKORDER_SERIALIZED_SELECTION_INVALID','Choose exactly the quoted serialized quantity.');
  return [...selection.unitIds];
}
