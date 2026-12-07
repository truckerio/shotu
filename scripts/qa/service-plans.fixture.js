import { createHash, randomUUID } from "node:crypto";
import { seedMaintenanceFixture } from "./inspection-maintenance-fixture.js";

export async function seedVehicleServicePlans(pool) {
  const maintenance = await seedMaintenanceFixture(pool);
  const { companyId, officeId, locationId, assetId } = maintenance;
  const customerId = randomUUID();
  const otherCustomerId = randomUUID();
  const secondLocationId = randomUUID();
  const originId = randomUUID();
  const unrelatedId = randomUUID();
  const openId = randomUUID();
  const presetId = randomUUID();
  const presetVersionId = randomUUID();

  await pool.query(`
    insert into customer_directory_customers(id,company_id,name,created_by_user_id,updated_by_user_id)
    values($1,$3,'QA plan customer',$4,$4),($2,$3,'QA different customer',$4,$4)`,
  [customerId, otherCustomerId, companyId, officeId]);
  await pool.query("update assets set customer_account_id=$2 where id=$1", [assetId, customerId]);
  await pool.query("insert into locations(id,company_id,name) values($1,$2,'QA other shop')", [secondLocationId, companyId]);

  const form = { customerAccountId:customerId, unitType:"Truck", customerCompanyName:"QA plan customer" };
  await pool.query(`
    insert into operational_workorders(id,company_id,serial,asset_id,location_id,created_by_user_id,status,concern,form_data,closed_at)
    values($1,$4,'QA-PLAN-ORIGIN-' || $1::uuid::text,$5,$6,$7,'closed','Earlier service',$8,now()-interval '1 day'),
      ($2,$4,'QA-PLAN-UNRELATED-' || $2::uuid::text,$5,$6,$7,'closed','Unrelated repair',$8,now()-interval '12 hours'),
      ($3,$4,'QA-PLAN-OPEN-' || $3::uuid::text,$5,$6,$7,'open','Next job',$8,null)`,
  [originId, unrelatedId, openId, companyId, assetId, locationId, officeId, form]);

  const definition = { schemaVersion:1, rendererVersion:"service-preset-v1", label:"QA saved service", unitType:"Truck", variant:"Service A" };
  const checksum = createHash("sha256").update(JSON.stringify(definition)).digest("hex");
  await pool.query(`
    insert into template_definitions(id,company_id,family_key,applicability_key,name,created_by_user_id)
    values($1,$2,'service','Truck','QA saved service',$3)`, [presetId, companyId, officeId]);
  await pool.query(`
    insert into template_versions
      (id,company_id,template_id,version_number,state,family_schema_version,renderer_version,
       definition,definition_sha256,published_by_user_id,published_at,created_by_user_id)
    values($1,$2,$3,1,'published',1,'service-preset-v1',$4,$5,$6,now(),$6)`,
  [presetVersionId, companyId, presetId, definition, checksum, officeId]);

  return { ...maintenance, customerId, otherCustomerId, secondLocationId, originId, unrelatedId, openId, presetVersionId };
}
