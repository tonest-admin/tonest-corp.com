const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const code=fs.readFileSync(path.join(root,'workers/meta-collector/entry.js'),'utf8');
function backend(){
 const c={Request,Response,Headers,URL,URLSearchParams,TextEncoder,TextDecoder,AbortSignal,crypto:require('node:crypto').webcrypto,btoa,atob,console:{log(){},error(){}},fetch:async()=>new Response('[]'),setTimeout,clearTimeout};
 Object.assign(c,require('../workers/meta-collector/rounds.mjs'),require('../workers/meta-collector/tracks.mjs'));
 c.kstIsoAt=c.kstIso;
 vm.createContext(c);
 vm.runInContext(code.replace(/^import .+;$/gm,'').replace('export default {','globalThis.moduleDefault = {')+'\nglobalThis.T={BUILD_VERSION,expectedRounds,advanceProgress,activeTargets,campIndex,resolveSourceCamp,sourceCampCode,fetchMyVendor,fetchMetaByCodeChunks,ensureBatches,processBatch,runCollector,worker,metaPost,loadSchedule,storeFreshRows,keepMetaSessionAlive,heartbeatCampCodes,heartbeatIsAuthFailure};',c);
 c.override=(name,value)=>{c.__replacement=value;vm.runInContext(name+'=globalThis.__replacement',c)};
 return c;
}
const env={SUPABASE_URL:'https://synthetic.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'dummy-key',CAMP_DIRECTORY:{listCamps:async()=>[]}};
const camps=[['광주1','CL04'],['광주2','CL14'],['군포1','SG33'],['대구1','CL01B'],['대구2','CL01A'],['대구3','CL18'],['대구4','CL12'],['대구5','CL25'],['동탄1','SG34']];
const master=camps.map(([camp,code])=>({camp,code,mb_camp:'본캠프'}));
const sample=(camp,code,n)=>({campInfo:{campCode:code,campName:camp},workerInfo:{coupangId:'driver'+n,workerName:'기사'+n,workSubRoutes:['126A01']},deliverySummary:{assignedCount:1,scannedCount:4,completedCount:5,impossibleCount:0,pddMissCount:0},freshbagSummary:{assignedCount:1,collectedCount:0}});
const batch=(wave='WAVE1')=>({id:'b',camp_code:'__ALL__',camp_name:'투네스트 전체',meta_camp_codes:camps.map(x=>x[1]),wave,schedule_date:'2026-10-09',meta_work_date:'2026-10-10',expected_rounds:wave==='WAVE1'?3:2,status:'collecting'});
test('deployed collector version and expected rounds agree with the deployment check',()=>{const t=backend().T;assert.ok(fs.readFileSync(path.join(root,'.github/workflows/test-realtime.yml'),'utf8').includes("expected='"+t.BUILD_VERSION+"'"));assert.equal(t.expectedRounds({wave:'WAVE1'}),3);assert.equal(t.expectedRounds({wave:'WAVE2'}),2)});
test('nested source camp aliases resolve to nine camp names',()=>{const c=backend(),i=c.T.campIndex(master);for(const [name,code] of camps){const r=c.T.resolveSourceCamp({workerInfo:{workSubRoutes:['126A01']},campInfo:{campCode:code}},i,true);assert.equal(r.name,name);assert.equal(r.code,code)}});
test('a mobile camp code alias resolves to its parent camp',()=>{const c=backend(),i=c.T.campIndex([{camp:'동탄1',code:'SG34'},{camp:'동탄1',code:'MC12'}]);const x=c.T.resolveSourceCamp({campInfo:{campCode:'MC12'}},i,true);assert.equal(x.name,'동탄1')});
test('absent camp code is visible as unmapped, not invented as __ALL__',()=>{const c=backend();const r=c.T.resolveSourceCamp({workerInfo:{coupangId:'x'}},c.T.campIndex(master),true);assert.equal(r.code,'META_UNMAPPED')});
test('one __ALL__ batch bootstraps nine contracted camps and pauses legacy batches (without deletion)',async()=>{
 const c=backend(),calls=[],legacy=camps.map(([name,code])=>({camp_code:code,camp_name:name,status:'collecting',schedule_date:'2026-10-09',wave:'WAVE1'}));
 c.override('activeTargets',()=>[{date:'2026-10-09',wave:'WAVE1'}]);
 c.override('fetchMyVendor',async()=>({contractedCampCodes:camps.map(x=>x[1])}));
 c.override('sb',async(e,p,init={})=>{calls.push({p,method:init.method||'GET',body:init.body?JSON.parse(init.body):null});if(p.startsWith('meta_realtime_batch?select'))return legacy;return []});
 const res=await c.T.ensureBatches(env,new Map(),[]);
 const inserted=calls.filter(x=>x.method==='POST');assert.equal(inserted.length,1);assert.equal(inserted[0].body.length,1);
 assert.equal(inserted[0].body[0].meta_camp_codes.length,9);assert.equal(inserted[0].body[0].expected_rounds,3);
 const paused=calls.filter(x=>x.method==='PATCH');assert.equal(paused.length,1);assert.match(paused[0].p,/camp_code=neq.__ALL__/);
 assert.equal(res[0].retired[0].count,9);
 assert(!calls.some(x=>x.method==='DELETE'));
});
test('existing aggregate avoids re-reading vendor /v1/my-vendor',async()=>{
 const c=backend(),calls=[];c.override('activeTargets',()=>[{date:'2026-10-09',wave:'WAVE1'}]);
 c.override('fetchMyVendor',async()=>{throw new Error('repeated my-vendor request')});
 c.override('sb',async(e,p,init={})=>{calls.push(p);return [{camp_code:'__ALL__',status:'collecting',schedule_date:'2026-10-09',wave:'WAVE1'}]});
 const res=await c.T.ensureBatches(env,new Map(),[]);assert.equal(res[0].created.length,0);assert.equal(calls.length,1)
});
test('multi-camp night collection saves nine real-camp driver rows in one upsert',async()=>{
 const c=backend(),calls=[];const readings=camps.map(([name,code],i)=>sample(name,code,i));
 c.override('assertCollecting',async()=>{});
 c.override('loadMaster',async()=>master);
 c.override('loadSchedule',async()=>[]);
 c.override('fetchMetaByCodeChunks',async(cookies,url,codes)=>{assert.equal(codes.length,9);return {success:true,body:{data:{content:readings}}}});
 c.override('sb',async(e,p,init={})=>{
   calls.push({p,method:init.method||'GET',body:init.body?JSON.parse(init.body):null});
   if(p.startsWith('tonest_route_info?'))return camps.map(([camp])=>({camp,route_code:'126A01'}));
   if(p.startsWith('meta_realtime_current?select=meta_worker_key'))return readings.map((r,i)=>({meta_worker_key:'camp:'+camps[i][1]+'|coupang:driver'+i,driver_name:'기사'+i,work_completed_at:null}));
   return [];
 });
 const res=await c.T.processBatch(env,new Map(),batch(),[],'lease');
 const write=calls.find(x=>x.p==='rpc/tn_commit_realtime_snapshot'&&x.method==='POST');
 assert(write);assert.equal(write.body.p_token,'lease');assert.equal(write.body.p_fresh,null);assert.equal(write.body.p_rows.length,9);
 assert.equal(new Set(write.body.p_rows.map(r=>r.camp_name)).size,9);assert(write.body.p_rows.every(r=>r.current_round===1&&r.expected_rounds===3));
 assert(write.body.p_rows.every(r=>r.camp_code!=='__ALL__'));
 assert(write.body.p_rows.every(r=>r.meta_worker_key.startsWith('camp:')));
 assert(write.body.p_rows.every(r=>r.extra_routes.length===0));
 assert.equal(res.resolved_camps,9);assert.equal(res.unmapped_workers,0);
 assert.equal(calls.filter(x=>x.p==='rpc/tn_commit_realtime_snapshot').length,1);
 assert(calls.length<50);
});
test('day fresh status maps across nine camps with bounded requests',async()=>{
 const c=backend(),calls=[];c.override('assertCollecting',async()=>{});c.override('loadMaster',async()=>master);c.override('loadSchedule',async()=>[]);
 const rows=camps.map(([name,code],i)=>sample(name,code,i));
 c.override('fetchMetaByCodeChunks',async()=>({success:true,body:{data:{content:rows}}}));
 c.override('sb',async(e,p,init={})=>{calls.push({p,method:init.method||'GET',body:init.body?JSON.parse(init.body):null});return []});
 const res=await c.T.processBatch(env,new Map(),batch('WAVE2'),[],'lease');
 const commits=calls.filter(x=>x.p==='rpc/tn_commit_realtime_snapshot'&&x.method==='POST');
 assert.equal(commits.length,1);
 const {p_rows,p_fresh,p_token}=commits[0].body;
 assert.equal(p_token,'lease');assert.equal(p_rows.length,9);assert.equal(p_fresh.length,9);
 assert(p_rows.every(r=>r.current_round===1&&r.expected_rounds===2));
 assert.equal(new Set(p_fresh.map(r=>r.camp_name)).size,9);
 assert.deepEqual(p_fresh.map(r=>r.meta_worker_key),p_rows.map(r=>r.meta_worker_key));
 assert.equal(calls.filter(x=>x.method==='DELETE').length,0);
 assert.equal(res.resolved_camps,9);assert(calls.length<50);
});
test('no admin authentication means collection control is rejected',async()=>{
 const c=backend(),r=await c.T.worker.fetch(new Request('https://w.test/collector/control',{method:'POST',body:'{"paused":true}'}),env,{});assert.equal(r.status,401);
});
test('pause state is respected before META or schema validation',async()=>{
 const c=backend();c.override('sessionState',async()=>({collector_paused:true}));c.override('ensureBatches',async()=>{throw new Error('should not query META while paused')});const x=await c.T.runCollector(env);assert.equal(x.paused,true)
});
test('HTTP META pagination reads all pages without silent truncation',async()=>{
 const c=backend();let calls=0;c.override('metaPage',async()=>{calls++;return {success:true,status:200,body:{data:{content:Array.from({length:calls<3?100:3},()=>({workerInfo:{coupangId:'id'}}))}}}});
 const r=await c.T.metaPost(new Map(),'https://test.test/meta',{campCodes:['CL04'],size:100,page:0});assert.equal(calls,3);assert.equal(r.body.data.content.length,203)
});
test('frontend aggregate current hides paused per-camp duplicates only after a successful poll',()=>{
 const frontend=fs.readFileSync(path.join(root,'public/realtime'),'utf8');
 assert(frontend.includes('aggregatedReady'));
 assert(frontend.includes('b.camp_code===\'__ALL__\''));
});

// Independent heartbeat regression: verified from Chunwoo's camp POST and
// cookie-rotation rules, without connecting to a real Coupang session.
test('idle META heartbeat persists rotated cookies before they expire',async()=>{
 const c=backend(),calls=[];
 const state={cookie_bundle:'WEB-GATEWAY-SESSION=old; SESSION_EXPIRATION_TIME=oldtime',status:'active',updated_at:'2026-10-10T00:00:00Z',last_success_at:'2026-10-09T00:00:00Z'};
 c.override('sb',async(e,p,init={})=>{
   calls.push({p,method:init.method||'GET',body:init.body?JSON.parse(init.body):null});
   if(p.startsWith('meta_realtime_batch?'))return [{meta_camp_codes:['CL04','CL01A','SG34']}];
   if(p.startsWith('meta_backend_state?id=eq.1')&&(!init.method||init.method==='GET'))return [state];
   if(init.method==='PATCH')return [{id:1}];return [];
 });
 c.override('metaPage',async(cookies,url,payload)=>{
   assert.match(url,/camps\/work-status\/search/);assert.deepEqual([...payload.campCodes],['CL04','CL01A','SG34']);
   const rotated=new Response(null);
   rotated.headers.append('set-cookie','WEB-GATEWAY-SESSION=rotated; Path=/; Secure');
   rotated.headers.append('set-cookie','SESSION_EXPIRATION_TIME=newtime; Path=/; Secure');
   cookies.absorb(rotated,url);
   return {success:true,status:200,raw:'{"message":"SUCCESS"}',body:{message:'SUCCESS',data:{content:[]}}};
 });
 const result=await c.T.keepMetaSessionAlive(env);
 assert.equal(result.ok,true);assert.equal(result.sessionSaved,true);
 const row=calls.find(x=>x.method==='PATCH');assert(row);
 assert.match(row.p,/updated_at=eq\./);assert.match(row.body.cookie_bundle,/WEB-GATEWAY-SESSION=rotated/);
 assert.match(row.body.cookie_bundle,/SESSION_EXPIRATION_TIME=newtime/);
 assert.equal(row.body.cookie_jar.find(c=>c.name==='WEB-GATEWAY-SESSION').value,'rotated');
 assert.equal(row.body.status,'active');assert.equal(row.body.last_error,null);assert(row.body.last_success_at);
});

test('one session heartbeat needs no active batch: /v1/my-vendor fallback',async()=>{
 const c=backend();let vendorReads=0;
 c.override('sb',async(e,p,init={})=>p.startsWith('meta_realtime_batch?')?[]:init.method==='PATCH'?[{id:1}]:[]);
 c.override('fetchMyVendor',async()=>{vendorReads++;return {contractedCampCodes:['CL04','CL14']}});
 c.override('metaPage',async(cookies,url,payload)=>({status:200,success:true,raw:'',body:{data:{content:[]}}}));
 const result=await c.T.keepMetaSessionAlive(env,{state:{status:'active',cookie_bundle:'s=x'}});
 assert.equal(result.ok,true);assert.equal(vendorReads,1);assert.equal(result.codesProbed,2);
});

test('intermittent META 503 does not mark a still-valid login expired',async()=>{
 const c=backend(),patches=[];
 c.override('sb',async(e,p,init={})=>{
   if(p.startsWith('meta_realtime_batch?'))return [{meta_camp_codes:['CL04']}];
   if(init.method==='PATCH'){patches.push(JSON.parse(init.body));return [{id:1}];}return [];
 });
 c.override('metaPage',async()=>({success:false,status:503,raw:'Service temporarily unavailable'}));
 const result=await c.T.keepMetaSessionAlive(env,{state:{status:'active',cookie_bundle:'s=x'}});
 assert.equal(result.ok,false);assert.equal(result.expired,false);assert.equal(patches[0].status,'active');
 assert.equal(patches[0].last_success_at,undefined);
});

test('401 authentication failure changes session to expired; paused means zero external calls',async()=>{
 const c=backend(),calls=[];
 c.override('sb',async(e,p,init={})=>{
  calls.push(p);if(p.startsWith('meta_realtime_batch?'))return [{meta_camp_codes:['CL04']}];
  if(init.method==='PATCH'){calls.push(JSON.parse(init.body).status);return [{id:1}];}return [];
 });
 c.override('metaPage',async()=>({success:false,status:401,raw:'Unauthorized'}));
 const result=await c.T.keepMetaSessionAlive(env,{state:{cookie_bundle:'s=x',status:'active'}});
 assert.equal(result.ok,false);assert.equal(result.expired,true);assert(calls.includes('expired'));
 const before=calls.length;
 const paused=await c.T.keepMetaSessionAlive(env,{state:{collector_paused:true,cookie_bundle:'s=x'}});
 assert.equal(paused.skipped,'collector_paused');assert.equal(calls.length,before);
});

test('the dedicated 5-minute cron dispatches heartbeat regardless of browser',async()=>{
 const c=backend(),events=[];
 c.override('keepMetaSessionAlive',async(e,opt)=>{events.push('heartbeat');return {ok:true};});
 c.override('runCollector',async()=>{events.push('collect');return {ok:true};});
 let done;
 c.moduleDefault.scheduled({cron:'*/5 * * * *'},env,{waitUntil:p=>done=p});await done;
 c.moduleDefault.scheduled({cron:'* * * * *'},env,{waitUntil:p=>done=p});await done;
 assert.deepEqual(events,['heartbeat','collect']);
});

test('idle collector runs heartbeat instead of doing nothing',async()=>{
 const c=backend(),calls=[];
 c.override('sessionState',async()=>({cookie_bundle:'WEB-GATEWAY-SESSION=abc',collector_paused:false,status:'active'}));
 c.override('ensureBatches',async()=>[]);
 c.override('dueBatches',async()=>[]);
 c.override('keepMetaSessionAlive',async()=>{calls.push('hb');return {ok:true,status:200};});
 const result=await c.T.runCollector(env);
 assert.equal(result.ok,true);assert.equal(result.due,0);assert.deepEqual(calls,['hb']);
});

test('recent refresh skips redundant keepalive to avoid overlapping cookie rotation',async()=>{
 const c=backend(),calls=[];
 c.override('sb',async(e,p)=>{calls.push(p);return []});
 const result=await c.T.keepMetaSessionAlive(env,{state:{status:'active',cookie_bundle:'s=x',last_success_at:new Date().toISOString()},skipRecent:true});
 assert.equal(result.ok,true);assert.equal(result.skipped,'recent_poll_refreshed_session');assert.equal(calls.length,0);
});

test('META HTTP 503 HTML is a transient failure rather than MFA expiration',async()=>{
 const c=backend();c.fetch=async()=>new Response('<html>server unavailable</html>',{status:503,headers:{'content-type':'text/html'}});
 await assert.rejects(c.T.fetchMyVendor(new Map()),e=>e.status===503&&!e.metaAuthRequired);
});

test('META 200 login HTML is recognized as an actually invalid session',async()=>{
 const c=backend();c.fetch=async()=>new Response('<html><title>Keycloak login</title></html>',{status:200,headers:{'content-type':'text/html'}});
 await assert.rejects(c.T.fetchMyVendor(new Map()),e=>e.status===200&&e.metaAuthRequired===true);
});

test('heartbeat update never overwrites a newer concurrent session',async()=>{
 const c=backend(),updates=[];
 c.override('sb',async(e,p,init={})=>{
  if(p.startsWith('meta_realtime_batch?'))return [{meta_camp_codes:['CL04']}];
  if(init.method==='PATCH'){updates.push(p);return [];}
  return [];
 });
 c.override('metaPage',async()=>({status:200,success:true,raw:'',body:{message:'SUCCESS'}}));
 const result=await c.T.keepMetaSessionAlive(env,{state:{cookie_bundle:'session=old',status:'active',updated_at:'2026-10-10T00:00:00Z'}});
 assert.equal(result.ok,true);assert.equal(result.skipped,'concurrent_session_refresh');
 assert.equal(updates.length,1);assert.match(updates[0],/updated_at=eq/);
});

test('an active recent poll does not suppress scheduled OAuth renewal or trigger an extra probe',async()=>{
 const c=backend(),events=[];
 const state={cookie_bundle:'session=fake',last_success_at:new Date().toISOString(),status:'active'};
 c.override('refreshOAuthSession',async()=>{events.push('renew');return {ok:true,stage:'silent-oauth-renew'}});
 c.override('metaPage',async()=>{events.push('probe');throw Error('unexpected probe')});
 assert.equal((await c.T.keepMetaSessionAlive(env,{state,renew:true,skipRecent:true})).stage,'silent-oauth-renew');
 const paused=await c.T.keepMetaSessionAlive(env,{state:{...state,collector_paused:true},renew:true});
 assert.equal(paused.skipped,'collector_paused');
 assert.deepEqual(events,['renew']);
});

test('a 200 interstitial is not a login, and a real login page is not a valid snapshot',async()=>{
 const c=backend();
 assert.equal(c.T.heartbeatIsAuthFailure({status:200,raw:'<html>temporary maintenance</html>'}),false);
 assert.equal(c.T.heartbeatIsAuthFailure({status:503,raw:'<html>Keycloak login</html>'}),false);
 c.override('metaPage',async()=>({status:200,success:false,raw:'<html><form id="kc-form-login"></form></html>'}));
 await assert.rejects(c.T.fetchMetaByCodeChunks(new Map(),'https://test.test/workers',['X'],'WAVE2','2027-01-02'),
   err=>err.metaAuthRequired===true&&err.status===200);
});

test('worker pagination fetches each page exactly once, including full final pages',async()=>{
 const c=backend(),pages=[];
 c.override('metaPage',async(_cookies,_url,payload)=>{
  const page=payload.page;
  pages.push(page);
  return {success:true,status:200,body:{data:{last:page===1,totalPages:2,content:Array.from({length:100},(_,i)=>({id:100*page+i}))}}};
 });
 const result=await c.T.fetchMetaByCodeChunks(new Map(),'https://test.test/workers',['X'],'WAVE2','2027-01-02');
 assert.deepEqual(pages,[0,1]);
 assert.equal(result.count,200);
 assert.equal(new Set(result.body.data.content.map(x=>x.id)).size,200);
});

function overlap() {
 const c=backend(),events=[];
 const due=['WAVE1','WAVE2'].map((wave,i)=>({...batch(wave),id:'b'+i}));
 c.override('sessionState',async()=>({cookie_bundle:'WEB-GATEWAY-SESSION=fake',status:'active'}));
 c.override('ensureBatches',async()=>[]);
 c.override('dueBatches',async()=>due);
 c.override('loadDriverDirectory',async()=>{events.push('directory');return []});
 c.override('saveSession',async(_e,_cookies,status)=>events.push('session:'+status));
 c.override('sb',async(_e,p,init)=>{
  const body=JSON.parse(init.body);
  if(p.startsWith('rpc/')){events.push(p+':'+body.p_batch_id);return true}
  events.push('update:'+body.status);return [];
 });
 return {c,events};
}
test('one tick collects both overlapping shifts with separate leases and one session save',async()=>{
 const {c,events}=overlap(),tokens=new Set();
 c.override('processBatch',async(_e,cookies,b,_d,lease)=>{
   events.push(b.wave);tokens.add(lease);
   if(b.wave==='WAVE1')cookies.testRotation=true;
   else assert.equal(cookies.testRotation,true);
   return {wave:b.wave};
 });
 const r=await c.T.runCollector(env);
 assert.equal(r.successful,2);assert.equal(r.deferred,0);assert.equal(tokens.size,2);
 assert.deepEqual(events.filter(e=>e.startsWith('WAVE')),['WAVE1','WAVE2']);
 assert.equal(events.filter(e=>e==='directory').length,1);
 assert.deepEqual(events.filter(e=>e.startsWith('session:')),['session:active']);
 for(const id of ['b0','b1'])for(const op of ['claim','release'])
   assert(events.includes('rpc/meta_'+op+'_realtime_batch:'+id));
});
test('one non-auth error does not starve the other shift, but an expired session stops both',async()=>{
 for(const expired of [false,true]){
  const {c,events}=overlap();
  c.override('processBatch',async(_e,_cookies,b)=>{
   if(b.wave==='WAVE1')throw Object.assign(new Error('transient'),{status:expired?401:503,metaAuthRequired:expired});
   events.push('day');return {wave:b.wave};
  });
  const r=await c.T.runCollector(env);
  assert.equal(r.ok,false);
  assert.equal(events.includes('day'),!expired);
  assert(events.includes('rpc/meta_release_realtime_batch:b0'));
  assert.deepEqual(events.filter(e=>e.startsWith('session:')),[expired?'session:expired':'session:active']);
 }
});
test('one invalid 200 retries only its own page once, no fabricated rows',async()=>{
 const c=backend();let calls=0;
 c.override('metaPage',async()=>++calls===1?{status:200,success:false,raw:'{}'}:{status:200,success:true,body:{content:[{x:1}]}});
 const r=await c.T.fetchMetaByCodeChunks(new Map(),'https://test.test/workers',['X'],'WAVE2','2027-01-02');
 assert.equal(calls,2);assert.equal(r.count,1);
 calls=0;c.override('metaPage',async()=>{calls++;return {status:200,success:false,raw:'{}'}});
 await assert.rejects(c.T.fetchMetaByCodeChunks(new Map(),'https://test.test/workers',['X'],'WAVE2','2027-01-02'));
 assert.equal(calls,2);
});

test('cron records its scheduled KST minute, separate from the real sample time',async()=>{
 const c=backend(),inputs=[];
 c.override('runCollector',async(_env,forced,minute)=>{inputs.push([forced,minute])});
 let done;
 c.moduleDefault.scheduled({cron:'* * * * *',scheduledTime:Date.parse('2027-01-02T15:00:57Z')},env,{waitUntil:p=>done=p});
 await done;
 assert.deepEqual(inputs,[[false,'2027-01-03T00:00:00.000']]);
});
test('minute review cannot stop maintenance heartbeat',async()=>{
 const c=backend(),seen=[];
 c.override('keepMetaSessionAlive',async()=>{seen.push('heartbeat');return {ok:true}});
 c.override('sb',async(_e,p)=>{
   if(p==='rpc/tn_maintain_realtime_minutes'){seen.push('review');throw Error('maintenance unavailable')}
   return [];
 });
 let done;
 c.moduleDefault.scheduled({cron:'*/5 * * * *'},env,{waitUntil:p=>done=p});await done;
 assert.deepEqual(seen,['heartbeat','review']);
});
