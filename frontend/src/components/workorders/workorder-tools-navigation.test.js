import test from 'node:test';
import assert from 'node:assert/strict';
import {primaryWorkorderToolViews,getNextWorkorderToolView} from './workorder-tools-panel-model.js';
const views=[{id:'chat'},{id:'documents'},{id:'service'},{id:'activity',secondary:true},{id:'review',secondary:true}];
test('primary navigation stays short and exposes the selected secondary destination',()=>{
 assert.deepEqual(primaryWorkorderToolViews(views,'service').map(x=>x.id),['chat','documents','service']);
 assert.deepEqual(primaryWorkorderToolViews(views,'activity').map(x=>x.id),['chat','documents','service','activity']);
 assert.equal(getNextWorkorderToolView(primaryWorkorderToolViews(views,'activity').map(x=>x.id),'activity','ArrowRight'),'chat');
 assert.equal(getNextWorkorderToolView(['chat','documents','service'],'chat','End'),'service');
});
test('an actionable review remains a primary destination',()=>{
 const actionable=views.map(x=>x.id==='review'?{...x,secondary:false}:x);
 assert.ok(primaryWorkorderToolViews(actionable,'service').some(x=>x.id==='review'));
});
