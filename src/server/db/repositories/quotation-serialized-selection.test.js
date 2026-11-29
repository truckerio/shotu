import test from 'node:test';
import assert from 'node:assert/strict';
import { quotationUnitIds } from './quotation-workorders.repo.js';
test('quotation uses validated top-level selections and ignores raw nested IDs',()=>{
 const part={catalogPartId:'part',qty:'1',serializedUnitIds:['forged-1','forged-2']};
 assert.deepEqual(quotationUnitIds(part,undefined),[]);
 assert.deepEqual(quotationUnitIds(part,{catalogPartId:'part',unitIds:['trusted']}),['trusted']);
 assert.throws(()=>quotationUnitIds(part,{catalogPartId:'part',unitIds:['one','two']}),error=>error.statusCode===422);
 assert.throws(()=>quotationUnitIds(part,{catalogPartId:'different',unitIds:['one']}),error=>error.statusCode===422);
});
