import test from 'node:test';
import assert from 'node:assert/strict';
import { publicWorkorderRow } from './operational-workorders.repo.js';
test('all public Workorder mutation rows omit server-owned quote financial and recipient evidence',()=>{
 const stored={id:'job',form_data:{unitNo:'TRUCK',customerQuote:{snapshot:{totals:{total:'900'},customer:{email:'private@example.com'}}},parts:[]}};
 const result=publicWorkorderRow(stored);
 assert.equal(Object.hasOwn(result.formData,'customerQuote'),false);
 assert.equal(result.formData.unitNo,'TRUCK');
 assert.ok(stored.form_data.customerQuote,'redaction must not mutate stored evidence');
});
test('safe quotation marker is derived again after an Office save omits its copy',()=>{
 const result=publicWorkorderRow({id:'job',form_data:{unitNo:'TRUCK',customerQuote:{version:1,snapshot:{totals:{total:'180'}}}}});
 assert.equal(result.formData.quotationVersion,1);
 assert.equal(result.formData.customerQuote,undefined);
});
