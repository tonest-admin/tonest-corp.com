const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const assert = require('node:assert/strict');
const folder = process.env.TONEST_FIX_DIR || path.join(__dirname,'..');
const workerPath = process.env.TONEST_WORKER_PATH || path.join(folder,'workers','meta-collector','entry.js');
const htmlPath = process.env.TONEST_REALTIME_PATH || path.join(folder,'public','realtime');
const backend=fs.readFileSync(workerPath,'utf8'),front=fs.readFileSync(htmlPath,'utf8');
const extract=(str,start,end) => {
  const a=str.indexOf(start),b=str.indexOf(end,a+start.length);
  assert.ok(a>=0 && b>a, 'missing function bounds '+start);
  return str.slice(a,b);
};
const snapshotSource=extract(front,'function doneAt(','function isStarted(')+extract(front,'function latestSuccessfulSnapshotRows(','function dedupeRows(');
const parseKst=v => {
  if(!v)return null;
  const s=String(v).trim().replace(' ','T');
  const d=new Date(/[zZ]|[+-]\d\d:\d\d$/.test(s)?s:s+'+09:00');
  return Number.isFinite(d.getTime())?d:null;
};
const latestSuccessfulSnapshotRows= new Function('parseKst',snapshotSource+'\nreturn latestSuccessfulSnapshotRows;')(parseKst);
const latest={id:'batch1',status:'collecting',last_error:null,last_polled_at:'2026-11-06T14:35:58'};
const old={batch_id:'batch1',last_seen_at:'2026-11-06T09:20:57',work_completed_at:null,actual_routes:['503C01','503C02','503D01','503D02','506D01']};
const now={batch_id:'batch1',last_seen_at:'2026-11-06T14:35:58',work_completed_at:null,actual_routes:['503C01','503C02','503D01','503D02']};
test('UI hides the stale Gunpo1 route-key duplicate after a successful poll',()=>{
  assert.deepEqual(latestSuccessfulSnapshotRows([old,now],[latest]),[now]);
});
test('UI keeps previous snapshot if META poll failed or batch is finalized',()=>{
  assert.equal(latestSuccessfulSnapshotRows([old,now],[{...latest,status:'error'}]).length,2);
  assert.equal(latestSuccessfulSnapshotRows([old,now],[{...latest,status:'finalized'}]).length,2);
  assert.equal(latestSuccessfulSnapshotRows([old,now],[{...latest,last_error:'META failure'}]).length,2);
});
test('UI preserves completed workers for one hour',()=>{
  const kst = new Date(Date.now()+9*3600000).toISOString().slice(0,-1);
  const completed = {...old,work_completed_at:kst};
  assert.deepEqual(latestSuccessfulSnapshotRows([completed,now],[latest]),[completed,now]);
});
test('UI keeps last successful data when batch stops polling',()=>{
  assert.deepEqual(latestSuccessfulSnapshotRows([old],[{...latest,last_polled_at:old.last_seen_at}]),[old]);
});
test('UI inline scripts are syntactically valid',()=>{
  const scripts=[...front.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
     .map(m=>m[1]).filter(x=>x.trim());
  assert.ok(scripts.length>0);
  for(const body of scripts) assert.doesNotThrow(()=>new vm.Script(body));
});
test('backend paginates META workers without truncating a successful response',async()=>{
  const fnSource=extract(backend,'async function fetchMetaByCodeChunks(','function workerPayload(');
  const responses=[];
  const fetcher=new Function('uniq','metaPage','workerPayload','metaContent','metaFailure',fnSource+'\nreturn fetchMetaByCodeChunks;')(
    a=>[...new Set(a)],
    async (_cookies,_url,payload)=>{
      responses.push(payload.page);
      const count=payload.page===0?100:21;
      return {success:true,status:200,body:{data:{content:Array.from({length:count},(_,i)=>({id:payload.page*100+i}))}}};
    },
    (codes,wave,date,pdd)=>({campCodes:codes,waveCode:wave,workDate:date,pddTime:pdd,page:0,size:100}),
    b=>b.data.content,
    (r)=>new Error('META '+r.status)
  );
  const result=await fetcher({},'https://example.test/workers',['SG33'],'WAVE2','2026-11-06');
  assert.equal(result.count,121);
  assert.deepEqual(responses,[0,1]);
});
test('backend fails safely when META pagination does not complete',async()=>{
  const fnSource=extract(backend,'async function fetchMetaByCodeChunks(','function workerPayload(');
  const fetcher=new Function('uniq','metaPage','workerPayload','metaContent','metaFailure',fnSource+'\nreturn fetchMetaByCodeChunks;')(
    a=>[...new Set(a)],
    async()=>({success:true,status:200,body:{data:{content:Array(100).fill({})}}}),
    codes=>({campCodes:codes,page:0,size:100}),
    b=>b.data.content,
    ()=>new Error('META failure')
  );
  await assert.rejects(fetcher({},'https://example.test/workers',['SG33'],'WAVE2','2026-11-06'),/META_PAGINATION_INCOMPLETE/);
});
test('a failed attempt keeps the last successful snapshot and excludes older duplicates',()=>{
  const batch={...latest,status:'error',last_error:'query failed',last_successful_snapshot_at:now.last_seen_at,last_polled_at:'2026-11-06T23:41:00'};
  assert.deepEqual(latestSuccessfulSnapshotRows([old,now],[batch]),[now]);
  assert.deepEqual(latestSuccessfulSnapshotRows([old,now],[{...batch,status:'finalized'}]),[old,now]);
});

test('only verified final rounds stay for one hour, without duplicating a replacement route set',()=>{
  const clock=Date.now();
  const finished={...old,wave:'WAVE1',current_round:3,round3_delivery_started_at:old.last_seen_at,
    work_completed_at:new Date(clock-3590000).toISOString()};
  const replacement={...now,wave:'WAVE1',actual_routes:[...finished.actual_routes].reverse()};
  assert.deepEqual(latestSuccessfulSnapshotRows([finished],[latest]),[finished]);
  assert.deepEqual(latestSuccessfulSnapshotRows([finished,replacement],[latest]),[replacement]);
  assert.deepEqual(latestSuccessfulSnapshotRows([{...finished,current_round:2}],[latest]),[]);
  assert.deepEqual(latestSuccessfulSnapshotRows([{...finished,work_completed_at:new Date(clock-3601000).toISOString()}],[latest]),[]);
});

// Cleanup now happens under the collector lease inside the snapshot RPC.
// Empty/failed responses must never prune workers, or restart per-minute history writes.
test('empty, failed or incomplete snapshots leave the last successful rows and history untouched',async()=>{
  for(const failure of ['empty','main','fresh']){
    const writes=[];
    const ctx={console,AbortSignal,URL,URLSearchParams,Headers,Request,Response,crypto:require('node:crypto').webcrypto};
    const root=path.dirname(workerPath);
    Object.assign(ctx,require(path.join(root,'rounds.mjs')),require(path.join(root,'tracks.mjs')));
    ctx.kstIsoAt=ctx.kstIso;
    vm.runInNewContext(backend.replace(/^import .+;$/gm,'').replace('export default {','globalThis.defaultWorker={'),ctx);
    Object.assign(ctx,{assertCollecting:async()=>{},loadMaster:async()=>[],loadSchedule:async()=>[],
      loadContractedRoutes:async()=>[],
      sb:async(_env,resource,init={})=>{
        if(init.method && init.method!=='GET')writes.push(resource);
        return [];
      },
      fetchMetaByCodeChunks:async(_cookies,_url,_codes,_wave,_date,pdd)=>{
        const failed=failure===(pdd?'fresh':'main');
        return {success:!failed,status:failed?503:200,body:{content:failure==='empty'?[]:[{workerInfo:{workerId:1}}]}};
      }});
    await assert.rejects(ctx.processBatch({},new Map(),{id:'b',camp_code:'__ALL__',meta_camp_codes:['SG33'],
      wave:'WAVE2',schedule_date:'2027-01-02',meta_work_date:'2027-01-02'},[],'lease'),/META_EMPTY_WORKERS|META 503/);
    assert.deepEqual(writes,[]);
  }
  assert.match(backend,/rpc\/tn_commit_realtime_snapshot/);
  assert.doesNotMatch(backend,/sb(?:Delete|Upsert|Post)\(env,\s*['"]meta_realtime_(?:history|current|fresh_current)/);
});


test('dashboard reads route warnings without retrieving the raw META response',()=>{
  const inline=[...front.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m=>m[1]).join('\n');
  const ctx={window:{},document:{getElementById:()=>({})},localStorage:{getItem:()=>null},console};
  vm.runInNewContext(inline.replace('boot();','globalThis.renderModel=toModel;'),ctx);
  const model=ctx.renderModel({wave:'WAVE2',route_alerts:[{type:'uncontracted',route:'501A01'}]});
  assert.deepEqual([...model.warns],['501A01 · 미계약 라우트']);
  assert.match(front,/route_alerts:raw_payload->route_alerts/);
  assert.doesNotMatch(front,/,raw_payload,/);
});
