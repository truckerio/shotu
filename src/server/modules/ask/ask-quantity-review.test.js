import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewQuantities } from './ask-quantity-review.js';

const filter=(quantity,fields={})=>({part:'F-123',description:'Oil filter',quantity,unit:'ea',status:'Used',...fields});
const brakes=(quantity,fields={})=>filter(quantity,{part:'BP',description:'Brake pad set',unit:'set',...fields});
const review=(...lines)=>reviewQuantities(lines.map((rows,id)=>({id,lines:rows})));

test('ten brake sets split across rows warrant review even with no comparison jobs',()=>{
  const [result]=review([brakes('4.0000'),brakes('6',{status:'Installed'})]);
  assert.equal(result.flagged,true);
  assert.equal(result.checked,true);
  assert.match(result.reason,/10 set/i);
  assert.match(result.reason,/brake/i);
  assert.match(result.reason,/verify|check/i);
  assert.doesNotMatch(result.reason,/exceeds|capacity|maximum|wrong|unnecessary/i);
});

test('brake set review distinguishes units, supplies and reversals',()=>{
  const rows=review([brakes(5),brakes(5,{unit:'box'}),brakes(10,{status:'Reversed'})],
    [brakes(10,{description:'Brake cleaner',unit:'ea'})],
    [brakes(10,{description:'Brake shoes',unit:'sets'})],
    [brakes(10,{description:'Brake kit',unit:'ea'})]);
  assert.deepEqual(rows.map(row=>row.flagged),[false,false,true,true]);
});

test('median uses other jobs with matching part numbers and units, summing repeated rows',()=>{
  const rows=review([filter(2)],[filter(3),filter('3')],[filter(1),filter(1)],[filter(3)],
    [filter(60,{unit:'box'})],[filter(60,{part:'other'})]);
  assert.deepEqual(rows.map(row=>row.flagged),[false,true,false,false,false,false]);
  assert.match(rows[1].reason,/F-123.*6 ea.*median.*2 ea.*3 other/i);
  assert.match(rows[4].reason,/too few|not enough/i);
});

test('missing access, incomplete quantities, labor and unused parts cannot clear a job',()=>{
  const rows=review(null,[],[filter(null)],[filter(18,{unit:'hr'})],
    [filter(18,{description:'Labor'})],[brakes(12,{status:'Reserved (not used)'})],
    [brakes(20,{status:'Unknown status'})],[filter(1,{unit:null})]);
  for (const row of rows) {
    assert.equal(row.checked,false);
    assert.equal(row.flagged,false);
    assert.ok(row.reason);
  }
});

test('a few jobs with multiple lines cannot supply three distinct peer jobs',()=>{
  const rows=review([filter(1),filter(1),filter(1)],[filter(1)],[filter(40)]);
  assert.equal(rows[2].flagged,false);
  assert.match(rows[2].reason,/too few|not enough/i);
});

test('listed lines are distinct from installed quantities and never described as installed',()=>{
  const listed=quantity=>filter(quantity,{status:'Listed'});
  const rows=review([filter(1)],[filter(1)],[filter(1)],[listed(15)],
    [brakes(10,{unit:'ea',description:'Brake pad kit',status:'Listed'})]);
  assert.equal(rows[3].flagged,false);
  assert.equal(rows[4].flagged,true);
  assert.match(rows[4].reason,/listed/i);
  assert.doesNotMatch(rows[4].reason,/installed|used/i);
});
