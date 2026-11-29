import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { closePool, query } from "../../db/pool.js";

const runPostgres = process.env.RUN_POSTGRES_INTEGRATION === "1";

after(async () => {
  if (runPostgres) await closePool();
});

test("catalog identity shares manufacturer and number across companies and keeps other manufacturers separate", { skip: !runPostgres }, async () => {
  const firstCompany = randomUUID();
  const secondCompany = randomUUID();
  const thirdCompany = randomUUID();
  const unique = randomUUID();
  const manufacturer = `Brake Maker ${unique}`;
  const partNumber = `VALVE-${unique}`;
  try {
    await query(
      `insert into companies (id, slug, name)
       values ($1::uuid, $1::uuid::text, 'First'), ($2, $2::uuid::text, 'Second'), ($3, $3::uuid::text, 'Third')`,
      [firstCompany, secondCompany, thirdCompany],
    );
    const inserted = await query(
      `insert into parts_catalog (company_id, part_number, normalized_part_number, manufacturer)
       values ($1, $4, $4, $5), ($2, lower($4), $4, upper($5)),
              ($3, $4, $4, $6), ($1, $7, $7, ''), ($2, $8, $8, $5)
       returning id, manufacturer_part_identity_id`,
      [firstCompany, secondCompany, thirdCompany, partNumber, manufacturer, `Other ${unique}`,
        `LEGACY-${unique}`, `${partNumber}-R`],
    );
    const [first, same, different, unknown, suffix] = inserted.rows;
    assert.ok(first.manufacturer_part_identity_id);
    assert.equal(same.manufacturer_part_identity_id, first.manufacturer_part_identity_id);
    assert.notEqual(different.manufacturer_part_identity_id, first.manufacturer_part_identity_id);
    assert.notEqual(suffix.manufacturer_part_identity_id, first.manufacturer_part_identity_id);
    assert.equal(unknown.manufacturer_part_identity_id, null);

    const corrected = await query(
      `update parts_catalog set manufacturer = $2 where id = $1
       returning id, manufacturer_part_identity_id`,
      [different.id, manufacturer],
    );
    assert.deepEqual(corrected.rows[0], {
      id: different.id,
      manufacturer_part_identity_id: first.manufacturer_part_identity_id,
    });
  } finally {
    await query("delete from parts_catalog where company_id = any($1::uuid[])", [[firstCompany, secondCompany, thirdCompany]]);
    await query("delete from companies where id = any($1::uuid[])", [[firstCompany, secondCompany, thirdCompany]]);
    const schema = await query("select to_regclass('manufacturer_part_identities') is not null as installed");
    if (schema.rows[0].installed) {
      await query(
        `delete from manufacturer_part_identities where manufacturer_id in
         (select id from part_manufacturers where normalized_name in (lower($1), lower($2)))`,
        [manufacturer, `Other ${unique}`],
      );
      await query("delete from part_manufacturers where normalized_name in (lower($1), lower($2))", [manufacturer, `Other ${unique}`]);
    }
  }
});
