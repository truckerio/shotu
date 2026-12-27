import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWorkorderRequest, workorderFollowup } from './ask-workorder-request.js';

const shops=[{id:'ca',name:'Chino, CA'},{id:'tx',name:'Grand Prairie, TX'},{id:'nj',name:'New Jersey'}];
const parse=(text,locations=shops)=>parseWorkorderRequest(text,locations,{
  timezone:'America/Los_Angeles',now:new Date('2027-01-01T03:00:00Z'),
});
const month={from:'2026-12-01',to:'2026-12-31'};

test('a natural list and audit keeps the example separate from location and date filters',()=>{
  const text="show mw all the workordes create in this month by chino yard and then check if they are right like there shouldn't be a workorder with unnecessary things like 10 brakes set instead of what a truck usually have.";
  assert.deepEqual(parse(text),{locationIds:['ca'],period:month,review:true});
});
test('multiword names, yard shorthand and period aliases use the report clock',()=>{
  assert.deepEqual(parse('List work orders created at Grand Prairie, TX last month.'),{
    locationIds:['tx'],period:{from:'2026-11-01',to:'2026-11-30'},review:false,
  });
  assert.deepEqual(parse('Audit New Jersey workorders month to date for excessive part quantities'),{
    locationIds:['nj'],period:month,review:true,
  });
  assert.deepEqual(parse('Check work orders this week for unusual quantities'),{
    locationIds:null,period:{from:'2026-12-28',to:'2026-12-31'},review:true,
  });
  assert.deepEqual(parse('Show me all Chino work orders created today'),{
    locationIds:['ca'],period:{from:'2026-12-31',to:'2026-12-31'},review:false,
  });
});
test('never silently broaden unknown or ambiguous yards or unhandled filters',()=>{
  assert.ok(parse('review workorders for nowhere yard this month').clarification);
  assert.ok(parse('review workorders by Chino this month',[...shops,{name:'Chino, TX',id:'other'}]).clarification);
  assert.ok(parse('audit Chino workorders').clarification);
  for(const text of ['review workorders this month for unit 123','audit open workorders this month','audit workorders at Chino and Grand Prairie this month','review workorders this month and last month']) {
    assert.ok(!parse(text) || parse(text).clarification,text);
  }
});
test('ordinary record, financial and count requests stay with existing handlers',()=>{
  for(const text of ['Show open workorders','Show workorders this month','How many workorders created this month at Chino?', 'show workorders created last month for unit 44', 'compare workorder costs this month','list orders this month','show workorder WO-002']) {
    assert.equal(parse(text),null,text);
  }
});

test('examples cannot silently override the requested shop or a second time range',()=>{
  assert.ok(parse('Review workorders this month for errors like 10 brake sets at Chino yard').clarification);
  assert.ok(parse('Check workorders this month for mistakes like those last month').clarification);
  assert.ok(parse('Review workorders this month by the yard').clarification);
  assert.equal(parse('Show workorders this month and check for part prices'),null);
});

test('ambiguous references and scope hidden in an example cannot expand to all shops',()=>{
 for (const text of ['Review workorders this month like 10 brake sets in Chino','Review workorders this month in this yard','Review workorders this month like 10 brake sets in 2024']) assert.ok(parse(text)?.clarification,text);
});

const prior={recordAccess:{createdList:'review',locationIds:['ca']},recordQuery:{filters:{period:month}}};
const follow=(text,last=prior)=>workorderFollowup(text,last,shops,{timezone:'America/Los_Angeles',now:new Date('2027-01-01T03:00:00Z')});

test('everyday quantity reviews retain the shop even when it appears before the request',()=>{
  for (const question of [
    'Anything odd on Chino jobs this month?',
    'Do any of the Chino work orders look off this month?',
    'Were there too many parts on any jobs this month in Chino?',
    'Can you look over Chino’s workorders this month for extra parts?',
    'What looks unusual about the parts on this month’s work orders at Chino?',
    'Are any parts quantities out of line on Chino jobs this month?',
    'Did we use too many parts on jobs at Chino this month?',
    'Chino yard — any workorders with excess parts this month?',
    'This month, which Chino WOs had suspicious part quantities?',
    'pls chek the workoders for extra parts in chino this mnth',
    'Flag work orders with unusually high part counts at Chino month to date.',
    'Check the Chino work-orders for wrong quantities this month',
    'Show me this month’s work orders from Chino and see if any look wrong.',
    'Any problems with the number of parts listed on Chino jobs this month?',
  ]) assert.deepEqual(parse(question),{locationIds:['ca'],period:month,review:true},question);
});

test('relative date and shop variations use local dates at the UTC year boundary',()=>{
  const ranges=[
    ['past 7 days','2026-12-25','2026-12-31'],['last 14 days','2026-12-18','2026-12-31'],
    ['last 30 days','2026-12-02','2026-12-31'],['past two weeks','2026-12-18','2026-12-31'],
    ['week to date','2026-12-28','2026-12-31'],['previous week','2026-12-21','2026-12-27'],
    ['yesterday','2026-12-30','2026-12-30'],['last year','2025-01-01','2025-12-31'],
  ];
  for(const [phrase,from,to] of ranges) for(const {id,name} of shops){
    const question='Anything unusual on workorders at '+name+' over the '+phrase+'?';
    assert.deepEqual(parse(question),{locationIds:[id],period:{from,to},review:true},question);
  }
});

test('follow-ups can change shop, period, or both without inheriting the wrong yard',()=>{
  const week={from:'2026-12-21',to:'2026-12-27'};
  for(const question of ['Same thing for Grand Prairie last week','What about last week at Grand Prairie, TX?', 'And Grand Prairie yard for the previous week?']){
    assert.deepEqual(follow(question),{locationIds:['tx'],period:week,review:true},question);
  }
  assert.deepEqual(follow('Do the same for New Jersey.'),{locationIds:['nj'],period:month,review:true});
  assert.deepEqual(follow('And the past 7 days?'),{locationIds:['ca'],period:{from:'2026-12-25',to:'2026-12-31'},review:true});
  assert.equal(follow('Check those for extra parts',{...prior,recordAccess:{...prior.recordAccess,createdList:'list'}}).review,true);
  assert.equal(follow('What about Grand Prairie?',{}),null);
});

test('do not silently widen restricted requests or reinterpret other intents as part reviews',()=>{
  for(const question of ['Anything odd on jobs in Chino this month for unit 55?',
    'What did Chino spend on work orders this month?', 'Show extra parts in stock at Chino this month',
    'How many jobs had extra parts this month?', 'Check if the workorder was paid',
    'Review invoices on Chino workorders today','Show the cost of spare parts for jobs this month',
    'Delete workorders with unusual quantities last week', 'Show jobs by mechanic this month',
    'Was the labor on Chino jobs too high this month?']) assert.equal(parse(question),null,question);
  for(const question of ['Anything odd on jobs at Chino and Grand Prairie today?',
    'Check jobs for excess parts in Chnio this month', 'Review workorders with extra parts this month for truck 5',
    'Check jobs this month for missing VINs','Look for extra parts on Chino jobs this week and last month',
    'Check todays workorders for issues like 5 filters at Chino','Audit Chino workorders for the last 0 days']){
    const answer=parse(question);
    assert.ok(!answer || answer.clarification,question);
  }
  for(const question of ['Same thing for Chnio yard last week','And New Jersey last week and last month?','And Chino and Grand Prairie yesterday?']) {
    const answer=follow(question);
    assert.ok(!answer || answer.clarification,question);
  }
});
