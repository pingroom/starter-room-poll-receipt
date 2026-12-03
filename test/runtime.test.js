import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { step, localReport, exportReceipt } from '../src/engine.js';
import { readJson, readText, atomicJson, acquireLock } from '../src/storage.js';
import { validateState, hash } from '../src/model.js';
import { makeClient } from '../src/client.js';
import { loadConnection, loadEnvironment } from '../src/config.js';
import { mockApi, CONFIG, ROOM_CODE, OWNER, OTHER, id } from '../src/mock.js';
const input = await readJson(new URL('../examples/poll.json', import.meta.url),65536);
async function setup(t) {
  const directory=await mkdtemp(join(tmpdir(),'poll-test-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const clock={value:'2026-01-01T09:00:00.000Z'},now=()=>clock.value,api=mockApi(now);
  const options={client:api.client,directory,input:structuredClone(input),config:structuredClone(CONFIG),token:'offline-fixture-token',room:ROOM_CODE,now};
  return {directory,clock,api,options,run:(extra={})=>step({...options,...extra}),saved:()=>readJson(join(directory,'state.json'))};
}
const posts=api=>api.calls.filter(call=>call.method==='POST').length;
async function selected(s){await s.run();s.clock.value='2026-01-01T09:01:00.000Z';s.api.tally(id(1),[2,1,0]);s.api.answer(id(1),'gardens');return s.run();}

test('lost creation response remains uncertain; search and exact-ID recovery never resend',async t=>{
 const s=await setup(t);s.api.controls.loseNext=true;assert.equal((await s.run()).status,'create_unknown');assert.equal((await s.run()).status,'create_unknown');
 const found=await s.run({command:'find'});assert.deepEqual(found.candidates,[{id:id(1),state:'pending',mode:'poll'}]);
 s.api.answer(id(1),'gardens');assert.equal((await s.run({command:'recover',attachId:id(1)})).status,'complete');assert.equal(posts(s.api),1);
});
test('malformed creation and an empty recent list never authorize replacement',async t=>{
 const s=await setup(t);s.api.controls.malformedNext=true;await assert.rejects(s.run());assert.equal((await s.saved()).attempts[0].status,'creating');s.api.questions.clear();
 assert.deepEqual((await s.run({command:'find'})).candidates,[]);assert.equal((await s.run()).status,'create_unknown');assert.equal(posts(s.api),1);
});
test('owner mismatch or unsupported identity refuses creation before durable state',async t=>{
 for(const mutate of [x=>x.owner.id=OTHER,x=>delete x.agent.id,x=>x.status='revoked']){const s=await setup(t);mutate(s.api.identity);await assert.rejects(s.run(),/Connection/);assert.equal(posts(s.api),0);assert.equal(await s.saved(),null);}
});
test('private room membership preflight refuses single-member public or duplicate rooms',async t=>{
 for(const mutate of [x=>x[0].members.splice(1),x=>x[0].is_public=true,x=>x.push(x[0])]){const s=await setup(t);mutate(s.api.rooms);await assert.rejects(s.run());assert.equal(posts(s.api),0);}
});
test('demotion retains exact returned ID and diagnostics without any replacement or poll outcome',async t=>{
 const s=await setup(t);s.api.controls.demote=true;const result=await s.run();assert.equal(result.status,'demoted');assert.equal(result.questionId,id(1));assert.equal(result.liveTally,null);assert.equal(result.outcome.classification,'demoted');
 const calls=s.api.calls.length;await s.run();assert.equal(s.api.calls.length,calls);await assert.rejects(s.run({command:'refresh'}));const receipt=await exportReceipt(s.directory,input);assert.match(receipt.diagnostic,/not a room poll/);assert.equal(posts(s.api),1);
});
test('terminal outcome remains fixed while explicit refresh records a later smaller or disagreeing tally',async t=>{
 const s=await setup(t),first=await selected(s),calls=s.api.calls.length;assert.equal((await s.run()).status,'complete');assert.equal(s.api.calls.length,calls);
 s.api.tally(id(1),[0,1,0]);s.clock.value='2026-01-01T09:02:00.000Z';const second=await s.run({command:'refresh'});
 assert.equal(hash(second.outcome),hash(first.outcome));assert.equal(second.liveTally.responseCount,1);assert.equal(second.liveTally.observedAt,s.clock.value);assert.equal(second.liveTally.options[0].count,0);assert.equal(posts(s.api),1);
});
test('stored tie remains tie when live counts later have one leader or no votes',async t=>{
 const s=await setup(t);await s.run();s.api.tally(id(1),[1,1,0]);s.api.answer(id(1),null);const first=await s.run();assert.equal(first.outcome.classification,'tie');
 for(const counts of [[0,1,0],[0,0,0]]){s.api.tally(id(1),counts);const result=await s.run({command:'refresh'});assert.deepEqual(result.outcome,first.outcome);}
});
test('terminal state answer time and answer value drift fail refresh and preserve previous receipt',async t=>{
 for(const mutate of [q=>{q.state='pending';q.answer=null;q.resolved_at=null;},q=>{q.answer=null;},q=>{q.answer.value='weather';q.answer.label='Weather station';},q=>{q.resolved_at='2026-01-01T09:01:01.000Z';q.answer.answered_at=q.resolved_at;},q=>{q.resolution_policy='first';q.responder_scope='direct';q.target_user_id=OWNER;q.results=null;}]){
  const s=await setup(t);await selected(s);const before=await readFile(join(s.directory,'state.json'),'utf8');mutate(s.api.questions.get(id(1)));await assert.rejects(s.run({command:'refresh'}));assert.equal(await readFile(join(s.directory,'state.json'),'utf8'),before);
 }
});
test('agent identity original lifetime audience and observation clock stay fixed',async t=>{
 for(const mutate of [q=>q.asker.id=OTHER,q=>q.results.audience_count=4,q=>{q.created_at='2026-01-01T09:00:01.000Z';q.expires_at='2026-01-01T09:15:01.000Z';}]){
  const s=await setup(t);await s.run();const before=await readFile(join(s.directory,'state.json'),'utf8');mutate(s.api.questions.get(id(1)));await assert.rejects(s.run());assert.equal(await readFile(join(s.directory,'state.json'),'utf8'),before);
 }
 const s=await setup(t);await s.run();s.clock.value='2026-01-01T09:02:00.000Z';await s.run();s.clock.value='2026-01-01T09:01:00.000Z';await assert.rejects(s.run(),/regressed/);
});
test('expired and cancelled outcomes are exportable diagnostics and cannot start another poll',async t=>{
 for(const status of ['expired','cancelled']){const s=await setup(t);await s.run();s.clock.value='2026-01-01T09:16:00.000Z';s.api.terminal(id(1),status);const result=await s.run();assert.equal(result.status,status);assert.equal((await exportReceipt(s.directory,input)).outcome.classification,status);await s.run();assert.equal(posts(s.api),1);}
});
test('foreign recovery and earlier creation times cannot attach another Question',async t=>{
 for(const mutate of [q=>q.asker.id=OTHER,q=>q.data.attempt_id=id(90),q=>q.room.code='WRONG1234567',q=>{q.created_at='2026-01-01T08:58:00.000Z';q.expires_at='2026-01-01T09:13:00.000Z';}]){
  const s=await setup(t);s.api.controls.loseNext=true;await s.run();mutate(s.api.questions.get(id(1)));await assert.rejects(s.run({command:'recover',attachId:id(1)}));assert.equal((await s.saved()).attempts[0].questionId,null);assert.equal(posts(s.api),1);
 }
});
test('input credential room and owner changes fail before requests',async t=>{
 const s=await setup(t);await s.run();const calls=s.api.calls.length;
 for(const extra of [{input:{...input,title:'Changed'}},{token:'another-token'},{room:'OTHER1234567'},{config:{...CONFIG,expectedOwnerId:OTHER}}])await assert.rejects(s.run(extra));assert.equal(s.api.calls.length,calls);
});
test('state replay rejects terminal corruption and duplicate or null JSON without requests',async t=>{
 const s=await setup(t);await selected(s);const state=await s.saved();
 for(const mutate of [x=>x.attempts[0].terminal.outcome.answer.value='weather',x=>x.binding.agentId=OTHER,x=>x.attempts[0].observation.tally.options[0].count=8,x=>x.attempts[0].terminal.firstObservedAt='2027-01-01T09:00:00.000Z']){const copy=structuredClone(state);mutate(copy);assert.throws(()=>validateState(copy,input));}
 const calls=s.api.calls.length,path=join(s.directory,'state.json'),text=await readFile(path,'utf8');
 for(const malformed of ['null',text.replace('"version":','"version":1,"version":')]){await writeFile(path,malformed);await assert.rejects(s.run());assert.equal(s.api.calls.length,calls);}
});
test('abort before intent sends nothing; abort after intent leaves blocked uncertain creation',async t=>{
 const s=await setup(t),pre=new AbortController();pre.abort();await assert.rejects(s.run({signal:pre.signal}));assert.equal(posts(s.api),0);
 const controller=new AbortController();let writes=0;await assert.rejects(s.run({signal:controller.signal,write:async(...args)=>{await atomicJson(...args);if(++writes===2)controller.abort();}}));
 assert.equal(posts(s.api),0);assert.equal((await s.run()).status,'create_unknown');
});
test('lock stays held through an asynchronous atomic state write and excludes a competing run',async t=>{
 const s=await setup(t);let releaseWrite,entered;const waiting=new Promise(resolve=>{entered=resolve;});const gate=new Promise(resolve=>{releaseWrite=resolve;});let writes=0;
 const first=s.run({write:async(...args)=>{if(++writes===2){entered();await gate;}await atomicJson(...args);}});await waiting;
 await assert.rejects(s.run(),/lock|another/i);assert.equal(posts(s.api),0);releaseWrite();assert.equal((await first).status,'pending');assert.equal(posts(s.api),1);
});
test('reports and receipts are atomic private files; failed validation preserves prior export',async t=>{
 const s=await setup(t);await selected(s);await localReport(s.directory,input,{save:true});const receipt=await exportReceipt(s.directory,input),path=join(s.directory,'receipt.json');
 assert.equal(hash(await readJson(path)),hash(receipt));assert.equal((await stat(path)).mode&0o777,0o600);assert.equal((await stat(s.directory)).mode&0o777,0o700);
 const before=await readFile(path,'utf8');await assert.rejects(exportReceipt(s.directory,{...input,title:'Changed'}));assert.equal(await readFile(path,'utf8'),before);
});
test('storage rejects symlinks oversized files and competing locks',async t=>{
 const s=await setup(t);await writeFile(join(s.directory,'target'),'{}');await symlink(join(s.directory,'target'),join(s.directory,'link'));
 await assert.rejects(readJson(join(s.directory,'link')));await writeFile(join(s.directory,'large'),'x'.repeat(100));await assert.rejects(readText(join(s.directory,'large'),10));
 const release=await acquireLock(s.directory);await assert.rejects(acquireLock(s.directory));await release();
});
test('partial external credentials cannot borrow the room from dotenv',async t=>{
 const s=await setup(t),path=join(s.directory,'.env');await writeFile(path,'PINGROOM_TOKEN=file-token\nPINGROOM_ROOM=DEMO12345678\n');
 const partial={PINGROOM_TOKEN:'shell-token'};await loadEnvironment(partial,path);assert.equal(partial.PINGROOM_ROOM,undefined);await assert.rejects(loadConnection(s.directory,partial));
 const env={};await loadEnvironment(env,path);assert.deepEqual(await loadConnection(s.directory,env),{token:'file-token',room:ROOM_CODE});
});
test('successful HTTP raw JSON is strict before SDK decoding; redirects size invalidUTF8 and foreign routes fail',async()=>{
 for(const response of [()=>new Response('{"id":1,"id":2}'),()=>new Response('{"a":9007199254740993}'),()=>new Response(new Uint8Array([255])),()=>new Response('x'.repeat(512*1024+1)),()=>new Response(null,{status:302,headers:{location:'https://other.invalid'}})]){
  const client=makeClient({token:'fixture',fetchImpl:async()=>response()});await assert.rejects(client.questions.get(id(1)));
 }
 const client=makeClient({token:'fixture',fetchImpl:async()=>{throw Error('must not send');}});await assert.rejects(client.auth.disconnect(),/endpoint/);
});
test('transport deadline and abort bound stalled fetch and response streams',async()=>{
 const fetch=makeClient({token:'fixture',deadlineMs:20,fetchImpl:()=>new Promise(()=>{})});await assert.rejects(fetch.questions.get(id(1)));
 const body=makeClient({token:'fixture',deadlineMs:20,fetchImpl:async()=>new Response(new ReadableStream({pull:()=>new Promise(()=>{})}))});await assert.rejects(body.questions.get(id(1)));
 const controller=new AbortController(),empty=makeClient({token:'fixture',signal:controller.signal,fetchImpl:async()=>new Response(new ReadableStream({pull:out=>out.enqueue(new Uint8Array())}))});
 const timer=setTimeout(()=>controller.abort(),20);try{await assert.rejects(empty.questions.get(id(1)));}finally{clearTimeout(timer);}
});
test('failed remote refresh preserves the last observed snapshot without claiming it is current',async t=>{
 const s=await setup(t),first=await selected(s),before=await readFile(join(s.directory,'state.json'),'utf8');s.api.controls.readError=true;s.clock.value='2026-01-01T09:02:00.000Z';await assert.rejects(s.run({command:'refresh'}));
 assert.equal(await readFile(join(s.directory,'state.json'),'utf8'),before);assert.equal((await localReport(s.directory,input)).liveTally.observedAt,first.liveTally.observedAt);
});
test('large bounded poll exports100 sampled votes and exact999 total with private file size under1MiB',async t=>{
 const s=await setup(t);s.api.controls.audience=999;s.api.rooms[0].members=[{user_id:OWNER},...Array.from({length:999},(_,i)=>({user_id:id(i+50)}))];await s.run();
 const q=s.api.questions.get(id(1));s.api.tally(id(1),[333,333,333]);q.results.responses=Array.from({length:100},(_,i)=>({value:'gardens',label:'Garden sensors',responder:{id:id(i+50),display_name:null,profile_image_url:null,emoji:null,color:null},answered_at:s.clock.value}));s.api.answer(id(1),null);await s.run();
 const receipt=await exportReceipt(s.directory,input);assert.equal(receipt.liveTally.responseCount,999);assert.equal(receipt.liveTally.responses.length,100);const path=join(s.directory,'receipt.json');assert.ok((await stat(path)).size<1024*1024);assert.equal((await stat(path)).mode&0o777,0o600);assert.equal((await readFile(path,'utf8')).includes('offline-fixture-token'),false);
});
