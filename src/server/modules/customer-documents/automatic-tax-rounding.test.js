import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateCustomerFinancials} from './customer-financial-calculator.js';
const components=[{name:'State',rate:'4',compound:false},{name:'Local',rate:'4.875',compound:false}];
const line=(id,amount)=>({id,type:'part',description:'Replacement',quantity:'1',unit:'ea',unitPrice:amount,priceBasis:'selling_price',taxCategory:'part',taxTreatment:'exclusive',taxComponents:components,source:{kind:'inventory_part',id}});
test('New York groups same-rate taxable lines before rounding and allocates cents consistently',()=>{
 const input={currency:'USD',basis:'estimated',taxRounding:'per_rate',lines:[line('a','100'),line('b','100')]};
 const r=calculateCustomerFinancials(input);assert.equal(r.summary.tax,'17.75');assert.equal(r.summary.total,'217.75');
 assert.deepEqual(r.lines.map(x=>x.tax),['8.88','8.87']);
 for(const x of r.lines)assert.equal(x.taxComponents.reduce((v,c)=>v+Math.round(Number(c.amount)*100),0),Math.round(Number(x.tax)*100));
 const reversed=calculateCustomerFinancials({...input,lines:[...input.lines].reverse()});assert.equal(reversed.summary.tax,'17.75');assert.equal(reversed.lines.find(x=>x.id==='a').tax,'8.88');
});
test('combined rate avoids losing small tax to per-component rounding while legacy mode is unchanged',()=>{
 assert.equal(calculateCustomerFinancials({currency:'USD',basis:'estimated',taxRounding:'per_rate',lines:[line('a','0.08')]}).summary.tax,'0.01');
 assert.equal(calculateCustomerFinancials({currency:'USD',basis:'estimated',lines:[line('a','100'),line('b','100')]}).summary.tax,'17.76');
});
