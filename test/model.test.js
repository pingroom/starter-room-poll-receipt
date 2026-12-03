import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateInput, validateConfig, connectionBinding, assertPollRoom, requestFor, validateTally, observeQuestion, hash, iso, isId, ROOM } from '../src/model.js';
import { parseStrictJson, assertJson } from '../src/json.js';
import { mockApi, CONFIG, ROOM_CODE, OWNER, OTHER, ASKER, id, responder } from '../src/mock.js';
const input = JSON.parse(await readFile(new URL('../examples/poll.json', import.meta.url), 'utf8'));
const time = '2026-01-01T09:00:00.000Z', expires = '2026-01-01T09:15:00.000Z';
const request = () => requestFor(input, CONFIG, id(7));
async function fixture() {
  const api = mockApi(() => time), req = request(); await api.client.questions.ask(ROOM_CODE, req);
  return { api, req, q: api.questions.get(id(1)) };
}
const observe = (q, req) => observeQuestion(q, req, id(1), ROOM_CODE, '2026-01-01T09:16:00.000Z', ASKER);
const tally = counts => ({ audience_count: 1000, response_count: counts.reduce((a, b) => a + b), options: input.options.map((option, i) => ({ ...option, count: counts[i] })), responses: [], viewer: null });

test('input and request preserve two to four ordered options without a hidden gate or added Unknown', () => {
  const two = { ...input, options: input.options.slice(0, 2) }; assert.equal(validateInput(two).options.length, 2);
  const four = { ...input, options: [...input.options, { value: 'unknown', label: 'Not sure' }] }; assert.equal(validateInput(four).options.length, 4);
  const req = requestFor(four, CONFIG, id(7)); assert.equal(req.options.at(-1).value, 'unknown'); assert.equal(req.resolution_policy, 'all'); assert.equal(req.responder_scope, 'room');
  assert.equal(req.target_user_id, undefined); assert.equal(req.text_input, undefined); assert.equal(req.idempotencyKey, req.correlation_id); assert.equal(req.data.input_hash, hash(four));
});
test('duplicate labels/values, unsupported fields, short option sets and unsafe names fail', () => {
  for (const mutate of [x=>x.options.pop()&&x.options.pop(),x=>x.options.push(x.options[0]),x=>x.options[1].label=x.options[0].label.toUpperCase(),x=>x.options[1].value='constructor',x=>x.ttl=30,x=>x.title+='\n',x=>x.options[0].style='destructive']) {
    const value = structuredClone(input); mutate(value); assert.throws(()=>validateInput(value));
  }
  for (const suffix of ['\n','\r','\u2028','\u2029']) { assert.equal(isId(id(1)+suffix),false); assert.equal(ROOM.test(ROOM_CODE+suffix),false); assert.throws(()=>validateConfig({...CONFIG,expectedOwnerId:OWNER+suffix})); }
});
test('connection owner and original agent require an active supported identity; private room requires another human', () => {
  const api=mockApi(()=>time); assert.deepEqual(connectionBinding(api.identity,CONFIG),{ownerId:OWNER,agentId:ASKER}); assertPollRoom(api.rooms,ROOM_CODE,OWNER);
  for(const mutate of [x=>x.owner.id=OTHER,x=>delete x.agent.id,x=>x.status='revoked',x=>x.flow_version=1]){const info=structuredClone(api.identity);mutate(info);assert.throws(()=>connectionBinding(info,CONFIG));}
  for(const mutate of [x=>x[0].members.splice(1),x=>x[0].members[1].user_id=OWNER,x=>x[0].is_public=true,x=>x[0].type='broadcast']){const rooms=structuredClone(api.rooms);mutate(rooms);assert.throws(()=>assertPollRoom(rooms,ROOM_CODE,OWNER));}
});
test('all small count triples normalize exactly with empty partial response evidence', () => {
  for(let a=0;a<=8;a++)for(let b=0;b<=8;b++)for(let c=0;c<=8;c++){
    const raw=tally([a,b,c]), result=validateTally(raw,input.options,time,expires,time);
    assert.equal(result.responseCount,a+b+c);assert.deepEqual(result.options.map(x=>x.count),[a,b,c]);assert.deepEqual(result.responses,[]);
  }
});
test('100 recent responses are a bounded sample of larger exact counts and redacted actors remain unknown', () => {
  const raw=tally([400,300,300]); raw.responses=Array.from({length:100},(_,i)=>({value:'gardens',label:'Garden sensors',responder:responder(i%2?id(i+10):null),answered_at:i%3?time:null}));
  const result=validateTally(raw,input.options,time,expires,time);assert.equal(result.responseCount,1000);assert.equal(result.responses.length,100);assert.equal(result.responses[0].responderId,null);
  raw.responses.push({...raw.responses[0]});assert.throws(()=>validateTally(raw,input.options,time,expires,time));
});
test('malformed count vectors and identity/sample inconsistencies fail without inventing a tally', () => {
  for(const mutate of [x=>x.audience_count=1001,x=>x.response_count=-1,x=>x.response_count=0.5,x=>x.options[0].count=-0,x=>x.options[0].count=2,x=>x.options.reverse(),x=>x.viewer={},x=>delete x.options,x=>x.responses=[{value:'gardens',label:'Garden sensors',responder:responder(OTHER),answered_at:time},{value:'gardens',label:'Garden sensors',responder:responder(OTHER),answered_at:time}]]){
    const raw=tally([1,0,0]);mutate(raw);assert.throws(()=>validateTally(raw,input.options,time,expires,time));
  }
  const excessive=tally([1,1,0]);excessive.responses=Array.from({length:2},()=>({value:'gardens',label:'Garden sensors',responder:responder(null),answered_at:null}));assert.throws(()=>validateTally(excessive,input.options,time,expires,time),/exceed/);
});
test('sample timestamps may be null but known timestamps must be ordered and within the poll lifetime', () => {
  const raw=tally([3,0,0]);raw.responses=[time,null,'2026-01-01T09:01:00.000Z'].map(answered_at=>({value:'gardens',label:'Garden sensors',responder:responder(null),answered_at}));
  assert.equal(validateTally(raw,input.options,time,expires,'2026-01-01T09:01:00.000Z').responses.length,3);
  for(const value of ['2026-01-01T08:59:59.999Z','2026-01-01T09:15:00.001Z']){raw.responses[2].answered_at=value;assert.throws(()=>validateTally(raw,input.options,time,expires,'2026-01-01T09:16:00.000Z'));}
  raw.responses[0].answered_at='2026-01-01T09:02:00.000Z';raw.responses[2].answered_at='2026-01-01T09:01:00.000Z';assert.throws(()=>validateTally(raw,input.options,time,expires,'2026-01-01T09:03:00.000Z'),/order/);
});
test('stored leader and stored tie are accepted independently of every later live count vector', async () => {
  const {api,q,req}=await fixture(); api.answer(id(1),'gardens');
  for(const answer of [structuredClone(q.answer),null])for(let a=0;a<3;a++)for(let b=0;b<3;b++){
    q.answer=answer;q.results=tally([a,b,0]);const result=observe(q,req);assert.equal(result.status,'answered');assert.equal(result.observation.answer?.value??null,answer?.value??null);
  }
});
test('delayed deadline closure is accepted but premature expiry and invalid terminal answer metadata fail', async () => {
  const {q,req}=await fixture();q.state='answered';q.resolved_at='2026-01-01T09:15:30.000Z';q.answer={value:'gardens',label:'Garden sensors',text:null,responder:null,answered_at:q.resolved_at};assert.equal(observe(q,req).status,'answered');
  for(const mutate of [x=>x.answer.responder={id:OTHER},x=>x.answer.label='Wrong',x=>x.answer.text='typed',x=>x.answer.answered_at=time,x=>x.answer.value='absent']){const copy=structuredClone(q);mutate(copy);assert.throws(()=>observe(copy,req));}
  q.state='expired';q.answer=null;q.resolved_at='2026-01-01T09:14:59.999Z';assert.throws(()=>observe(q,req));q.resolved_at=expires;assert.equal(observe(q,req).status,'expired');q.results=tally([1,0,0]);assert.throws(()=>observe(q,req));
});
test('single-member demotion records a diagnostic mode with no room outcome or tally', async () => {
  const {q,req}=await fixture();Object.assign(q,{resolution_policy:'first',responder_scope:'direct',target_user_id:OWNER,results:null});
  const result=observe(q,req);assert.equal(result.status,'demoted');assert.equal(result.observation.targetId,OWNER);assert.equal(result.observation.answer,null);assert.equal(result.observation.tally,null);
  q.target_user_id=null;assert.throws(()=>observe(q,req));
});
test('full request provenance prevents accepting another Question or handoff', async () => {
  const {q,req}=await fixture();
  for(const mutate of [x=>x.id=id(2),x=>x.asker.id=OTHER,x=>x.asker.type='user',x=>x.room.code='WRONG1234567',x=>x.prompt='Other',x=>x.context='Other',x=>x.data.input_hash='wrong',x=>x.reply_to='other',x=>x.is_handoff=true,x=>x.options[0].primary=true,x=>x.options.reverse(),x=>x.target_user_id=OWNER,x=>delete x.results]){const copy=structuredClone(q);mutate(copy);assert.throws(()=>observe(copy,req));}
});
test('strict JSON refuses duplicate escaped keys, unsafe numbers, invalid trees and ambiguous timestamps', () => {
  for(const text of ['{"a":1,"\\u0061":2}','{"a":9007199254740993}','{"a":-0}','{"a":"\\ud800"}','[1,]']) assert.throws(()=>parseStrictJson(text));
  assert.equal(parseStrictJson('{"count":1000}').count,1000);assert.throws(()=>assertJson({get a(){throw Error('getter');}}));assert.throws(()=>assertJson([,1]));
  for(const value of ['2026-02-30T09:00:00Z','2026-01-01T09:00:00Z\n','2026-01-01'])assert.throws(()=>iso(value));
});
