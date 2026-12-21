import { randomUUID } from 'node:crypto';
import { getPool } from '../pool.js';

export async function claimAskRun(pool = getPool()) {
  const token = randomUUID();
  await pool.query("update ask_runs set status='failed',progress='Failed',error='{\"code\":\"ASK_ATTEMPTS_EXHAUSTED\",\"message\":\"Ask could not complete this request. Please try again.\"}'::jsonb,completed_at=now(),lease_token=null,lease_until=null where status='working' and lease_until < now() and attempts >= 3");
  const result = await pool.query(`with candidate as (
    select r.id,c.owner_id,c.company_id,c.location_ids,c.context,c.timezone,c.period,c.currency,c.initial_filters,m.body as text,m.choice_id
    from ask_runs r join ask_conversations c on c.id=r.conversation_id join ask_messages m on m.id=r.message_id
    where r.attempts < 3 and
      (r.status='queued' or (r.status='working' and r.lease_until < now()))
      and not exists (select 1 from ask_runs active where active.conversation_id=r.conversation_id and active.id<>r.id and active.status='working' and active.lease_until >= now())
      and not exists (select 1 from ask_runs earlier where earlier.conversation_id=r.conversation_id and earlier.status in ('queued','working','paused') and (earlier.created_at,earlier.id)<(r.created_at,r.id))
    order by r.created_at,r.id for update of r,c skip locked limit 1
  ) update ask_runs r set status='working',progress='Working',lease_token=$1,
      lease_until=now()+interval '90 seconds',attempts=attempts+1,
      input_context=coalesce(r.input_context,jsonb_build_object(
        'failedQuestion',case when candidate.text ~* '^[[:space:]]*what about ' then (select case when p.status='failed' and p.error->>'code'='ASK_PROVIDER_INVALID' then m.body end
          from ask_runs p join ask_messages m on m.id=p.message_id
          where p.conversation_id=r.conversation_id and (p.created_at,p.id)<(r.created_at,r.id)
          order by p.created_at desc,p.id desc limit 1) end,
        'priorPlan',(select p.result->'plan' from ask_runs p where p.conversation_id=r.conversation_id and (p.created_at,p.id)<(r.created_at,r.id) and p.result ? 'plan' order by p.created_at desc,p.id desc limit 1),
        'latest',(select p.result-'report' from ask_runs p where p.conversation_id=r.conversation_id and (p.created_at,p.id)<(r.created_at,r.id) and p.result is not null order by p.created_at desc,p.id desc limit 1)))
    from candidate where r.id=candidate.id
    returning r.*,candidate.owner_id,candidate.company_id,candidate.location_ids,candidate.context,candidate.timezone,candidate.period,candidate.currency,candidate.initial_filters,candidate.text,candidate.choice_id`, [token]);
  const row = result.rows[0];
  return row ? { ...row, leaseToken: row.lease_token, ownerId: row.owner_id, companyId: row.company_id, locationIds: row.location_ids, choiceId: row.choice_id } : null;
}

// Publish the assistant message in the same statement as its final status.
// The UPDATE serializes with pause/resume, so a completion can never do both.
const publishMessage = `
  insert into ask_messages (conversation_id,role,body,run_id,result)
  select conversation_id,'assistant',coalesce(result->>'text',''),id,result
  from updated where result is not null`;

async function settleAskRun(id, token, status, result, error, pool) {
  const settled = await pool.query(`with updated as (
    update ask_runs set
      held_outcome=case when status='paused' then jsonb_build_object('status',$3::text,'result',$4::jsonb,'error',$5::jsonb) end,
      status=case when status='paused' then status else $3 end,
      progress=case when status='paused' then progress when $3='failed' then 'Failed' else 'Finished' end,
      result=case when status<>'paused' then $4 end,
      error=case when status<>'paused' then $5 end,
      completed_at=case when status<>'paused' then now() end,
      lease_token=null,lease_until=null
    where id=$1 and status in ('working','paused') and lease_token=$2 and lease_until > now()
    returning id,conversation_id,result
  ), published as (${publishMessage})
  select id from updated`, [id,token,status,result && JSON.stringify(result),error && JSON.stringify(error)]);
  return Boolean(settled.rowCount);
}

export async function finishAskRun(id, token, result, pool = getPool()) {
  const status = result.type === 'clarification' ? 'needs_clarification'
    : result.type === 'unavailable' ? 'partially_complete' : 'complete';
  return settleAskRun(id,token,status,result,null,pool);
}

export async function failAskRun(id, token, error, pool = getPool()) {
  return settleAskRun(id,token,'failed',null,error,pool);
}

export async function pauseAskRun(id, ownerId, pool = getPool()) {
  return (await pool.query(`update ask_runs r set status='paused',progress='Paused'
    from ask_conversations c where r.id=$1 and c.id=r.conversation_id and c.owner_id=$2
    and c.kind='chat' and r.status in ('queued','working','paused') returning r.*`, [id,ownerId])).rows[0] || null;
}

export async function resumeAskRun(id, ownerId, pool = getPool(), authorizeResult) {
  // Resume a live lease unchanged. An expired lease follows normal recovery.
  const active = await pool.query(`update ask_runs r set
      status=case when lease_token is null then 'queued' else 'working' end,
      progress=case when lease_token is null then 'Queued' else 'Working' end
    from ask_conversations c where r.id=$1 and c.id=r.conversation_id and c.owner_id=$2
    and c.kind='chat' and r.status='paused' and r.held_outcome is null returning r.*`, [id,ownerId]);
  if (active.rowCount) return active.rows[0];

  // Validate without holding a connection across the access checks. Only
  // publish the exact outcome checked, even if a second client acts meanwhile.
  const row = await getAskRun(id,ownerId,pool);
  if (row?.status!=='paused' || !row.held_outcome) return null;
  const {result}=row.held_outcome;
  if (result) await authorizeResult(result);
  const resumed=await pool.query(`with updated as (
    update ask_runs r set status=held_outcome->>'status',
      progress=case when held_outcome->>'status'='failed' then 'Failed' else 'Finished' end,
      result=nullif(held_outcome->'result','null'::jsonb),
      error=nullif(held_outcome->'error','null'::jsonb),
      held_outcome=null,completed_at=now()
    from ask_conversations c where r.id=$1 and c.id=r.conversation_id and c.owner_id=$2
    and c.kind='chat' and r.status='paused' and r.held_outcome=$3::jsonb returning r.*
  ), published as (${publishMessage})
  select * from updated`,[id,ownerId,JSON.stringify(row.held_outcome)]);
  return resumed.rows[0] || null;
}

export async function createAskConversation(ownerId, input, pool = getPool()) {
  const result = await pool.query(`insert into ask_conversations
    (owner_id,company_id,location_ids,context,timezone,period,currency,initial_filters)
    values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
  [ownerId,input.companyId,input.locationIds,input.context || null,input.timezone || null,input.period || null,input.currency || null,input.initialFilters || {}]);
  return result.rows[0];
}
export async function getAskConversation(id, ownerId, pool = getPool()) {
  return (await pool.query('select * from ask_conversations where id=$1 and owner_id=$2', [id,ownerId])).rows[0] || null;
}
export async function listAskConversations(ownerId, companyId, pool = getPool()) {
  return (await pool.query(`
    select * from ask_conversations
    where owner_id=$1 and company_id=$2 and kind='chat' and pinned_at is not null
    union all
    (select * from ask_conversations
     where owner_id=$1 and company_id=$2 and kind='chat' and pinned_at is null
     order by updated_at desc, id desc limit 100)
    order by pinned_at desc nulls last, updated_at desc, id desc`, [ownerId,companyId])).rows;
}
export async function setAskConversationPin(id, ownerId, companyId, pinned, pool = getPool()) {
  const result = await pool.query(`update ask_conversations
    set pinned_at=case when $4 then coalesce(pinned_at, now()) else null end
    where id=$1 and owner_id=$2 and company_id=$3 and kind='chat'
    returning *`, [id,ownerId,companyId,pinned]);
  return result.rows[0] || null;
}
export async function getAskMessages(conversationId, pool = getPool()) {
  return (await pool.query('select * from (select * from ask_messages where conversation_id=$1 order by created_at desc,id desc limit 500) recent order by created_at,id', [conversationId])).rows;
}
export async function getAskRuns(conversationId, pool = getPool()) {
  return (await pool.query('select * from (select * from ask_runs where conversation_id=$1 order by created_at desc,id desc limit 500) recent order by created_at,id', [conversationId])).rows;
}
export async function getAskPriorRuns(conversationId, runId, pool = getPool()) {
  return (await pool.query(`select * from (select p.* from ask_runs p join ask_runs target on target.id=$2 and target.conversation_id=$1 where p.conversation_id=$1 and (p.created_at,p.id)<(target.created_at,target.id) order by p.created_at desc,p.id desc limit 500) recent order by created_at,id`,[conversationId,runId])).rows;
}
export async function getAskRun(id, ownerId, pool = getPool()) {
  return (await pool.query(`select r.*,c.owner_id,c.company_id,c.location_ids,c.context,c.timezone,c.period,c.currency,
    m.body as text from ask_runs r join ask_conversations c on c.id=r.conversation_id
    join ask_messages m on m.id=r.message_id where r.id=$1 and c.owner_id=$2`, [id,ownerId])).rows[0] || null;
}
export async function enqueueAskMessage(conversationId, ownerId, text, clientMessageId, choiceId, pool = getPool()) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const conversation = await client.query('select id from ask_conversations where id=$1 and owner_id=$2 for update', [conversationId,ownerId]);
    if (!conversation.rowCount) { await client.query('rollback'); return null; }
    const existing = await client.query(`select r.* from ask_messages m join ask_runs r on r.message_id=m.id
      where m.conversation_id=$1 and m.client_message_id=$2`, [conversationId,clientMessageId]);
    if (existing.rowCount) { await client.query('commit'); return existing.rows[0]; }
    const message = await client.query(`insert into ask_messages(conversation_id,role,body,client_message_id,choice_id)
      values ($1,'user',$2,$3,$4) returning id`, [conversationId,text,clientMessageId,choiceId || null]);
    const run = await client.query(`insert into ask_runs(conversation_id,message_id,status) values ($1,$2,'queued') returning *`, [conversationId,message.rows[0].id]);
    await client.query("update ask_conversations set updated_at=now(),title=case when title='New conversation' then left($2,160) else title end where id=$1", [conversationId,text]);
    await client.query('commit'); return run.rows[0];
  } catch (error) { await client.query('rollback'); throw error; } finally { client.release(); }
}
export async function cancelAskRun(id, ownerId, pool = getPool()) {
  return (await pool.query(`update ask_runs r set status='cancelled',progress='Cancelled',held_outcome=null,completed_at=now(),lease_token=null,lease_until=null
    from ask_conversations c where r.id=$1 and c.id=r.conversation_id and c.owner_id=$2
    and r.status in ('queued','working','paused') returning r.*`, [id,ownerId])).rows[0] || null;
}
export async function retryAskRun(id, ownerId, pool = getPool()) {
  return (await pool.query(`update ask_runs r set status='queued',progress='Queued',error=null,result=null,
    attempts=0,completed_at=null,lease_token=null,lease_until=null from ask_conversations c
    where r.id=$1 and c.id=r.conversation_id and c.owner_id=$2 and r.status in ('failed','cancelled') returning r.*`, [id,ownerId])).rows[0] || null;
}
