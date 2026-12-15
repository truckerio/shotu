import {getPool} from '../pool.js';
export async function getPin(id,ownerId,pool=getPool()) {
 return (await pool.query('select * from ask_pinned_reports where id=$1 and owner_id=$2 and deleted_at is null',[id,ownerId])).rows[0] || null;
}
export async function listPins(ownerId,companyId,pool=getPool()) {
 return (await pool.query('select * from ask_pinned_reports where owner_id=$1 and company_id=$2 and deleted_at is null order by updated_at desc,id limit 100',[ownerId,companyId])).rows;
}
export async function createPin(ownerId,source,name,policy,pool=getPool()) {
 const client=await pool.connect();
 try {
  await client.query('begin');
  const plan=source.result.plan;
  const conversation=(await client.query(`insert into ask_conversations(owner_id,company_id,location_ids,timezone,kind,title) values($1,$2,$3,$4,'pinned_report',$5) returning id`,[ownerId,source.company_id,plan.locationIds,plan.timezone,name])).rows[0];
  const pin=(await client.query(`insert into ask_pinned_reports(owner_id,company_id,source_run_id,execution_conversation_id,name,plan,date_policy) values($1,$2,$3,$4,$5,$6,$7) returning *`,[ownerId,source.company_id,source.id,conversation.id,name,plan,policy])).rows[0];
  await client.query('commit'); return pin;
 } catch(error) {await client.query('rollback');throw error;} finally {client.release();}
}
export async function updatePin(id,ownerId,input,pool=getPool()) {
 return (await pool.query(`update ask_pinned_reports set name=coalesce($3,name),date_policy=coalesce($4,date_policy),updated_at=now() where id=$1 and owner_id=$2 and deleted_at is null returning *`,[id,ownerId,input.name || null,input.datePolicy || null])).rows[0] || null;
}
export async function deletePin(id,ownerId,pool=getPool()) {
 const client=await pool.connect();
 try {
  await client.query('begin');
  const row=(await client.query('update ask_pinned_reports set deleted_at=now(),updated_at=now() where id=$1 and owner_id=$2 and deleted_at is null returning execution_conversation_id',[id,ownerId])).rows[0];
  if(row) await client.query(`update ask_runs set status='cancelled',progress='Cancelled',completed_at=now(),lease_token=null,lease_until=null where conversation_id=$1 and status in ('queued','working')`,[row.execution_conversation_id]);
  await client.query('commit'); return Boolean(row);
 } catch(error) {await client.query('rollback');throw error;} finally {client.release();}
}
export async function enqueuePin(pin,ownerId,clientMessageId,execution,pool=getPool()) {
 const client=await pool.connect();
 try {
  await client.query('begin');
  const locked=(await client.query('select * from ask_pinned_reports where id=$1 and owner_id=$2 and deleted_at is null for update',[pin.id,ownerId])).rows[0];
  if(!locked) {await client.query('rollback');return null;}
  // A concurrent edit must not enqueue a previously authorized definition.
  if(JSON.stringify(locked.plan)!==JSON.stringify(pin.plan) || JSON.stringify(locked.date_policy)!==JSON.stringify(pin.date_policy)) {await client.query('rollback');return null;}
  const existing=(await client.query(`select r.* from ask_runs r join ask_messages m on m.id=r.message_id where m.conversation_id=$1 and m.client_message_id=$2`,[locked.execution_conversation_id,clientMessageId])).rows[0];
  if(existing) {await client.query('commit');return existing;}
  const message=(await client.query(`insert into ask_messages(conversation_id,role,body,client_message_id) values($1,'user',$2,$3) returning id`,[locked.execution_conversation_id,`Open pinned report: ${locked.name}`,clientMessageId])).rows[0];
  const run=(await client.query(`insert into ask_runs(conversation_id,message_id,status,input_context) values($1,$2,'queued',$3) returning *`,[locked.execution_conversation_id,message.id,{pinnedExecution:execution}])).rows[0];
  await client.query('commit');return run;
 } catch(error) {await client.query('rollback');throw error;} finally {client.release();}
}
