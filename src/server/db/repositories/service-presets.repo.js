import { createHash } from "node:crypto";
import { AuthError, resourceNotFound } from "../../auth/errors.js";
import { getPool, query } from "../pool.js";

const FAMILY = "service";
const RENDERER = "workorder-service-preset-v1";

function publicVersion(row) {
  return row ? {
    id: row.id,
    templateId: row.template_id,
    companyId: row.company_id,
    versionNumber: row.version_number,
    state: row.state,
    optimisticVersion: Number(row.optimistic_version),
    definition: row.definition,
    publishedAt: row.published_at || null,
    updatedAt: row.updated_at,
    ...(row.catalog_labels ? { catalogLabels: row.catalog_labels } : {}),
  } : null;
}

function hash(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function applicabilityKey(definition) {
  return JSON.stringify([definition.locationId, definition.unitType, definition.variant.toLowerCase()]);
}

function versionConflict() {
  return new AuthError(409, "SERVICE_PRESET_VERSION_CONFLICT", "Service preset changed. Refresh and try again.");
}

async function transaction(action, pool) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await action(client);
    await client.query("commit");
    return publicVersion(result);
  } catch (error) {
    await client.query("rollback").catch(() => {});
    if (error.code === "23505" && error.constraint === "template_definitions_company_id_family_key_applicability_ke_key") {
      throw new AuthError(409, "SERVICE_PRESET_DUPLICATE", "A service preset with that name and scope already exists.");
    }
    throw error;
  } finally {
    client.release();
  }
}

function writeAudit(client, command, row, eventType, details = {}) {
  return client.query(`
    insert into template_audit_events
      (company_id, template_id, template_version_id, actor_id, event_type, details)
    values ($1, $2, $3, $4, $5, $6::jsonb)`,
  [command.companyId, row.template_id, row.id, command.actorId, eventType, JSON.stringify(details)]);
}

export async function listServicePresetVersions({ companyId }, execute = query) {
  const { rows } = await execute(`
    select versions.*, jsonb_build_object(
      'labor', (
        select jsonb_build_object('productId', product.id, 'code', product.code, 'name', product.name, 'uomCode', product.uom_code)
        from local_labor_products product
        where product.company_id = versions.company_id
          and product.id = (versions.definition->'labor'->>'productId')::uuid
      ),
      'parts', coalesce((
        select jsonb_agg(jsonb_build_object('id', line->>'id', 'partNumber', part.part_number) order by ordinal)
        from jsonb_array_elements(versions.definition->'parts') with ordinality as items(line, ordinal)
        join parts_catalog part on part.company_id = versions.company_id and part.id = (line->>'catalogPartId')::uuid
      ), '[]'::jsonb)
    ) as catalog_labels
    from (
      select version.*,
        row_number() over (partition by preset.id order by version.version_number desc) as recency,
        bool_or(version.state <> 'archived') over (partition by preset.id) as has_active_version
      from template_definitions preset
      join template_versions version on version.company_id = preset.company_id and version.template_id = preset.id
      where preset.company_id = $1 and preset.family_key = $2 and preset.status = 'active'
    ) versions
    where state <> 'archived' or (recency = 1 and not has_active_version)
    order by lower(definition->>'label'), template_id, version_number desc`, [companyId, FAMILY]);
  return rows.map(publicVersion);
}

const publishedPresets = `
  select version.*
  from template_definitions preset
  join lateral (
    select candidate.* from template_versions candidate
    where candidate.company_id = preset.company_id and candidate.template_id = preset.id
      and candidate.state = 'published'
    order by candidate.version_number desc limit 1
  ) version on true
  where preset.company_id = $1 and preset.family_key = $2 and preset.status = 'active'
    and (version.definition->>'locationId' is null or version.definition->>'locationId' = $3)`;

export async function listPublishedServicePresets({ companyId, locationId, unitType, variant }, execute = query) {
  const { rows } = await execute(`${publishedPresets}
    and ($4::text is null or version.definition->>'unitType' is null or version.definition->>'unitType' = $4)
    and ($5::text is null or version.definition->>'variant' = '' or lower(version.definition->>'variant') = $5)
    order by lower(version.definition->>'label'), version.template_id`,
  [companyId, FAMILY, locationId, unitType ?? null, variant?.toLowerCase() ?? null]);
  return rows.map(publicVersion);
}

export async function readPublishedServicePreset({ companyId, locationId, versionId }, execute = query) {
  const { rows } = await execute(`${publishedPresets} and version.id = $4`, [companyId, FAMILY, locationId, versionId]);
  return publicVersion(rows[0]);
}

export async function readServicePresetCatalogParts({ companyId, catalogPartIds }, execute = query) {
  if (!catalogPartIds.length) return [];
  const { rows } = await execute(`
    select part.id, part.part_number, part.uom_code, unit.decimal_scale, part.tracking_mode, part.repair_template
    from parts_catalog part
    join units_of_measure unit on unit.code = part.uom_code and unit.active
    where part.company_id = $1 and part.id = any($2::uuid[])`, [companyId, catalogPartIds]);
  return rows;
}

export async function readServicePresetPublishLocation({ companyId, locationId }, execute = query) {
  const { rows } = await execute(`
    select id, company_id, active from locations
    where company_id = $1 and active and ($2::uuid is null or id = $2)
    order by created_at, id limit 1`, [companyId, locationId]);
  return rows[0];
}

async function insertDraft(client, command, templateId, versionNumber, definition) {
  const { rows } = await client.query(`
    insert into template_versions
      (company_id, template_id, version_number, family_schema_version, renderer_version,
       definition, definition_sha256, created_by_user_id)
    values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8) returning *`,
  [command.companyId, templateId, versionNumber, definition.schemaVersion, RENDERER,
    JSON.stringify(definition), hash(definition), command.actorId]);
  return rows[0];
}

export function createServicePreset(command, pool = getPool()) {
  return transaction(async (client) => {
    const { definition } = command;
    const { rows } = await client.query(`
      insert into template_definitions (company_id, family_key, applicability_key, name, created_by_user_id)
      values ($1, $2, $3, $4, $5) returning id`,
    [command.companyId, FAMILY, applicabilityKey(definition), definition.label, command.actorId]);
    const draft = await insertDraft(client, command, rows[0].id, 1, definition);
    await writeAudit(client, command, draft, "draft_created");
    return draft;
  }, pool);
}

async function lockVersion(client, { companyId, versionId, expectedVersion }, state) {
  // Lock the shared definition first so sibling version edits and lifecycle changes serialize.
  const lock = await client.query(`
    select preset.id
    from template_definitions preset
    join template_versions version on version.company_id = preset.company_id and version.template_id = preset.id
    where preset.company_id = $1 and preset.family_key = $2 and preset.status = 'active'
      and version.id = $3
    for update of preset`, [companyId, FAMILY, versionId]);
  if (!lock.rows[0]) throw resourceNotFound("Service preset");

  const { rows } = await client.query(
    "select * from template_versions where company_id = $1 and id = $2 for update",
    [companyId, versionId],
  );
  const row = rows[0];
  if (row.state !== state || Number(row.optimistic_version) !== expectedVersion) throw versionConflict();
  return row;
}

function updateDefinitionMetadata(client, command, templateId, definition) {
  return client.query(`
    update template_definitions set name = $3, applicability_key = $4, updated_at = now()
    where company_id = $1 and id = $2`,
  [command.companyId, templateId, definition.label, applicabilityKey(definition)]);
}

export function saveServicePresetDraft(command, pool = getPool()) {
  return transaction(async (client) => {
    const target = await lockVersion(client, command, "draft");
    const { definition } = command;
    const { rows } = await client.query(`
      update template_versions set definition = $3::jsonb, definition_sha256 = $4,
        optimistic_version = optimistic_version + 1, updated_at = now()
      where company_id = $1 and id = $2 returning *`,
    [command.companyId, target.id, JSON.stringify(definition), hash(definition)]);
    await updateDefinitionMetadata(client, command, target.template_id, definition);
    await writeAudit(client, command, rows[0], "draft_saved");
    return rows[0];
  }, pool);
}

export function publishServicePreset(command, validate, pool = getPool()) {
  return transaction(async (client) => {
    const target = await lockVersion(client, command, "draft");
    const definition = command.definition ?? target.definition;
    await validate(definition, client.query.bind(client));

    const superseded = await client.query(`
      update template_versions set state = 'archived', optimistic_version = optimistic_version + 1, updated_at = now()
      where company_id = $1 and template_id = $2 and state = 'published' returning *`,
    [command.companyId, target.template_id]);
    for (const version of superseded.rows) {
      await writeAudit(client, command, version, "superseded", { replacementVersionId: target.id });
    }

    const { rows } = await client.query(`
      update template_versions set state = 'published', published_by_user_id = $3, published_at = now(),
        definition = $4::jsonb, definition_sha256 = $5,
        optimistic_version = optimistic_version + 1, updated_at = now()
      where company_id = $1 and id = $2 returning *`,
    [command.companyId, target.id, command.actorId, JSON.stringify(definition), hash(definition)]);
    await updateDefinitionMetadata(client, command, target.template_id, definition);
    await writeAudit(client, command, rows[0], "published");
    return rows[0];
  }, pool);
}

export function reviseServicePreset(command, pool = getPool()) {
  return transaction(async (client) => {
    const source = await lockVersion(client, command, "published");
    const { rows } = await client.query(`
      select * from template_versions where company_id = $1 and template_id = $2
      order by version_number desc limit 1`, [command.companyId, source.template_id]);
    const latest = rows[0];
    if (latest.state === "draft") return latest;
    const draft = await insertDraft(client, command, source.template_id, latest.version_number + 1, source.definition);
    await writeAudit(client, command, draft, "revision_created", { sourceVersionId: source.id });
    return draft;
  }, pool);
}

export function archiveServicePreset(command, pool = getPool()) {
  return transaction(async (client) => {
    const target = await lockVersion(client, command, "published");
    const { rows } = await client.query(`
      update template_versions set state = 'archived', optimistic_version = optimistic_version + 1, updated_at = now()
      where company_id = $1 and id = $2 returning *`, [command.companyId, target.id]);
    await writeAudit(client, command, rows[0], "archived");
    return rows[0];
  }, pool);
}
