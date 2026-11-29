import test from 'node:test';
import assert from 'node:assert/strict';
import { readCreatePricing } from './workorder-create-pricing.repo.js';
import { createWorkorderSchema } from '../../modules/workorders/workorder.schemas.js';
const id='11111111-1111-4111-8111-111111111111';
const input={inventoryUnitSelections:[],inventoryPositionSelections:[],companyId:id,locationId:id,concern:'Wet service',formData:{parts:[{catalogPartId:id,partNo:'FILTER',qty:'2',uomCode:'ea',trackingMode:'quantity'}]},pricing:{mode:'quotation',parts:[{partIndex:0,selection:'selling_price'}]}};
test('quotation validates without a physical pickup or serialized selection',()=>{
 assert.equal(createWorkorderSchema.safeParse(input).success,true);
});
test('quotation prices physical parts without any stock or receipt allocation',async()=>{
 const queries=[];
 const client={query:async sql=>{queries.push(sql);if(sql.includes('select id,tracking_mode,uom_code'))return{rows:[{id,tracking_mode:'quantity',uom_code:'ea'}]};if(sql.includes('inventory_part_selling_policy_versions candidate'))return{rows:[{id,method:'fixed',value:'25',currency:'USD'}]};return{rows:[]};}};
 const result=await readCreatePricing(input,client);
 assert.equal(result.parts[0].status,'known');assert.equal(result.parts[0].price.totalPrice,'50.0000');
 assert.equal(queries.some(sql=>/inventory_position_balances|inventory_receipt_lines|inventory_aggregate_cost_layers/.test(sql)),false);
});

test("quotation prices report an unavailable part when the catalog ID is missing or belongs to another company", async () => {
  const client = {
    async query(sql, params) {
      if (sql.includes("from parts_catalog")) {
        assert.deepEqual(params, [input.companyId, [id]]);
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
  const result = await readCreatePricing(input, client);
  assert.equal(result.parts[0].partIndex, 0);
  assert.equal(result.parts[0].status, "incomplete");
  assert.equal(result.parts[0].price, null);
  assert.match(result.parts[0].reason, /catalog part is unavailable/i);
  assert.equal(result.parts[0].options.selling_price.status, "incomplete");
});

test("quotation requires the labor selling rate while legacy pricing can select internal cost", async () => {
  const client = {
    async query() {
      return { rows: [
        { id: "internal-rate", price_kind: "internal_cost", labor_product_id: id, amount: "30.0000", currency: "USD", product_uom_code: "hr" },
        { id: "selling-rate", price_kind: "selling_price", labor_product_id: id, amount: "75.0000", currency: "USD", product_uom_code: "hr" },
      ] };
    },
  };
  const laborInput = {
    ...input,
    formData: { laborHours: "2", laborProduct: { productId: id, uomCode: "hr" }, parts: [] },
    pricing: { parts: [], labor: { selection: "internal_cost" } },
  };
  assert.equal((await readCreatePricing(laborInput, client)).labor.price.totalPrice, "60.0000");
  const quotation = { ...laborInput, pricing: { ...laborInput.pricing, mode: "quotation" } };
  const rejected = await readCreatePricing(quotation, client);
  assert.equal(rejected.labor.status, "incomplete");
  assert.equal(rejected.labor.price, null);
  assert.match(rejected.labor.reason, /selling rate/i);
  const allowed = await readCreatePricing({
    ...quotation, pricing: { ...quotation.pricing, labor: { selection: "selling_price" } },
  }, client);
  assert.equal(allowed.labor.price.totalPrice, "150.0000");
});
