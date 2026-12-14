import test from 'node:test';
import assert from 'node:assert/strict';
import { reportEntitySwitchDirective, implicitSwitchKind } from './ask-entity-switch.js';
const capabilities={received_value:{dimensions:['supplier','yard','day']},workorder_count:{dimensions:['yard','day']}};
const prior={metric:'received_value',filters:{},locationIds:['current']};

test('only anchored entity switches override a provider entity kind',()=>{
  for (const question of ['Switch to Regional Supply and keep the same date.','Switch to “Regional Supply”, retain the same period.']) {
    assert.deepEqual(reportEntitySwitchDirective(question,prior,capabilities),{kind:null,text:'Regional Supply'});
  }
  for (const question of ['Keep the same supplier. Switch to Regional Supply.','Switch to Regional Supply and use December 7.','Show receipts for Regional Supply.']) {
    assert.equal(reportEntitySwitchDirective(question,prior,capabilities),null);
  }
  assert.equal(reportEntitySwitchDirective('Switch to Regional Supply.',null,capabilities),null);
  assert.equal(reportEntitySwitchDirective('Switch to Regional Supply.',{metric:'workorder_count'},capabilities),null);
});

test('explicit supplier and location words take precedence while quoted names stay literal',()=>{
  for (const [question,kind,text] of [
    ['Switch supplier to Regional Supply and keep the same date.','supplier','Regional Supply'],
    ['Switch to vendor Regional Supply.','supplier','Regional Supply'],
    ['Switch the location to Chino and use the same period.','location','Chino'],
    ['Switch to shop Chino.','location','Chino'],
    ['Switch to "Same Supplier" and keep the same date. ',null,'Same Supplier'],
    ['Switch to "Every Yard Supply" and keep the same date.',null,'Every Yard Supply'],
  ]) assert.deepEqual(reportEntitySwitchDirective(question,prior,capabilities),{kind,text});
});

test('implicit supplier/shop collisions clarify; missing names still go through supplier resolution',()=>{
  const directive={text:'Regional Supply'};
  assert.equal(implicitSwitchKind(directive,{choices:[{id:'supplier'}]},[{name:'Regional Supply'}]),null);
  assert.equal(implicitSwitchKind(directive,{choices:[]},[{name:'Regional Supply'}]),'location');
  assert.equal(implicitSwitchKind(directive,{choices:[{id:'supplier'}]},[{name:'Chino'}]),'supplier');
  assert.equal(implicitSwitchKind(directive,{choices:[]},[{name:'Chino'}]),'supplier');
  assert.equal(implicitSwitchKind(directive,{choices:[{id:'a'},{id:'b'}]},[{name:'Chino'}]),'supplier');
});
