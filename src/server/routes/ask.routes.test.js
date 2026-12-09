import test from 'node:test';
import assert from 'node:assert/strict';
import { handleAskApi } from './ask.routes.js';
test('unknown Ask path does not consume a body', async()=>{
 const handled=await handleAskApi({method:'POST'},{},new URL('http://localhost/api/ask/nope'),{readBody:()=>assert.fail('unexpected read')});
 assert.equal(handled,false);
});
test('invalid conversation payload is rejected before persistence', async()=>{
 const output={}; const handled=await handleAskApi({method:'POST'},{setHeader(){}},new URL('http://localhost/api/ask/conversations'),{requestContext:{actor:{id:'u'}},readBody:async()=>({companyId:'bad',locationIds:[]}),sendJson:(_r,status,body)=>Object.assign(output,{status,body})},{createConversation:()=>assert.fail('unexpected write')});
 assert.equal(handled,true); assert.equal(output.status,400);
});
