import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, cp, symlink, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const source=fileURLToPath(new URL('..',import.meta.url));
const preload=String.raw`
import {existsSync,readFileSync,writeFileSync,appendFileSync} from 'node:fs';
const store=process.env.PROBE_STORE,questions=existsSync(store)?JSON.parse(readFileSync(store,'utf8')):[];
const save=()=>writeFileSync(store,JSON.stringify(questions));
const owner='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222',agent='33333333-3333-4333-8333-333333333333';
globalThis.fetch=async(raw,init)=>{
 if(process.env.PROBE_OFFLINE==='yes')throw Error('Unexpected network');const url=new URL(raw),path=url.pathname;
 if(url.origin!=='https://api.pingroom.io')throw Error('Unexpected origin');appendFileSync(process.env.PROBE_LOG,JSON.stringify({method:init.method,path})+'\n');
 if(init.method==='GET'&&path==='/api/agent/connection')return Response.json({flow_version:2,claim_mode:'agent_identity',status:'active',handle:'@demo',agent:{id:agent},owner:{id:process.env.PROBE_OWNER||owner,name:'Demo'}});
 if(init.method==='GET'&&path==='/api/agent/rooms')return Response.json([{invite_code:'DEMO12345678',type:'standard',is_public:false,members:[{user_id:owner},...(process.env.PROBE_SINGLE==='yes'?[]:[{user_id:other},{user_id:"01990000-0000-7000-8000-000000000020"},{user_id:"01990000-0000-7000-8000-000000000021"}])]}]);
 if(init.method==='POST'&&path==='/api/agent/rooms/DEMO12345678/questions'){
  const body=JSON.parse(init.body),now=new Date().toISOString();
  if(body.resolution_policy!=='all'||body.responder_scope!=='room'||body.target_user_id!==undefined)throw Error('Wrong poll request');
  const q={id:'01990000-0000-7000-8000-'+String(questions.length+1).padStart(12,'0'),kind:'question',is_handoff:false,
   prompt:body.prompt,context:body.context,options:body.options.map(({value,label})=>({value,label,primary:false,destructive:false})),
   text_input:null,responder_scope:'room',target_user_id:null,resolution_policy:'all',state:'pending',answer:null,
   results:{audience_count:3,response_count:0,options:body.options.map(({value,label})=>({value,label,count:0})),responses:[],viewer:null},
   expires_at:new Date(Date.parse(now)+900000).toISOString(),resolved_at:null,correlation_id:body.correlation_id,reply_to:null,data:body.data,created_at:now,
   room_code:'DEMO12345678',room:{code:'DEMO12345678'},asker:{type:'agent',id:agent}};
  if(process.env.PROBE_DEMOTE==='yes')Object.assign(q,{resolution_policy:'first',responder_scope:'direct',target_user_id:owner,results:null});
  questions.push(q);save();if(process.env.PROBE_LOST==='yes')throw Error('Lost response');return Response.json(q,{status:201});
 }
 if(init.method==='GET'&&path==='/api/agent/questions')return Response.json({questions});
 const q=questions.find(q=>path==='/api/agent/questions/'+q.id);
 if(init.method==='GET'&&q){
  const value=process.env.PROBE_ANSWER;
  if(value&&q.state==='pending'){q.state='answered';q.resolved_at=new Date().toISOString();q.answer=value==='TIE'?null:{value,label:q.options.find(o=>o.value===value)?.label,text:null,responder:null,answered_at:q.resolved_at};q.results.response_count=2;q.results.options[0].count=value==='TIE'?1:2;if(value==='TIE')q.results.options[1].count=1;}
  if(process.env.PROBE_COUNTS){const counts=JSON.parse(process.env.PROBE_COUNTS);q.results.response_count=counts.reduce((a,b)=>a+b,0);q.results.options.forEach((o,i)=>o.count=counts[i]);}
  if(process.env.PROBE_CANCEL==='yes'){q.state='cancelled';q.resolved_at=new Date().toISOString();q.answer=null;}
  save();if(process.env.PROBE_BAD_AGENT==='yes')q.asker.id=other;return Response.json(q);
 }
 throw Error('Unexpected route');
};
`;
async function fixture(t){const directory=await mkdtemp(join(tmpdir(),'poll-cli-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 await cp(join(source,'src'),join(directory,'src'),{recursive:true});await cp(join(source,'package.json'),join(directory,'package.json'));await cp(join(source,'config.example.json'),join(directory,'config.json'));
 await cp(join(source,'examples/poll.json'),join(directory,'poll.json'));await symlink(join(source,'node_modules'),join(directory,'node_modules'));await writeFile(join(directory,'preload.mjs'),preload);return directory;}
function cli(directory,command='run',{argument,answer='',offline=false,lost=false,envOverride={}}={}){
 const env={...process.env,PINGROOM_TOKEN:'offline-fixture-token',PINGROOM_ROOM:'DEMO12345678',PROBE_STORE:join(directory,'questions.json'),PROBE_LOG:join(directory,'requests.jsonl'),PROBE_ANSWER:answer,PROBE_OFFLINE:offline?'yes':'no',PROBE_LOST:lost?'yes':'no',...envOverride};
 for(const key of Object.keys(env))if(env[key]===undefined)delete env[key];delete env.NODE_OPTIONS;
 return new Promise((resolve,reject)=>{const child=spawn(process.execPath,['--import',join(directory,'preload.mjs'),join(directory,'src/cli.js'),command,...(argument?[argument]:[])],{cwd:tmpdir(),env,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',x=>stdout+=x);child.stderr.on('data',x=>stderr+=x);const timer=setTimeout(()=>child.kill('SIGKILL'),8000);child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('close',(code,signal)=>{clearTimeout(timer);resolve({code,signal,stdout,stderr,json:stdout.trim().startsWith('{')?JSON.parse(stdout):null});});});
}
const requests=async directory=>(await readFile(join(directory,'requests.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
const posts=async directory=>(await requests(directory)).filter(call=>call.method==='POST').length;
async function expect(directory,command,options,code,status){const result=await cli(directory,command,options);assert.equal(result.code,code,result.stderr||result.stdout);assert.equal(result.json.status,status);return result.json;}
async function complete(directory,value='gardens'){await expect(directory,'run',{},3,'pending');return expect(directory,'run',{answer:value},0,'complete');}

test('CLI previews without credentials and writes a private standalone selected receipt',async t=>{
 const d=await fixture(t),original=await readFile(join(d,'poll.json'),'utf8');const preview=await cli(d,'preview',{offline:true,envOverride:{PINGROOM_TOKEN:undefined,PINGROOM_ROOM:undefined}});assert.equal(preview.code,0,preview.stderr);assert.equal(preview.json.question.resolution_policy,'all');assert.equal(preview.json.source.pollId,'team-demo-topic');
 const result=await complete(d);assert.equal(result.outcome.answer.value,'gardens');assert.equal(result.binding.ownerId,'11111111-1111-4111-8111-111111111111');await expect(d,'run',{offline:true},0,'complete');
 const report=await expect(d,'report',{offline:true},0,'complete');assert.deepEqual(JSON.parse(await readFile(join(d,'.poll/report.json'),'utf8')),report);
 const exported=await expect(d,'export',{offline:true,envOverride:{PINGROOM_TOKEN:undefined,PINGROOM_ROOM:undefined}},0,'complete');const path=join(d,'.poll/receipt.json');assert.deepEqual(JSON.parse(await readFile(path,'utf8')),exported);assert.equal((await stat(path)).mode&0o777,0o600);assert.equal(await readFile(join(d,'poll.json'),'utf8'),original);assert.equal(await posts(d),1);
});
test('CLI tie is a complete recorded outcome, not an invented selected option',async t=>{const d=await fixture(t),result=await complete(d,'TIE');assert.equal(result.outcome.classification,'tie');assert.equal(result.outcome.answer,null);await expect(d,'export',{offline:true},0,'complete');assert.equal(await posts(d),1);});
test('CLI refresh updates live tally without overriding the stored terminal answer',async t=>{
 const d=await fixture(t),first=await complete(d),later=await expect(d,'refresh',{envOverride:{PROBE_COUNTS:'[0,1,0]'}},0,'complete');assert.deepEqual(later.outcome,first.outcome);assert.equal(later.liveTally.responseCount,1);assert.equal(later.liveTally.options[0].count,0);assert.equal(await posts(d),1);
});
test('CLI uncertain creation reports exit4 and recovers exact original ID without another POST',async t=>{
 const d=await fixture(t);await expect(d,'run',{lost:true},4,'create_unknown');await expect(d,'run',{},4,'create_unknown');await expect(d,'export',{offline:true},4,'create_unknown');
 const found=await expect(d,'find',{},4,'create_unknown');await expect(d,'recover',{argument:found.candidates[0].id,answer:'gardens'},0,'complete');assert.equal(await posts(d),1);
});
test('CLI demotion and cancellation are nonzero exportable diagnostics',async t=>{
 const demoted=await fixture(t),result=await expect(demoted,'run',{envOverride:{PROBE_DEMOTE:'yes'}},2,'demoted');assert.equal(result.questionId,'01990000-0000-7000-8000-000000000001');assert.equal(result.liveTally,null);await expect(demoted,'run',{offline:true},2,'demoted');await expect(demoted,'export',{offline:true},2,'demoted');assert.equal(await posts(demoted),1);
 const cancelled=await fixture(t);await expect(cancelled,'run',{},3,'pending');await expect(cancelled,'run',{envOverride:{PROBE_CANCEL:'yes'}},2,'cancelled');await expect(cancelled,'export',{offline:true},2,'cancelled');assert.equal(await posts(cancelled),1);
});
test('CLI inspect prints owner agent and room while wrong owner and single-member setup refuse sends',async t=>{
 const d=await fixture(t),inspection=await cli(d,'inspect');assert.equal(inspection.code,0,inspection.stderr);assert.ok(inspection.json.agentId);assert.equal(inspection.json.humanMemberIds.length,4);assert.equal(await posts(d),0);
 for(const envOverride of [{PROBE_OWNER:'22222222-2222-4222-8222-222222222222'},{PROBE_SINGLE:'yes'}]){const separate=await fixture(t);const result=await cli(separate,'run',{envOverride});assert.equal(result.code,1);assert.equal(await posts(separate),0);}
});
test('CLI partial environment refuses mixing; complete dotenv connection works',async t=>{
 const d=await fixture(t);await writeFile(join(d,'.env'),'PINGROOM_TOKEN=dotenv-fixture\nPINGROOM_ROOM=DEMO12345678\n');const partial=await cli(d,'run',{envOverride:{PINGROOM_TOKEN:'external',PINGROOM_ROOM:undefined}});assert.equal(partial.code,1);await assert.rejects(readFile(join(d,'requests.jsonl')),{code:'ENOENT'});await expect(d,'run',{envOverride:{PINGROOM_TOKEN:undefined,PINGROOM_ROOM:undefined}},3,'pending');
});
test('CLI source drift and extra arguments preserve existing export and make no request',async t=>{
 const d=await fixture(t);await complete(d);await expect(d,'export',{offline:true},0,'complete');const before=(await requests(d)).length,path=join(d,'.poll/receipt.json'),prior=await readFile(path,'utf8');
 assert.equal((await cli(d,'export',{argument:'/etc/passwd',offline:true})).code,1);const input=JSON.parse(await readFile(join(d,'poll.json'),'utf8'));input.title='Changed';await writeFile(join(d,'poll.json'),JSON.stringify(input));assert.equal((await cli(d,'run')).code,1);assert.equal((await cli(d,'export',{offline:true})).code,1);assert.equal((await requests(d)).length,before);assert.equal(await readFile(path,'utf8'),prior);
});
test('CLI duplicate input config and saved state keys fail strict raw JSON without replacement',async t=>{
 for(const file of ['poll.json','config.json']){const d=await fixture(t),text=await readFile(join(d,file),'utf8'),key=file==='poll.json'?'pollId':'expectedOwnerId';await writeFile(join(d,file),text.replace('"'+key+'":','"'+key+'":"duplicate","'+key+'":'));assert.equal((await cli(d,'run',{offline:true})).code,1);await assert.rejects(readFile(join(d,'requests.jsonl')),{code:'ENOENT'});}
 const d=await fixture(t);await expect(d,'run',{},3,'pending');const before=await posts(d),path=join(d,'.poll/state.json'),text=await readFile(path,'utf8');for(const value of ['null',text.replace('"version":','"version":1,"version":')]){await writeFile(path,value);assert.equal((await cli(d,'run')).code,1);assert.equal(await posts(d),before);}
});
test('CLI invalid remote asking agent preserves pending state and returns nonzero',async t=>{
 const d=await fixture(t);await expect(d,'run',{},3,'pending');const before=await readFile(join(d,'.poll/state.json'),'utf8');assert.equal((await cli(d,'run',{answer:'gardens',envOverride:{PROBE_BAD_AGENT:'yes'}})).code,1);assert.equal(await readFile(join(d,'.poll/state.json'),'utf8'),before);assert.equal(await posts(d),1);
});
test('CLI pending export is diagnostic with exit3, and refresh cannot create a poll',async t=>{
 const d=await fixture(t);assert.equal((await cli(d,'refresh')).code,1);assert.equal((await cli(d,'export',{offline:true})).code,1);await expect(d,'run',{},3,'pending');const receipt=await expect(d,'export',{offline:true},3,'pending');assert.equal(receipt.outcome,null);assert.equal(receipt.liveTally.responseCount,0);assert.equal(await posts(d),1);
});
