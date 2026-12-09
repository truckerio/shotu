import { createHash } from 'node:crypto';
import { getPool } from '../pool.js';
import { AuthError, resourceNotFound } from '../../auth/errors.js';

function conflict(code, message) {
  throw new AuthError(409, code, message);
}

export async function readWorkorderRepairCosts(scope, {client} = {}) {
  const db = client || getPool();
  const params = [scope.companyId,scope.locationId,scope.workorderId];
  // The view and its review token must come from the same database snapshot.
  const {rows:[view]} = await db.query(`
    with job as (
      select status,workorder_repair_cost_fingerprint($1,$2,$3) as fingerprint
      from operational_workorders where company_id=$1 and location_id=$2 and id=$3
    ), events as (
      select id,sequence,kind,evidence_reference as "evidenceReference",amount::text,currency,
        labor_revision_id as "laborRevisionId",vendor_name as "vendorName",bill_reference as "billReference",
        bill_line as "billLine",reverses_id as "reversesId",corrects_id as "correctsId",coverage,
        created_at as "createdAt",source_fingerprint
      from workorder_repair_cost_events where company_id=$1 and location_id=$2 and workorder_id=$3
    ), latest as (
      select kind,sequence,source_fingerprint from events order by sequence desc limit 1
    ), labor as (
      select r.id,e.minutes,e.work_date::text as date,mechanic.display_name as mechanic
      from workorder_labor_entries e join user_profiles mechanic on mechanic.id=e.mechanic_user_id
      join workorder_labor_entry_revisions r on r.company_id=e.company_id and r.workorder_id=e.workorder_id
        and r.entry_id=e.id and r.version=e.version
      where e.company_id=$1 and e.workorder_id=$3
    )
    select coalesce(latest.sequence,0) as version,job.fingerprint as "sourceFingerprint",
      coalesce(latest.kind='review' and latest.source_fingerprint=job.fingerprint,false) as "coverageCurrent",
      job.status in ('closed','odoo_entered') as writable,
      coalesce((select jsonb_agg(labor order by date,id) from labor),'[]'::jsonb) as labor,
      coalesce((select jsonb_agg(to_jsonb(events)-'source_fingerprint' order by sequence desc) from events),'[]'::jsonb) as events
    from job left join latest on true`,params);
  if (!view) throw resourceNotFound('Workorder');
  return view;
}

export async function appendWorkorderRepairCost(scope, input, {pool = getPool()} = {}) {
  const client = await pool.connect();
  const params = [scope.companyId,scope.locationId,scope.workorderId];
  const hash = createHash('sha256').update(JSON.stringify({ ...input, requestId:undefined })).digest('hex');
  try {
    await client.query('begin');
    const {rows:[job]} = await client.query(`select status from operational_workorders
      where company_id=$1 and location_id=$2 and id=$3 for update`,params);
    if (!job) throw resourceNotFound('Workorder');
    const {rows:[existing]} = await client.query(`select request_hash from workorder_repair_cost_events
      where company_id=$1 and location_id=$2 and workorder_id=$3 and request_id=$4`,[...params,input.requestId]);
    if (existing) {
      if (existing.request_hash!==hash) conflict('REPAIR_COST_REPLAY_MISMATCH','This request ID was used for different evidence.');
    } else {
      if (!['closed','odoo_entered'].includes(job.status)) conflict('REPAIR_COST_WORKORDER_OPEN','Close the workorder before reviewing actual repair costs.');
      const {rows:[latest]} = await client.query(`select coalesce(max(sequence),0)::integer as version
        from workorder_repair_cost_events where company_id=$1 and location_id=$2 and workorder_id=$3`,params);
      if (latest.version!==input.version) conflict('REPAIR_COST_VERSION_CONFLICT','Repair costs changed. Reload before saving.');
      let amount = input.amount ?? null;
      let currency = input.currency ?? null;
      if (input.kind==='labor') {
        const {rows:[labor]} = await client.query(`select e.id,e.minutes
          from workorder_labor_entries e join workorder_labor_entry_revisions r
            on r.company_id=e.company_id and r.workorder_id=e.workorder_id and r.entry_id=e.id and r.version=e.version
          where e.company_id=$1 and e.workorder_id=$2 and r.id=$3 for share of e`,
        [scope.companyId,scope.workorderId,input.laborRevisionId]);
        if (!labor) conflict('REPAIR_COST_LABOR_CHANGED','Choose a current work-log entry on this workorder.');
        if (labor.minutes===0 && Number(amount)>0) conflict('REPAIR_COST_LABOR_EMPTY','A zero-minute work-log entry cannot carry labor cost.');
      }
      if (input.kind==='vendor_bill') {
        const {rows:[stockBill]} = await client.query(
          'select workorder_repair_cost_stock_bill_match($1,$2,$3) as matched',
          [scope.companyId,input.vendorName,input.billReference],
        );
        if (stockBill.matched) conflict('REPAIR_COST_STOCK_BILL','Purchasing already carries this bill. Its service line cannot be separated from the matched stock evidence.');
      }
      if (input.kind==='vendor_reversal' || input.kind==='vendor_correction') {
        const {rows:[bill]} = await client.query(`select coalesce(correction.amount,bill.amount)::text as amount,
            coalesce(correction.currency,bill.currency) as currency,
            exists(select 1 from workorder_repair_cost_events reversal
              where reversal.company_id=bill.company_id and reversal.workorder_id=bill.workorder_id
                and reversal.kind='vendor_reversal' and reversal.reverses_id=bill.id) as reversed
          from workorder_repair_cost_events bill
          left join lateral (
            select cost.amount,cost.currency from workorder_repair_cost_events cost
            where cost.company_id=bill.company_id and cost.workorder_id=bill.workorder_id
              and cost.kind='vendor_correction' and cost.corrects_id=bill.id
            order by cost.sequence desc limit 1
          ) correction on true
          where bill.company_id=$1 and bill.location_id=$2 and bill.workorder_id=$3 and bill.id=$4 and bill.kind='vendor_bill'`,
        [...params,input.reversesId || input.correctsId]);
        if (!bill) conflict('REPAIR_COST_BILL_NOT_FOUND','Choose a bill line on this workorder.');
        if (bill.reversed) conflict('REPAIR_COST_ALREADY_REVERSED','This bill line has already been reversed.');
        if (input.kind==='vendor_reversal') ({amount,currency}=bill);
      }
      // Compare and append in one statement. Later source changes can only
      // invalidate this stored fingerprint, never substitute new facts.
      const saved = await client.query(`insert into workorder_repair_cost_events
        (company_id,location_id,workorder_id,sequence,kind,created_by,request_id,request_hash,evidence_reference,
          amount,currency,labor_revision_id,vendor_name,bill_reference,bill_line,reverses_id,corrects_id,coverage,source_fingerprint)
        select $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,
          case when $5='review' then $19::text end
        where $5<>'review' or $19::text=workorder_repair_cost_fingerprint($1,$2,$3)
        returning id`,
      [...params,latest.version+1,input.kind,scope.actorId,input.requestId,hash,input.evidenceReference,
        amount,currency,input.laborRevisionId || null,input.vendorName || null,input.billReference || null,
        input.billLine || null,input.reversesId || null,input.correctsId || null,input.coverage || null,input.expectedSourceFingerprint || null]);
      if (!saved.rowCount) conflict('REPAIR_COST_SOURCE_CHANGED','Repair cost evidence changed. Reload it and review again.');
    }
    const result = await readWorkorderRepairCosts(scope,{client});
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    if (error.constraint==='repair_cost_unique_vendor_line') conflict('REPAIR_COST_DUPLICATE_BILL','This vendor bill line already belongs to a workorder.');
    if (error.constraint==='repair_cost_once_reversed') conflict('REPAIR_COST_ALREADY_REVERSED','This bill line has already been reversed.');
    throw error;
  } finally {
    client.release();
  }
}
