import { createHash, createHmac, randomBytes } from "node:crypto";
import { getPool } from "../pool.js";
import {
  createCustomerDocumentGrant,
  viewCustomerDocumentGrant,
  recordCustomerDocumentResponse,
} from "./customer-documents.repo.js";
import { readCustomerPortalDocument } from "../../modules/customer-documents/customer-documents.service.js";
import {
  publicHistoricalInvoice,
  publicHistoryEntry,
} from "../../modules/customer-repair-portal/customer-truck-report.public.js";
export const repairHash = (value) =>
  createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value))
    .digest("hex");
const unavailable = () =>
  Object.assign(new Error("Customer repair link unavailable"), {
    code: "CUSTOMER_REPAIR_UNAVAILABLE",
  });
const conflict = () =>
  Object.assign(new Error("Repair request conflicts with current record"), {
    code: "CUSTOMER_REPAIR_CONFLICT",
  });
async function transaction(deps, fn) {
  if (deps.client) return fn(deps.client);
  const client = await (deps.pool || getPool()).connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
function grantView(row) {
  return {
    id: row.id,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at || null,
    includesTruckReport: row.includes_truck_report === true,
  };
}
const truckReportIneligible = () => Object.assign(new Error("Truck report scope requires a canonical unit and customer."), {
  code: "CUSTOMER_TRUCK_REPORT_INELIGIBLE",
});
export async function createRepairGrant(input, deps = {}) {
  return transaction(deps, async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `repair-create:${input.companyId}:${input.actorId}:${input.idempotencyKey}`,
    ]);
    const prior = (
      await client.query(
        "select * from customer_repair_access_grants where company_id=$1 and issued_by_user_id=$2 and idempotency_key=$3",
        [input.companyId, input.actorId, input.idempotencyKey],
      )
    ).rows[0];
    if (prior) {
      if (prior.request_hash !== input.requestHash) throw conflict();
      return { grant: grantView(prior), rawToken: null, replayed: true };
    }
    const source = (await client.query(
      `select wo.asset_id,customer.id customer_account_id
         from operational_workorders wo
         left join customer_directory_customers customer
           on customer.company_id=wo.company_id
          and customer.id::text=wo.form_data->>'customerAccountId'
        where wo.company_id=$1 and wo.location_id=$2 and wo.id=$3
        for share of wo`,
      [input.companyId, input.locationId, input.workorderId],
    )).rows[0];
    if (!source) throw unavailable();
    if (input.includeTruckReport) {
      if (!source.asset_id || !source.customer_account_id) throw truckReportIneligible();
      const asset = await lockReportAsset(client, input.companyId, source.asset_id);
      if (!assetMatchesCustomer(asset, source.customer_account_id)) throw truckReportIneligible();
    }
    const token = randomBytes(32).toString("base64url");
    const row = (
      await client.query(
        `insert into customer_repair_access_grants(company_id,location_id,workorder_id,token_hash,token_hint,issued_by_user_id,expires_at,idempotency_key,request_hash,includes_truck_report,report_asset_id,report_customer_account_id,recipient_scope_recorded,recipient_customer_account_id)
         values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true,$13) returning *`,
        [
          input.companyId,
          input.locationId,
          input.workorderId,
          repairHash(token),
          token.slice(-8),
          input.actorId,
          input.expiresAt,
          input.idempotencyKey,
          input.requestHash,
          input.includeTruckReport === true,
          input.includeTruckReport ? source.asset_id : null,
          input.includeTruckReport ? source.customer_account_id : null,
          source.customer_account_id,
        ],
      )
    ).rows[0];
    return { grant: grantView(row), rawToken: token, replayed: false };
  });
}
export async function revokeRepairGrant(input, deps = {}) {
  return transaction(deps, async (client) => {
    const grant = (
      await client.query(
        "select * from customer_repair_access_grants where company_id=$1 and location_id=$2 and workorder_id=$3 and id=$4 for update",
        [input.companyId, input.locationId, input.workorderId, input.grantId],
      )
    ).rows[0];
    if (!grant) throw unavailable();
    await client.query(
      "update customer_repair_access_grants set revoked_at=coalesce(revoked_at,now()),revoked_by_user_id=coalesce(revoked_by_user_id,$2) where id=$1",
      [grant.id, input.actorId],
    );
    await client.query(
      `update customer_document_access_grants set revoked_at=coalesce(revoked_at,now()),revoked_by_user_id=coalesce(revoked_by_user_id,$2),revocation_reason=coalesce(revocation_reason,'Repair link revoked') where id in(select revision_grant_id from customer_repair_revision_grants where repair_grant_id=$1)`,
      [grant.id, input.actorId],
    );
    return { revoked: true };
  });
}
async function lockReportAsset(client, companyId, assetId) {
  return (await client.query(
    `select unit_no,name asset_name,unit_type,vin,license_plate,customer_account_id
       from assets where company_id=$1 and id=$2 for share`,
    [companyId, assetId],
  )).rows[0];
}
function assetMatchesCustomer(asset, customerId) {
  return asset && (asset.customer_account_id === null || asset.customer_account_id === customerId);
}
async function legacyRepairRecipient(client, grant) {
  // Older job-only grants lack a stored recipient. Only a revision that
  // already existed at issuance can establish a directory customer.
  const issued = (await client.query(
    `select r.recipient_snapshot->>'customerId' customer_id
       from customer_documents d
       join customer_document_revisions r on r.company_id=d.company_id and r.document_id=d.id
      where d.company_id=$1 and d.location_id=$2 and d.workorder_id=$3
        and r.issued_at <= (select issued_at from customer_repair_access_grants where id=$4)
      order by r.issued_at desc,r.revision_number desc,r.id desc limit 1`,
    [grant.company_id, grant.location_id, grant.workorder_id, grant.id],
  )).rows[0];
  return issued?.customer_id ?? null;
}
async function lockRepair(client, rawToken, { requireTruckReport = false } = {}) {
  const grant = (
    await client.query(
      "select * from customer_repair_access_grants where token_hash=$1 for update",
      [repairHash(rawToken)],
    )
  ).rows[0];
  if (
    !grant ||
    (requireTruckReport && !grant.includes_truck_report) ||
    grant.revoked_at ||
    new Date(grant.expires_at).getTime() <= Date.now()
  )
    throw unavailable();
  const workorder = (
    await client.query(
      `select wo.id,wo.status,wo.updated_at,wo.form_data,wo.asset_id
         from operational_workorders wo
        where wo.company_id=$1 and wo.location_id=$2 and wo.id=$3
        for update of wo`,
      [grant.company_id, grant.location_id, grant.workorder_id],
    )
  ).rows[0];
  if (!workorder) throw unavailable();
  const customerId = workorder.form_data?.customerAccountId || null;
  let asset;
  if (grant.includes_truck_report) {
    if (workorder.asset_id !== grant.report_asset_id || customerId !== grant.report_customer_account_id) {
      throw unavailable();
    }
    asset = await lockReportAsset(client, grant.company_id, grant.report_asset_id);
    if (!assetMatchesCustomer(asset, customerId)) throw unavailable();
  }
  // Staff financial transactions lock the Workorder before its documents.
  // Use the same order here and keep document locks across response delegation.
  await client.query(
    "select id from customer_documents where company_id=$1 and location_id=$2 and workorder_id=$3 order by id for update",
    [grant.company_id, grant.location_id, grant.workorder_id],
  );
  if (!grant.includes_truck_report) {
    const recipientId = grant.recipient_scope_recorded
      ? grant.recipient_customer_account_id
      : await legacyRepairRecipient(client, grant);
    if (recipientId !== customerId) throw unavailable();
  }
  return { grant, workorder, asset, customerId };
}
async function revisions(client, scope) {
  return (
    await client.query(
      `select revision.*,document.document_type,document.document_number,
              case when document.document_type='invoice' then coalesce(terminal.event_type,'issued') end as invoice_status
         from customer_documents document
         join customer_document_revisions revision
           on revision.company_id=document.company_id and revision.document_id=document.id
         left join lateral (
           select event.event_type from customer_document_events event
            where document.document_type='invoice' and event.company_id=document.company_id
              and event.revision_id=revision.id and event.event_type in ('voided','superseded')
            order by event.created_at desc,event.id desc limit 1
         ) terminal on true
        where document.company_id=$1 and document.location_id=$2 and document.workorder_id=$3
        order by revision.issued_at desc,revision.revision_number desc,revision.id desc`,
      [scope.company_id, scope.location_id, scope.workorder_id],
    )
  ).rows;
}
async function recipientRevisions(client, { grant, customerId }) {
  const rows = await revisions(client, grant);
  const belongsToRecipient = (revision) => (revision.recipient_snapshot?.customerId ?? null) === customerId;
  const history = rows.filter(belongsToRecipient);
  const latestByType = new Map();
  for (const row of rows) {
    if (!latestByType.has(row.document_type)) latestByType.set(row.document_type, row);
  }
  const current = [...latestByType.values()].filter(belongsToRecipient);
  return { history, current };
}
async function childGrant(client, parent, rawToken, revision) {
  const token = createHmac("sha256", rawToken)
    .update(`customer-repair-revision:${revision.id}`)
    .digest("base64url");
  const command = {
    companyId: parent.company_id,
    locationId: parent.location_id,
    revisionId: revision.id,
    actorId: parent.issued_by_user_id,
    expiresAt: new Date(parent.expires_at).toISOString(),
    idempotencyKey: `repair:${parent.id}:${revision.id}`,
  };
  const result = await createCustomerDocumentGrant(
    { ...command, requestHash: repairHash(command) },
    { client, tokenFactory: () => token },
  );
  await client.query(
    "insert into customer_repair_revision_grants(repair_grant_id,revision_grant_id) values($1,$2) on conflict do nothing",
    [parent.id, result.grant.id],
  );
  return token;
}
export async function readRepairPortal(input, deps = {}) {
  return transaction(deps, async (client) => {
    const scope = await lockRepair(client, input.rawToken);
    const { grant, workorder } = scope;
    const { history, current } = await recipientRevisions(client, scope);
    const documents = { estimate: null, invoice: null };
    for (const revision of current) {
      const child = await childGrant(client, grant, input.rawToken, revision);
      const result = await readCustomerPortalDocument(
        child,
        { idempotencyKey: `repair-view:${grant.id}:${revision.id}` },
        {
          readGrant: (command) =>
            viewCustomerDocumentGrant(command, { client, parentRepairGrantId: grant.id }),
          paymentQuery: client.query.bind(client),
        },
      );
      documents[revision.document_type] = {
        revisionId: revision.id,
        documentId: revision.document_id,
        ...result,
        canRespond: result.grant.responseEligible === true,
        response: result.document.response,
      };
    }
    await client.query(
      "update customer_repair_access_grants set last_used_at=now() where id=$1",
      [grant.id],
    );
    return {
      workorder: {
        id: workorder.id,
        status: workorder.status,
        updatedAt: workorder.updated_at,
        unit: documents.estimate?.document?.unit ||
          documents.invoice?.document?.unit || {
            label: String(workorder.form_data?.unitNumber || "Vehicle"),
          },
      },
      documents,
      history: history.map((row) => ({
        revisionId: row.id,
        documentId: row.document_id,
        type: row.document_type,
        ...(row.invoice_status ? { invoiceStatus: row.invoice_status } : {}),
        number: row.document_number,
        revision: row.revision_number,
        issuedAt: row.issued_at,
        total: row.total_amount,
        currency: row.currency,
      })),
      grant: grantView(grant),
      truckReport: grant.includes_truck_report ? {
        enabled: true,
        href: "/api/customer-repair/portal/truck-report",
        exportHref: "/api/customer-repair/portal/truck-report/export",
      } : { enabled: false },
    };
  });
}

function reportCursor(row) {
  return Buffer.from(JSON.stringify({ completedAt: row.cursor_completed_at, id: row.id }), "utf8").toString("base64url");
}

export function decodeTruckReportCursor(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (typeof parsed.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed.id)
      || typeof parsed.completedAt !== "string"
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{1,6}Z$/.test(parsed.completedAt)
      || new Date(parsed.completedAt).toISOString().slice(0, 19) !== parsed.completedAt.slice(0, 19)) throw new Error("invalid");
    return parsed;
  } catch {
    throw Object.assign(new Error("Invalid report page."), { code: "CUSTOMER_TRUCK_REPORT_PAGE_INVALID" });
  }
}

async function truckReportRows(client, grant, { limit = null, cursor = null } = {}) {
  const values = [grant.company_id, grant.location_id, grant.report_asset_id, grant.report_customer_account_id];
  let page = "";
  if (cursor) {
    values.push(cursor.completedAt, cursor.id);
    page = `and (wo.closed_at,wo.id)<($5::timestamptz,$6::uuid)`;
  }
  if (limit !== null) values.push(limit + 1);
  return (await client.query(
    `select wo.id,wo.closed_at,
            to_char(wo.closed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') cursor_completed_at,
            coalesce(mileage.miles,
              case when (wo.form_data->>'mileage') ~ '^[0-9]+([.][0-9]+)?$' then (wo.form_data->>'mileage')::numeric end) mileage_value,
            mileage.observed_at mileage_recorded_at,
            invoice.revision_id invoice_revision_id,invoice.snapshot invoice_snapshot,
            invoice.issued_at invoice_issued_at,invoice.document_number
       from operational_workorders wo
       left join lateral (
         select observation.miles,observation.observed_at
           from asset_mileage_observations observation
          where observation.company_id=wo.company_id and observation.asset_id=wo.asset_id
            and observation.workorder_id=wo.id
          order by observation.observed_at desc,observation.recorded_at desc,observation.id desc limit 1
       ) mileage on true
       left join lateral (
         select latest.id revision_id,latest.snapshot,latest.issued_at,latest.document_number
           from (
             select revision.*,document.document_number
               from customer_documents document
               join customer_document_revisions revision
                 on revision.company_id=document.company_id and revision.document_id=document.id
              where document.company_id=wo.company_id and document.location_id=wo.location_id
                and document.workorder_id=wo.id and document.document_type='invoice'
              order by revision.revision_number desc,revision.id desc limit 1
           ) latest
          where latest.recipient_snapshot->>'customerId'=$4::uuid::text
            and not exists (
            select 1 from customer_document_events terminal
             where terminal.company_id=latest.company_id and terminal.revision_id=latest.id
               and terminal.event_type in ('voided','superseded')
          )
       ) invoice on true
      where wo.company_id=$1 and wo.location_id=$2 and wo.asset_id=$3
        and wo.form_data->>'customerAccountId'=$4::uuid::text
        and wo.status in ('closed','odoo_entered') and wo.closed_at is not null
        ${page}
      order by wo.closed_at desc,wo.id desc
      ${limit === null ? "" : `limit $${values.length}`}`,
    values,
  )).rows;
}

function reportAsset(asset) {
  return {
    label: asset.unit_no || asset.asset_name || "Vehicle",
    type: asset.unit_type || "Vehicle",
    vinLast6: asset.vin ? String(asset.vin).slice(-6) : null,
    plate: asset.license_plate || null,
  };
}

export async function readCustomerTruckReport(input, deps = {}) {
  return transaction(deps, async (client) => {
    const { grant, workorder, asset } = await lockRepair(client, input.rawToken, { requireTruckReport: true });
    const rows = await truckReportRows(client, grant, { limit: input.limit, cursor: input.cursor });
    const hasMore = rows.length > input.limit;
    const visible = rows.slice(0, input.limit);
    await client.query("update customer_repair_access_grants set last_used_at=now() where id=$1", [grant.id]);
    return {
      asset: reportAsset(asset),
      currentRepair: { id: workorder.id, status: workorder.status, updatedAt: workorder.updated_at },
      coverage: {
        asOf: new Date().toISOString(),
        scope: "completed_native_workorders",
        notice: "Completed services recorded by this shop for this customer and unit only. Other service may not be included.",
        hasMore,
        nextCursor: hasMore ? reportCursor(visible.at(-1)) : null,
      },
      history: visible.map(publicHistoryEntry),
    };
  });
}

export async function readCustomerTruckReportExport(input, deps = {}) {
  return transaction(deps, async (client) => {
    const { grant, workorder, asset } = await lockRepair(client, input.rawToken, { requireTruckReport: true });
    const rows = await truckReportRows(client, grant);
    return {
      asset: reportAsset(asset),
      currentRepair: { id: workorder.id, status: workorder.status, updatedAt: workorder.updated_at },
      coverage: {
        asOf: new Date().toISOString(), scope: "completed_native_workorders",
        notice: "Completed services recorded by this shop for this customer and unit only. Other service may not be included.",
        hasMore: false, nextCursor: null,
      },
      history: rows.map(publicHistoryEntry),
    };
  });
}

export async function readCustomerTruckReportDocument(input, deps = {}) {
  return transaction(deps, async (client) => {
    const { grant } = await lockRepair(client, input.rawToken, { requireTruckReport: true });
    const row = (await client.query(
      `select revision.snapshot
         from customer_document_revisions revision
         join customer_documents document
           on document.company_id=revision.company_id and document.id=revision.document_id
         join operational_workorders wo
           on wo.company_id=document.company_id and wo.location_id=document.location_id and wo.id=document.workorder_id
        where revision.id=$1 and document.company_id=$2 and document.location_id=$3
          and document.document_type='invoice' and wo.asset_id=$4
          and wo.form_data->>'customerAccountId'=$5::uuid::text
          and revision.recipient_snapshot->>'customerId'=$5::uuid::text
          and wo.status in ('closed','odoo_entered') and wo.closed_at is not null
          and not exists (
            select 1 from customer_document_events terminal
             where terminal.company_id=revision.company_id and terminal.revision_id=revision.id
               and terminal.event_type in ('voided','superseded')
          )
          and not exists (
            select 1 from customer_document_revisions newer
             where newer.company_id=revision.company_id and newer.document_id=revision.document_id
               and newer.revision_number>revision.revision_number
          )`,
      [input.revisionId, grant.company_id, grant.location_id, grant.report_asset_id, grant.report_customer_account_id],
    )).rows[0];
    if (!row) throw unavailable();
    return {
      document: publicHistoricalInvoice(row.snapshot),
      grant: { expiresAt: grant.expires_at },
      canRespond: false,
    };
  });
}
export async function respondRepairPortal(input, deps = {}) {
  return transaction(deps, async (client) => {
    const scope = await lockRepair(client, input.rawToken);
    const { grant } = scope;
    const { current } = await recipientRevisions(client, scope);
    const estimate = current.find((row) => row.document_type === "estimate");
    if (!estimate || estimate.id !== input.revisionId) throw conflict();
    const child = await childGrant(client, grant, input.rawToken, estimate);
    const command = {
      rawToken: child,
      responseType: input.response,
      customerName: input.customerName,
      note: input.note || "",
      idempotencyKey: input.idempotencyKey,
    };
    return recordCustomerDocumentResponse(
      { ...command, requestHash: repairHash(command) },
      { client, parentRepairGrantId: grant.id },
    );
  });
}
function messageView(row) {
  return {
    id: row.id,
    senderRole: row.sender_role,
    senderName: row.customer_sender_name || row.sender_name || "Shop team",
    body: row.body,
    createdAt: row.created_at,
    audience: "customer",
    messageType: "normal",
    attachment: null,
  };
}
async function listMessages(client, workorderId, revisionIds = null) {
  return (
    await client.query(
      `select m.id,m.sender_role,m.customer_sender_name,m.body,m.created_at,u.display_name sender_name
         from chat_messages m left join user_profiles u on u.id=m.sender_user_id
        where m.workorder_id=$1 and m.audience='customer'
          and ($2::uuid[] is null or m.customer_document_revision_id=any($2::uuid[]))
        order by m.created_at,m.id`,
      [workorderId, revisionIds],
    )
  ).rows.map(messageView);
}
async function appendMessage(client, scope, revision, input, childId = null) {
  const customer = Boolean(childId);
  const key = `repair:${customer ? scope.id : input.actorId}:${input.idempotencyKey}`;
  const requestHash = repairHash({
    body: input.body,
    customerName: customer ? input.customerName : null,
  });
  const row = (
    await client.query(
      `insert into chat_messages(workorder_id,sender_user_id,sender_role,message_type,body,dedupe_key,audience,customer_document_id,customer_document_revision_id,customer_document_access_grant_id,customer_sender_name,customer_request_hash) values($1,$2,$3,'normal',$4,$5,'customer',$6,$7,$8,$9,$10) on conflict(workorder_id,dedupe_key) where dedupe_key is not null do nothing returning *`,
      [
        scope.workorder_id,
        customer ? null : input.actorId,
        customer ? "customer" : input.actorRole,
        input.body,
        key,
        revision.document_id,
        revision.id,
        childId,
        customer ? input.customerName : null,
        requestHash,
      ],
    )
  ).rows[0];
  if (row) return { message: messageView(row), replayed: false };
  const prior = (
    await client.query(
      "select * from chat_messages where workorder_id=$1 and dedupe_key=$2 and audience='customer'",
      [scope.workorder_id, key],
    )
  ).rows[0];
  if (!prior || prior.customer_request_hash !== requestHash) throw conflict();
  return { message: messageView(prior), replayed: true };
}
export async function readRepairChat(input, deps = {}) {
  return transaction(deps, async (client) => {
    const scope = await lockRepair(client, input.rawToken);
    const { history } = await recipientRevisions(client, scope);
    return { messages: await listMessages(client, scope.grant.workorder_id, history.map((row) => row.id)) };
  });
}
export async function sendRepairChat(input, deps = {}) {
  return transaction(deps, async (client) => {
    const scope = await lockRepair(client, input.rawToken);
    const { grant } = scope;
    const { current } = await recipientRevisions(client, scope);
    const revision = current[0];
    if (!revision) throw conflict();
    const token = await childGrant(client, grant, input.rawToken, revision);
    const child = (
      await client.query(
        "select id from customer_document_access_grants where token_hash=$1",
        [repairHash(token)],
      )
    ).rows[0];
    return appendMessage(client, grant, revision, input, child.id);
  });
}
export async function readRepairStaffChat(input, deps = {}) {
  return transaction(deps, (client) =>
    listMessages(client, input.workorderId).then((messages) => ({ messages })),
  );
}
export async function sendRepairStaffChat(input, deps = {}) {
  return transaction(deps, async (client) => {
    const scope = {
      company_id: input.companyId,
      location_id: input.locationId,
      workorder_id: input.workorderId,
    };
    const revision = (await revisions(client, scope))[0];
    if (!revision) throw conflict();
    return appendMessage(client, scope, revision, input);
  });
}
