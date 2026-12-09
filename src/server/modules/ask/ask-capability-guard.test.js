import test from 'node:test'; import assert from 'node:assert/strict';
import { executeAskQuestion } from './ask-service.js';
import { unsupportedAskRequest } from './ask-capability-guard.js';
test('physical fill counts and full repair costs explain unavailable data and supported alternatives without provider or database',async()=>{
 const dependencies={interpret:()=>assert.fail('provider must not be called'),pool:{connect:()=>assert.fail('database must not be called')}};
 for(const text of ['How many times trucks filled with DEF last month? Count physical fill events, not workorders.','Which trucks cost the most to repair last month, including actual parts, internal labor, and outside vendors?']) {
  const result=await executeAskQuestion({text},null,dependencies); assert.equal(result.type,'unavailable'); assert.match(result.text,/Recorded usage quantities|Known parts cost and invoiced charges/); assert.equal(result.text.includes('?'),false);
 }
});
test('usage quantities and known parts cost remain eligible for the normal path',()=>{
 assert.equal(unsupportedAskRequest('Show gallons of DEF used last month'),null);
 assert.equal(unsupportedAskRequest('How many gallons of DEF were filled last month?'),null);
 assert.equal(unsupportedAskRequest('Show known parts cost by truck'),null);
});
test('quantity wording stays supported while mixed quantity and event counts remain explicit limitations',()=>{
 assert.equal(unsupportedAskRequest('Count the gallons of DEF dispensed last month by yard.'),null);
 assert.equal(unsupportedAskRequest('How many gallons and how many fills of DEF last month?').type,'unavailable');
 assert.equal(unsupportedAskRequest('How many DEF fills were recorded last month?').type,'unavailable');
});
