import { AuthError } from '../../auth/errors.js';
import { resolveAuthConfig } from '../../auth/config.js';
import { getPool } from '../../db/pool.js';
import { getAskRun } from '../../db/repositories/ask.repo.js';
import { getPin } from '../../db/repositories/ask-pins.repo.js';
import { createSmtpMailer } from '../../email/smtp.js';
import { currentAskContext } from './ask-access.js';
import { authorizePinnedRun, resolvePinnedDates } from './ask-pins.service.js';
import { authorizeConversation, executeAskQuestion, readSavedAskReport } from './ask-service.js';

const missing = () => new AuthError(404, 'SHARED_REPORT_NOT_FOUND', 'This report is unavailable.');
const forbidden = () => new AuthError(403, 'SHARED_REPORT_FORBIDDEN', 'You do not have that permission on this report.');
const changed = () => new AuthError(409, 'SHARED_REPORT_CHANGED', 'A teammate updated this report. Reopen it before applying your changes.');
const unavailable = (message) => new AuthError(422, 'SHARED_REPORT_UNAVAILABLE', message);

function metadata(row) {
  return { id: row.id, name: row.name, companyId: row.company_id, role: row.role, version: row.version };
}
function scope(row, plan = row.plan) {
  return { companyId: row.company_id, locationIds: plan.locationIds };
}
function resolvedPlan(row, dependencies) {
  return { ...row.plan, period: resolvePinnedDates(row.date_policy, row.plan.timezone, dependencies.now?.()) };
}
function publicReport(report, name) {
  const { definition, ...view } = report;
  return { ...view, title: name };
}
function checkVersion(row, version) {
  if (row.version !== version) throw changed();
}

async function transaction(pool, operation) {
  const db = await pool.connect();
  try {
    await db.query('begin');
    await db.query("set local lock_timeout = '5s'");
    const result = await operation(db);
    await db.query('commit');
    return result;
  } catch (error) {
    await db.query('rollback');
    throw error;
  } finally {
    db.release();
  }
}

export function sharedReports(context, options = {}) {
  const pool = options.pool || getPool();
  const dependencies = { ...options, pool };
  const actorId = context.actor.id;
  const base = `select r.*, v.plan, v.date_policy,
      case when r.owner_id=$1 then 'owner' else m.role end as role
    from ask_shared_reports r
    join ask_shared_report_revisions v on v.report_id=r.id and v.version=r.version
    left join ask_shared_report_members m on m.report_id=r.id and m.user_id=$1 and m.revoked_at is null
    where (r.owner_id=$1 or m.user_id is not null)`;
  const auth = (row, who, plan, db) => authorizeConversation(scope(row,plan),who,{
    ...dependencies, ...(db ? { authorizationClient:db } : {}), financial:true, plans:[plan],
  });
  const current = async (id, db = pool) => {
    const live = await currentAskContext(id, db);
    if (!live) throw missing();
    return live;
  };
  async function get(id, mode = 'view', db = pool, locked = false) {
    // Lock the header first, then read a fresh revision and membership snapshot.
    if (locked) await db.query('select id from ask_shared_reports where id=$1 for update',[id]);
    const row = (await db.query(base+' and r.id=$2',[actorId,id])).rows[0];
    if (!row) throw missing();
    const live = await current(actorId, db);
    await auth(row,live,row.plan,locked ? db : undefined);
    if (mode==='owner' && row.role!=='owner' || mode==='edit' && row.role==='view') throw forbidden();
    return { row, live };
  }
  async function render(row, live) {
    const plan = resolvedPlan(row,dependencies);
    const report = await readSavedAskReport(plan,row.company_id,live,dependencies);
    if (report.type==='unavailable' || report.requiredField) throw unavailable(report.text || 'This report is unavailable.');
    return publicReport(report,row.name);
  }
  async function checkedView(id, expectedVersion) {
    const {row,live} = await get(id);
    if (expectedVersion!==undefined) checkVersion(row,expectedVersion);
    const report = await render(row,live);
    checkVersion((await get(id)).row,row.version);
    return {shared:metadata(row),report};
  }
  async function afterSave(id, shared) {
    try {
      return await checkedView(id,shared.version);
    } catch {
      // The definition is already committed. Do not report a failed save or
      // return report data that could have lost authorization during refresh.
      return {shared,report:null};
    }
  }
  async function auditScope(row, plan, db) {
    if (plan.locationIds.some(id=>!row.location_ids.includes(id))) {
      throw unavailable('Choose shops already included in this shared report.');
    }
    const members = (await db.query(
      'select user_id from ask_shared_report_members where report_id=$1 and revoked_at is null',[row.id],
    )).rows;
    for (const id of new Set([row.owner_id,...members.map(item=>item.user_id)])) {
      try {
        await auth(row,await current(id,db),plan,db);
      } catch (error) {
        if (![403,404].includes(error.statusCode)) throw error;
        throw new AuthError(409,'SHARED_REPORT_MEMBER_SCOPE','A collaborator cannot access the proposed report. Review its scope or sharing access.');
      }
    }
  }
  async function writeRevision(row, plan, policy, db) {
    await auditScope(row,plan,db);
    const version=row.version+1;
    await db.query('insert into ask_shared_report_revisions(report_id,version,actor_id,plan,date_policy) values($1,$2,$3,$4,$5)',
      [row.id,version,actorId,plan,policy]);
    await db.query('update ask_shared_reports set version=$2 where id=$1',[row.id,version]);
    await db.query('delete from ask_shared_report_previews where report_id=$1',[row.id]);
    return version;
  }
  return {
    view:checkedView,
    async recheck(id, version) {
      checkVersion((await get(id)).row,version);
    },
    async list(companyId) {
      const live = await current(actorId);
      const rows = (await pool.query(base+' and r.company_id=$2 order by r.created_at desc limit 100',[actorId,companyId])).rows;
      const visible=[];
      for (const row of rows) {
        try { await auth(row,live,row.plan); visible.push(metadata(row)); }
        catch (error) { if (![403,404].includes(error.statusCode)) throw error; }
      }
      return visible;
    },
    async create(runId) {
      const source = await getAskRun(runId,actorId,pool);
      if (!source) throw missing();
      if (source.status!=='complete' || source.result?.type!=='report' || !source.result.plan || !source.result.report) {
        throw unavailable('Choose a completed Ask report to share.');
      }
      const live = await current(actorId);
      await authorizePinnedRun(source,live,dependencies);
      const plan = source.result.plan;
      await authorizeConversation(source,live,{...dependencies,financial:true,plans:[plan]});
      const pinId = source.input_context?.pinnedExecution?.pinId;
      const pin = pinId ? await getPin(pinId,actorId,pool) : null;
      if (pinId && !pin) throw missing();
      const policy = pin?.date_policy?.kind==='rolling' && !plan.comparisonPeriod
        ? pin.date_policy : {kind:'fixed',period:plan.period};
      const sourceId = pinId || runId;
      const name = String(pin?.name || source.result.report.title || 'Shared report').slice(0,100);
      const id = await transaction(pool,async db => {
        const result = await db.query(
          `insert into ask_shared_reports(owner_id,company_id,source_id,name,location_ids)
           values($1,$2,$3,$4,$5) on conflict(owner_id,source_id) do nothing returning id`,
          [actorId,source.company_id,sourceId,name,plan.locationIds],
        );
        if (!result.rowCount) return (await db.query(
          'select id from ask_shared_reports where owner_id=$1 and source_id=$2',[actorId,sourceId],
        )).rows[0].id;
        const reportId = result.rows[0].id;
        await db.query('insert into ask_shared_report_revisions(report_id,version,actor_id,plan,date_policy) values($1,1,$2,$3,$4)',
          [reportId,actorId,plan,policy]);
        return reportId;
      });
      return metadata((await get(id)).row);
    },
    async members(id) {
      await get(id,'owner');
      return (await pool.query(
        `select m.user_id as "userId", a.email, m.role
         from ask_shared_report_members m join user_profiles u on u.id=m.user_id
         join auth_user a on a.id=u.auth_user_id
         where m.report_id=$1 and m.revoked_at is null order by lower(a.email)`,[id],
      )).rows;
    },
    async grant(id, input) {
      const recipient = await transaction(pool,async db => {
        const {row} = await get(id,'owner',db,true);
        const match = (await db.query(
          `select u.id, a.email from user_profiles u join auth_user a on a.id=u.auth_user_id
           join user_company_memberships cm on cm.user_id=u.id and cm.company_id=$2 and cm.active=true
           where lower(a.email)=lower($1) and u.active and u.deleted_at is null and not a.banned limit 2`,
          [input.email,row.company_id],
        )).rows;
        if (match.length!==1 || match[0].id===actorId) {
          throw new AuthError(404,'SHARED_REPORT_RECIPIENT_NOT_FOUND','Choose another active teammate with access to this report.');
        }
        try { await auth(row,await current(match[0].id,db),row.plan,db); }
        catch (error) {
          if (![403,404].includes(error.statusCode)) throw error;
          throw unavailable('Choose a teammate with access to this report’s data.');
        }
        const existing = (await db.query('select 1 from ask_shared_report_members where report_id=$1 and user_id=$2 and revoked_at is null',[id,match[0].id])).rowCount;
        if (!existing && (await db.query('select 1 from ask_shared_report_members where report_id=$1 and revoked_at is null limit 25',[id])).rowCount>=25) {
          throw unavailable('This report already has 25 collaborators.');
        }
        await db.query(
          `insert into ask_shared_report_members(report_id,user_id,role) values($1,$2,$3)
           on conflict(report_id,user_id) do update set role=excluded.role, changed_at=now(), revoked_at=null`,
          [id,match[0].id,input.role],
        );
        return match[0].email;
      });
      if (!input.notify) return 'none';
      const mailer=dependencies.mailer || createSmtpMailer();
      if (!mailer.enabled) return 'not_configured';
      const link=new URL('/',dependencies.baseURL || resolveAuthConfig().baseURL);
      link.search=new URLSearchParams({view:'inventory',adminView:'inventory',inventorySection:'reports',reportTab:'reports',reportShared:id});
      try {
        const result=await mailer.send({to:recipient,subject:'A teammate shared a report with you',text:`Sign in to open the shared report:\n${link.href}`});
        return result?.accepted?.some(email=>typeof email==='string' && email.toLowerCase()===recipient.toLowerCase()) ? 'accepted' : 'failed';
      } catch {
        return 'failed';
      }
    },
    async revoke(id, userId) {
      await transaction(pool,async db => {
        await get(id,'owner',db,true);
        await db.query('update ask_shared_report_members set revoked_at=now(),changed_at=now() where report_id=$1 and user_id=$2 and revoked_at is null',[id,userId]);
        await db.query('delete from ask_shared_report_previews where report_id=$1 and actor_id=$2',[id,userId]);
      });
    },
    async preview(id, input) {
      const {row,live} = await get(id,'edit');
      checkVersion(row,input.version);
      const plan=resolvedPlan(row,dependencies);
      const result=await executeAskQuestion({
        companyId:row.company_id,locationIds:plan.locationIds,timezone:plan.timezone,text:input.question,
        input_context:{priorPlan:plan},
      },live,{...dependencies,sharedReportLocations:row.location_ids});
      if (result.type!=='report') return {message:result.type==='clarification' ? result.text : 'Ask for a supported change to this report.'};
      const next=result.plan;
      const samePeriod=next.period.from===plan.period.from && next.period.to===plan.period.to;
      const policy=samePeriod && !next.comparisonPeriod ? row.date_policy : {kind:'fixed',period:next.period};
      const previewId=await transaction(pool,async db => {
        const latest=(await get(id,'edit',db,true)).row;
        checkVersion(latest,input.version);
        await auditScope(latest,next,db);
        return (await db.query(
          `insert into ask_shared_report_previews(report_id,actor_id,version,plan,date_policy)
           values($1,$2,$3,$4,$5)
           on conflict(report_id,actor_id) do update set id=gen_random_uuid(), version=excluded.version,
             plan=excluded.plan,date_policy=excluded.date_policy,created_at=now() returning id`,
          [id,actorId,row.version,next,policy],
        )).rows[0].id;
      });
      return {previewId,report:publicReport(result.report,row.name)};
    },
    async apply(id, input) {
      const shared=await transaction(pool,async db => {
        const {row}=await get(id,'edit',db,true);
        checkVersion(row,input.version);
        const preview=(await db.query(
          `select plan,date_policy from ask_shared_report_previews
           where id=$1 and report_id=$2 and actor_id=$3 and version=$4 and created_at>now()-interval '30 minutes'`,
          [input.previewId,id,actorId,row.version],
        )).rows[0];
        if (!preview) throw new AuthError(409,'SHARED_PREVIEW_EXPIRED','Preview this change again before applying it.');
        const version=await writeRevision(row,preview.plan,preview.date_policy,db);
        return metadata({...row,version});
      });
      return afterSave(id,shared);
    },
    async history(id) {
      await get(id);
      return (await pool.query(
        `select v.version, u.display_name as actor, v.created_at as "createdAt"
         from ask_shared_report_revisions v join user_profiles u on u.id=v.actor_id
         where v.report_id=$1 order by v.version desc`,[id],
      )).rows;
    },
    async restore(id, input) {
      const shared=await transaction(pool,async db => {
        const {row}=await get(id,'edit',db,true);
        checkVersion(row,input.version);
        const previous = (await db.query('select plan,date_policy from ask_shared_report_revisions where report_id=$1 and version=$2',[id,input.revision])).rows[0];
        if (!previous) throw missing();
        const version=await writeRevision(row,previous.plan,previous.date_policy,db);
        return metadata({...row,version});
      });
      return afterSave(id,shared);
    },
  };
}
