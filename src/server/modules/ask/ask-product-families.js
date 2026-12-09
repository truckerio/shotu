import { PRODUCT_FAMILIES, productFamilyById } from '../../../../shared/product-families.js';

const normalize = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
const unavailable = message => Object.assign(new Error(message), { code: 'ASK_PART_FAMILY_UNAVAILABLE' });

export async function resolveAskPartFamilyEntities(searches) {
  return searches.map(search => {
    const text = normalize(search.text);
    const exact = PRODUCT_FAMILIES.filter(family => [family.label, ...family.aliases].some(alias => normalize(alias) === text));
    const matches = exact.length ? exact : text ? PRODUCT_FAMILIES.filter(family => [family.label, ...family.aliases].some(alias => normalize(alias).includes(text))) : [];
    return { kind: 'partFamily', text: search.text, choices: matches.map(({ id, label }) => ({ id, label })), overflow: false };
  });
}

export async function resolveAskPartFamilyParts(familyId, companyId, { client }) {
  const family = productFamilyById(familyId);
  if (!family) throw unavailable('Choose a supported product family.');
  const { rows } = await client.query(`select f.catalog_part_id as id,p.part_number from parts_catalog_reporting_families f
    join parts_catalog p on p.company_id=f.company_id and p.id=f.catalog_part_id
    where f.company_id=$1 and f.family_code=$2 and p.tracking_mode is distinct from 'no_stock' order by p.part_number,f.catalog_part_id limit 1001`, [companyId, family.code]);
  if (!rows.length) throw unavailable(`No parts have been reviewed as ${family.label}. An admin can assign the reporting family in the part details, or you can choose an exact part. Unclassified parts are not assumed to belong to this family.`);
  if (rows.length > 1000) throw unavailable('This family exceeds the report’s 1,000-part limit. Choose a more specific part.');
  return { family, partIds: rows.map(row => row.id), members: rows.map(row => ({id:row.id,partNumber:row.part_number})) };
}

export function partFamilySql(codeSql) {
  if (!/^[a-z_][a-z0-9_]*\.family_code$/i.test(codeSql)) throw new TypeError('Use a fixed reporting family column.');
  return {
    id: `case ${codeSql} ${PRODUCT_FAMILIES.map(family => `when '${family.code}' then '${family.id}'::text`).join(' ')} else null::text end`,
    label: `case ${codeSql} ${PRODUCT_FAMILIES.map(family => `when '${family.code}' then '${family.label}'::text`).join(' ')} else 'Unclassified'::text end`,
  };
}
