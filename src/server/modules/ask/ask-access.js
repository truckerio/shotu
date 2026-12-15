import { getPool } from '../../db/pool.js';
import { getAuthActorByAuthUserId } from '../../db/repositories/auth-users.repo.js';
import { permissionsForRole } from '../../auth/permissions.js';
import { effectiveCompanyRole } from '../../auth/company-role.js';
import { AuthError } from '../../auth/errors.js';

export async function currentAskContext(ownerId, pool=getPool()) {
  const row=(await pool.query('select u.auth_user_id from user_profiles u join auth_user a on a.id=u.auth_user_id where u.id=$1 and u.active and u.deleted_at is null and (not a.banned or a.ban_expires<=now())', [ownerId])).rows[0];
  if (!row?.auth_user_id) return null;
  const actor=await getAuthActorByAuthUserId(row.auth_user_id, pool.query.bind(pool));
  if (!actor?.active || actor.id!==ownerId) return null;
  const companyIds=new Set(actor.companyIds || []);
  const companyRoles=new Map((actor.companyMemberships || []).filter(m=>companyIds.has(m.companyId)).map(m=>[m.companyId,m.role]));
  return {actor,companyIds,companyRoles,locationIds:new Set(actor.locationIds || []),permissions:new Set([...companyRoles.values()].flatMap(role=>[...permissionsForRole(role)])),sessionMode:'standard'};
}
export async function authorizeAskAccess(scope, context, client) {
  if (!context?.actor || context.sessionMode !== 'standard') throw new AuthError(403,'ASK_FORBIDDEN','Ask requires a staff session.');
  const role=effectiveCompanyRole(context,scope.companyId);
  if (!['admin','office','mechanic'].includes(role)) throw new AuthError(404,'ASK_NOT_FOUND','Conversation not found.');
  if (!Array.isArray(scope.locationIds) || !scope.locationIds.length || new Set(scope.locationIds).size!==scope.locationIds.length) throw new AuthError(400,'ASK_INVALID_SCOPE','Choose at least one location.');
  if (role!=='admin' && scope.locationIds.some(id=>!context.locationIds?.has(id))) throw new AuthError(404,'ASK_NOT_FOUND','Conversation not found.');
  const result=await client.query('select id from locations where company_id=$1 and active=true and id=any($2::uuid[])',[scope.companyId,scope.locationIds]);
  if(result.rowCount!==scope.locationIds.length) throw new AuthError(404,'ASK_NOT_FOUND','Conversation not found.');
  return {role};
}

export async function listAskContext(context, pool=getPool()) {
  if (!context?.actor || context.sessionMode!=='standard') throw new AuthError(403,'ASK_FORBIDDEN','Ask requires a staff session.');
  const companyIds=[...(context.companyIds || [])].filter(id=>['admin','office','mechanic'].includes(effectiveCompanyRole(context,id)));
  if(!companyIds.length) return {companies:[],locations:[]};
  const rows=(await pool.query(`select c.id as company_id,c.name as company_name,l.id,l.name
    from companies c join locations l on l.company_id=c.id and l.active=true
    where c.id=any($1::uuid[]) order by c.name,l.name,l.id`,[companyIds])).rows;
  const locations=rows.filter(row=>effectiveCompanyRole(context,row.company_id)==='admin' || context.locationIds?.has(row.id))
    .map(row=>({id:row.id,name:row.name,companyId:row.company_id,companyName:row.company_name}));
  const companies=[...new Map(locations.map(location=>[location.companyId,{id:location.companyId,name:location.companyName}])).values()];
  return {companies,locations};
}
