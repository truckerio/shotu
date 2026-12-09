import { createHash } from 'node:crypto';
import { z } from 'zod';
import { getPool } from '../../db/pool.js';
import { resolveInventoryResourceScope } from './inventory-effective-scope.js';
import { InventoryError, inventoryNotFound } from './inventory.errors.js';
import { PRODUCT_FAMILIES, productFamilyById, productFamilyByCode } from '../../../../shared/product-families.js';

export const reportingFamilyInput = z.object({ familyId: z.uuid().nullable(), expectedVersion: z.number().int().min(0).max(2147483646), requestId: z.uuid() }).strict();
const conflict = () => new InventoryError('This reporting family changed. Reload the part before saving.', { code: 'INVENTORY_FAMILY_CONFLICT', statusCode: 409 });
function present(row) { return { familyId: productFamilyByCode(row?.family_code)?.id || null, version: row?.version || 0, physicalPart: row?.tracking_mode !== 'no_stock', families: PRODUCT_FAMILIES.map(({id,label}) => ({id,label})) }; }

export async function readInventoryReportingFamily(catalogPartId, context, dependencies = {}) {
  const pool = dependencies.pool || getPool();
  const scope = await resolveInventoryResourceScope(context, 'part', catalogPartId, { query: pool.query.bind(pool) });
  const { rows } = await pool.query('select p.tracking_mode,f.family_code,f.version from parts_catalog p left join parts_catalog_reporting_families f on f.company_id=p.company_id and f.catalog_part_id=p.id where p.company_id=$1 and p.id=$2', [scope.companyId, catalogPartId]);
  if (!rows.length) throw inventoryNotFound();
  return {...present(rows[0]),canEdit:scope.effectiveRole==='admin'};
}

export async function saveInventoryReportingFamily(catalogPartId, input, context, dependencies = {}) {
  const value = reportingFamilyInput.parse(input);
  const family = value.familyId ? productFamilyById(value.familyId) : null;
  if (value.familyId && !family) throw new InventoryError('Choose a supported reporting family.', { code: 'INVENTORY_FAMILY_INVALID', statusCode: 422 });
  const client = await (dependencies.pool || getPool()).connect();
  try {
    await client.query('begin');
    await client.query("set local lock_timeout='5s'");
    const scope = await resolveInventoryResourceScope(context, 'part', catalogPartId, { query: client.query.bind(client),allowedRoles:['admin'],message:'Company reporting groups require Admin access.' });
    const part = (await client.query('select id,tracking_mode from parts_catalog where company_id=$1 and id=$2 for no key update', [scope.companyId, catalogPartId])).rows[0];
    if (!part) throw inventoryNotFound();
    const fingerprint = createHash('sha256').update(JSON.stringify({ ...value, catalogPartId, actorId: scope.actorId })).digest('hex');
    const previous = (await client.query('select request_hash from parts_catalog_reporting_family_events where company_id=$1 and catalog_part_id=$2 and request_id=$3', [scope.companyId, catalogPartId, value.requestId])).rows[0];
    const current = (await client.query('select family_code,version from parts_catalog_reporting_families where company_id=$1 and catalog_part_id=$2', [scope.companyId, catalogPartId])).rows[0];
    if (previous) {
      if (previous.request_hash !== fingerprint) throw conflict();
      await client.query('commit'); return { ...present({...current,tracking_mode:part.tracking_mode}),canEdit:true, replayed: true };
    }
    if ((current?.version || 0) !== value.expectedVersion) throw conflict();
    if (family && part.tracking_mode === 'no_stock') throw new InventoryError('Choose a physical part for this reporting group.', {code:'INVENTORY_FAMILY_INVALID',statusCode:422});
    const version = value.expectedVersion + 1;
    await client.query(`insert into parts_catalog_reporting_families(company_id,catalog_part_id,family_code,version,assigned_by)
      values($1,$2,$3,$4,$5) on conflict(company_id,catalog_part_id) do update
      set family_code=excluded.family_code,version=excluded.version,assigned_by=excluded.assigned_by,updated_at=now()`, [scope.companyId, catalogPartId, family?.code || null, version, scope.actorId]);
    await client.query('insert into parts_catalog_reporting_family_events(company_id,catalog_part_id,version,family_code,created_by,request_id,request_hash) values($1,$2,$3,$4,$5,$6,$7)', [scope.companyId, catalogPartId, version, family?.code || null, scope.actorId, value.requestId, fingerprint]);
    await client.query('commit');
    return {...present({ family_code: family?.code, version,tracking_mode:part.tracking_mode }),canEdit:true};
  } catch (error) { await client.query('rollback'); throw error; }
  finally { client.release(); }
}
