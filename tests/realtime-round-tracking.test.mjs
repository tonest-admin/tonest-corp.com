import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {advanceProgress, expectedRounds, tsMs, kstIso as kstIsoAt} from '../workers/meta-collector/rounds.mjs';
import {matchAnonymousTracks} from '../workers/meta-collector/tracks.mjs';

const day = '2027-01-02', next = '2027-01-03';
const time = (clock, date=day) => date+'T'+clock+':00.000';
const batch = {id:'b',wave:'WAVE2',camp_code:'__ALL__',meta_camp_codes:['X'],
  schedule_date:day,meta_work_date:day,last_successful_snapshot_at:time('14:25')};
function old(key, routes, extra={}) {
  return {batch_id:'b',schedule_date:day,meta_work_date:day,wave:'WAVE2',camp_code:'X',
    meta_worker_key:'camp:X|anon:'+key,actual_routes:routes,delivery_completed:5,
    last_seen_at:batch.last_successful_snapshot_at,...extra};
}
const incoming = (routes,extra={}) => ({camp:'X',routes,completed:5,anonymous:true,...extra});
const link = (p,q,at=time('14:26')) => matchAnonymousTracks(p,q,batch,at);

test('unique whole sets keep both histories despite shared routes, reordering and an outage',()=>{
  const a=old('a',['A','S']), b=old('b',['B','S']);
  const x=incoming(['s','A','S']), y=incoming(['S','B']);
  for (const input of [[x,y],[y,x]]) {
    const matches=link([b,a],input,time('14:48'));
    assert.equal(matches.get(x),a);
    assert.equal(matches.get(y),b);
  }
});

test('a changed set needs reciprocal exclusive routes and a recent successful poll',()=>{
  const a=old('a',['A','B','S']), b=old('b',['C','S']);
  const x=incoming(['A','B','T']), y=incoming(['T','C','S']);
  for (const rows of [[a,b],[b,a]]) {
    const matches=link(rows,[y,x]);
    assert.equal(matches.get(x),a);
    assert.equal(matches.get(y),b);
  }
  assert.equal(link([a,b],[x,y],time('14:48')).size,0);
  assert.equal(link([a],[incoming(['A']),incoming(['B','S'])]).size,0);
  assert.equal(link([a,b],[incoming(['A','B','S','C'])]).size,0);
  assert.equal(link([a,b],[incoming(['S'])]).size,0);
  assert.equal(link([old('a',['A','B','C'])],[incoming(['B','D','E'])]).size,0);
});

test('reject identical ambiguous sets, stale rows, identified drivers, resets and scope mismatches',()=>{
  const a=old('a',['A']), q=incoming(['A']);
  assert.equal(link([a,old('b',['A'])],[q]).size,0);
  assert.equal(link([a],[q,incoming(['A'])]).size,0);
  assert.equal(link([old('a',[])],[incoming([])]).size,0);
  for (const change of [{camp_code:'Y'},{batch_id:'different'},{meta_work_date:next},{schedule_date:next},
    {wave:'WAVE1'},{last_seen_at:time('14:24')},{delivery_completed:6},{driver_pk:1},{driver_name:'X'},
    {coupang_id:'id'},{meta_worker_key:'camp:X|workerSrl:1'}]) {
    assert.equal(link([{...a,...change}],[q]).size,0);
  }
  assert.equal(link([a],[{...q,anonymous:false}]).size,0);
});

// Exercise the actual scheduled collector through its snapshot RPC, with
// external I/O stubbed. JSON round-trip every sample just like PostgREST.
const worker=readFileSync(new URL('../workers/meta-collector/entry.js',import.meta.url),'utf8');
function collector(wave='WAVE2', control={}) {
  const b={...batch,wave,expected_rounds:2,meta_work_date:wave==='WAVE1'?next:day,last_successful_snapshot_at:null};
  let rows=[], sample=[], at, patch;
  const context={expectedRounds,advanceProgress,tsMs,kstIsoAt,matchAnonymousTracks,crypto:webcrypto,
    Date:class extends Date { static now(){return tsMs(at);} },URL,URLSearchParams,console};
  vm.runInNewContext(worker.replace(/^import .+;$/gm,'').replace('export default {','globalThis.workerModule = {'),context);
  Object.assign(context,{
    assertCollecting:async()=>{}, loadMaster:async()=>[{camp:'Test',code:'X'}],
    loadContractedRoutes:async()=>[],loadSchedule:async()=>[],
    fetchMetaByCodeChunks:async(...args)=>({success:true,body:{content:args[5]?[]:sample}}),
    sb:async(_env,path,req={})=>{
      if(path.startsWith('meta_realtime_current?')){
        const cols=new URLSearchParams(path.split('?')[1]).get('select').split(',');
        assert(!cols.includes('*')&&!cols.includes('raw_payload'));
        if(cols.includes('batch_id'))assert(cols.includes('round_tracking:raw_payload->round_tracking'));
        return rows.map(row=>Object.fromEntries(cols.map(k=>k==='round_tracking:raw_payload->round_tracking'
          ? ['round_tracking',row.raw_payload.round_tracking] : [k,row[k]])));
      }
      const value=JSON.parse(req.body);
      if(path.startsWith('meta_realtime_batch?')){patch=value;Object.assign(b,value);return [];}
      if(path==='rpc/meta_finalize_realtime_batch'){
        assert.equal(value.p_batch_id,'b');
        assert.equal(b.status,'completion_candidate');
        assert(b.stable_complete_poll_count>=2);
        control.finalized=at;
        return {ok:true};
      }
      assert.equal(path,'rpc/tn_commit_realtime_snapshot');
      assert.equal(value.p_token,'lease');
      rows=value.p_rows;
      b.last_successful_snapshot_at=value.p_seen_at;
      return 'unresolved' in control ? {unresolved_identity_count:control.unresolved} : {unresolved_identity_count:0};
    }
  });
  return async(clock,observations)=>{
    sample=observations.map(([routes,scannedCount,completedCount,assignedCount=0,bag=0,returns=0,impossibleCount=0,pddMissCount=0])=>({
      workerInfo:{workSubRoutes:routes,workCampCode:'X',workWaveCode:wave},
      deliverySummary:{scannedCount,completedCount,assignedCount,impossibleCount,pddMissCount},
      freshbagSummary:{assignedCount:bag},returnSummary:{assignedCount:returns}
    }));
    at=time(clock,wave==='WAVE1'&&clock<'12:00'?next:day);
    await context.processBatch({},new Map(),b,[],'lease');
    return {rows,patch};
  };
}

test('day: shared routes maintain two independent run boundaries across allocation and new scans',async()=>{
  const poll=collector(),a=['A','B','S'],b=['C','D','S'];
  const {rows:[first,other]}=await poll('09:10',[[a,294,0],[b,354,0]]);
  await poll('11:22',[[b,343,11],[a,302,1]]);
  await poll('14:57',[[a,92,214,179],[b,58,291,117]]);
  await poll('14:58',[[b,57,292,117],[a,92,214,180]]);
  await poll('15:22',[[a,98,214,174],[b,57,292,117]]);
  const {rows:[pending]}=await poll('15:24',[[a,117,214,155,3,4],[b,57,292,118]]);
  assert.equal(pending.current_round,1);
  const {rows:[second]}=await poll('15:28',[[a,137,214,135,4,3],[b,57,292,119]]);
  assert.equal(second.current_round,2);
  assert.equal(second.round2_scan_started_at,time('15:22'));
  assert.equal(second.round2_delivery_started_at,null);
  await poll('15:33',[[b,65,292,111],[a,140,214,132]]);
  await poll('16:17',[[b,176,293],[a,269,214]]);
  const {rows:[x,y]}=await poll('16:41',[[a,268,215],[b,161,308]]);
  assert.equal(x.meta_worker_key,first.meta_worker_key);
  assert.equal(y.meta_worker_key,other.meta_worker_key);
  assert.equal(x.round1_scan_started_at,time('09:10'));
  assert.equal(x.round1_delivery_started_at,time('11:22'));
  assert.equal(x.round2_delivery_started_at,time('16:41'));
  assert.equal(y.round2_scan_started_at,time('15:33'));
  assert.equal(y.round2_delivery_started_at,time('16:17'));
  assert.equal(y.expected_rounds,2);
  assert.equal(y.work_completed_at,null);
});

test('night: ignore returns, require actual third delivery and two distinct zero observations after midnight',async()=>{
  const collect=collector('WAVE1');
  const poll=async(t,s,d)=>collect(t,[[['N'],s,d,0,0,9]]);
  await poll('20:00',10,0);
  await poll('21:00',0,10);
  const first=await poll('21:01',0,10);
  assert.equal(first.rows[0].expected_rounds,3);
  assert.equal(first.rows[0].work_completed_at,null);
  await poll('22:00',15,10);
  await poll('23:00',0,25);
  const second=await poll('23:01',0,25);
  assert.equal(second.rows[0].current_round,2);
  assert.equal(second.patch.completed_worker_count,0);
  assert.equal(second.rows[0].work_completed_at,null);
  const third=await poll('00:12',8,25);
  assert.equal(third.rows[0].round3_scan_started_at,time('00:12',next));
  assert.equal(third.rows[0].round3_delivery_started_at,null);
  assert.equal((await poll('01:01',0,33)).rows[0].work_completed_at,null);
  const done=await poll('01:02',0,33);
  assert.equal(done.rows[0].work_completed_at,time('01:01',next));
  assert.equal(done.patch.completed_worker_count,1);
  assert.equal(done.patch.status,'completion_candidate');
});

test('planned volume, bag, returns and cancellations cannot start a new round',async()=>{
  const poll=collector();
  await poll('09:00',[[['A'],5,0]]);
  await poll('10:00',[[['A'],2,3]]);
  const {rows:[idle]}=await poll('10:31',[[['A'],2,3,20,3,2,1,2]]);
  assert.equal(idle.current_round,1);
  assert.equal(idle.round2_scan_started_at,null);
  const {rows:[resumed]}=await poll('10:32',[[['A'],1,4,20,3,2,1,2]]);
  assert.equal(resumed.round1_completed_at,null);
  assert.equal(resumed.current_round,1);
});

test('a short rescan during uninterrupted delivery stays in the same round',async()=>{
  const poll=collector();
  await poll('09:00',[[['A'],10,0]]);
  await poll('10:00',[[['A'],2,8]]);
  await poll('10:02',[[['A'],4,8]]);
  await poll('10:03',[[['A'],3,9]]);
  const {rows:[r]}=await poll('10:40',[[['A'],3,9]]);
  assert.equal(r.current_round,1);
  assert.equal(r.round2_scan_started_at,null);
});

// Exercise the deployed projection and JSON round trip, including changes
// to assigned (planned) packages before they move to the scanned pool.
for (const resume of ['14:29','14:30','14:31']) {
  test('day: a second load survives a delivery at '+resume,async()=>{
    const run=collector();
    const poll=async(t,s,d,a=0)=>(await run(t,[[['A'],s,d,a,3,1]])).rows[0];
    await poll('09:00',300,0);
    await poll('10:00',299,1);
    await poll('14:00',16,284);
    await poll('14:02',16,284,150);
    await poll('14:10',76,284,90);
    const scanned=await poll('14:21',136,284,30);
    assert.equal(scanned.current_round,2);
    assert.equal(scanned.round2_scan_started_at,time('14:10'));
    assert.equal(scanned.round2_delivery_started_at,null);
    assert.equal(scanned.work_completed_at,null);
    await poll('14:28',166,284);
    const next=await poll(resume,165,285);
    assert.equal(next.round2_scan_started_at,time('14:10'));
    assert.equal(next.round2_delivery_started_at,time(resume));
    assert.equal(next.round1_delivery_started_at,time('10:00'));
    assert(next.round1_completed_at<=next.round2_scan_started_at);
    const event=next.raw_payload.round_tracking.transitions[0];
    assert.equal(event.scan_at,time('14:10'));
    assert.equal(event.qty,120);
    assert.equal(event.samples,2);
    assert.equal(event.reason,'bulk');
  });
}

test('one big observation, then immediate resumption confirms the load, not a planned increase',async()=>{
  const run=collector();
  const poll=async(t,s,d,a=0)=>(await run(t,[[['A'],s,d,a]])).rows[0];
  await poll('09:00',120,0);
  await poll('10:00',10,110,75);
  await poll('10:08',85,110);
  const row=await poll('10:09',84,111);
  assert.equal(row.current_round,2);
  assert.equal(row.round2_scan_started_at,time('10:08'));
  assert.equal(row.round2_delivery_started_at,time('10:09'));
  assert.equal(row.work_completed_at,null);
});

test('night: two short reloads, midnight, no fourth round, no finish before the third delivery',async()=>{
  const run=collector('WAVE1');
  const poll=async(t,s,d,a=0)=>(await run(t,[[['N'],s,d,a,0,5]])).rows[0];
  await poll('20:00',70,0);
  await poll('21:20',4,66,12);
  await poll('21:24',10,66,6);
  await poll('21:27',16,66);
  const second=await poll('21:31',15,67);
  assert.equal(second.current_round,2);
  assert.equal(second.round2_scan_started_at,time('21:24'));
  assert.equal(second.round2_delivery_started_at,time('21:31'));
  assert.equal(second.work_completed_at,null);
  await poll('23:52',2,80,52);
  await poll('23:57',54,80);
  const third=await poll('00:01',54,80);
  assert.equal(third.current_round,3);
  assert.equal(third.round3_scan_started_at,time('23:57'));
  assert.equal(third.round3_delivery_started_at,null);
  assert.equal(third.work_completed_at,null);
  const active=await poll('00:03',53,81);
  assert.equal(active.round3_delivery_started_at,time('00:03',next));
  await poll('01:00',1,133);
  await poll('01:15',41,133);
  await poll('01:17',40,134);
  await poll('02:30',0,174);
  const done=await poll('02:32',0,174);
  assert.equal(done.current_round,3);
  assert.equal(done.round3_delivery_started_at,time('00:03',next));
  assert.equal(done.work_completed_at,time('02:30',next));
  assert.deepEqual(done.raw_payload.round_tracking.transitions.map(x=>x.reason),['series','bulk']);
});

test('one or two extra scans never advance after idle or two clear polls',async()=>{
  for(const wave of ['WAVE1','WAVE2'])for(const extra of [1,2])for(const pending of [0,5]){
    const run=collector(wave);
    const poll=async(t,s,d)=>(await run(t,[[['A'],s,d]])).rows[0];
    await poll('20:10',20+pending,0);
    await poll('21:00',pending,20);
    await poll('21:01',pending,20);
    await poll('21:05',pending+extra,20);
    const paused=await poll('21:30',pending+extra,20);
    assert.equal(paused.current_round,1);
    const resumed=await poll('21:31',pending+extra-1,21);
    assert.equal(resumed.current_round,1);
    assert.equal(resumed.round2_scan_started_at,null);
    assert.equal(resumed.work_completed_at,null);
    assert.equal(resumed.raw_payload.round_tracking.ignored.at(-1).qty,extra);
  }
});

test('withdrawn scans, counter corrections and repeated samples do not create loads',async()=>{
  const run=collector();
  const poll=async(t,s,d,a=0)=>(await run(t,[[['A'],s,d,a]])).rows[0];
  await poll('09:00',50,0);
  await poll('10:00',10,40,35);
  await poll('10:01',45,40);
  await poll('10:02',10,40,35);
  await poll('10:03',21,40,24);
  await poll('10:04',21,40,24);
  await poll('10:05',10,40,35);
  await poll('10:06',10,40,35);
  assert.equal((await poll('10:31',10,40,35)).current_round,1);
  const next=await poll('10:32',9,41,35);
  assert.equal(next.current_round,1);
  assert.equal(next.round2_scan_started_at,null);
});

test('an isolated extra scan cannot backdate a later load and ignored evidence stays bounded',async()=>{
  const run=collector();
  const poll=async(t,s,d)=>(await run(t,[[['A'],s,d]])).rows[0];
  await poll('09:00',10,0);
  await poll('10:00',5,5);
  for(let i=0;i<12;i++){
    await poll('11:'+String(i*2).padStart(2,'0'),6,5+i);
    await poll('11:'+String(i*2+1).padStart(2,'0'),5,6+i);
  }
  await poll('11:24',6,17);
  await poll('11:40',60,17);
  const r=await poll('11:44',59,18);
  assert.equal(r.round2_scan_started_at,time('11:40'));
  assert.equal(r.round2_delivery_started_at,time('11:44'));
  assert(r.raw_payload.round_tracking.ignored.length<=4);
  assert(JSON.stringify(r.raw_payload.round_tracking).length<2048);
});

test('delivery corrections or one repeated sample cannot confirm a second load',()=>{
  const prev={current_round:1,round1_delivery_started_at:time('10:00'),
    last_seen_at:time('11:10'),round_tracking:{round:1,last_delivery_at:time('11:00')},
    delivery_completed:80,delivery_scanned:10,delivery_impossible:30};
  const d={assigned:0,scanned:40,completed:80,impossible:0,pdd:0,total:120};
  const corrected=advanceProgress(prev,d,{pending:0},{pending:0},batch,time('11:31'));
  assert.equal(corrected.currentRound,1);
  assert.equal(corrected.roundTracking.pending,null);
  const prior={...prev,delivery_impossible:0,delivery_assigned:30};
  const first=advanceProgress(prior,d,{pending:0},{pending:0},batch,time('11:11'));
  const replay=advanceProgress({...prior,delivery_scanned:40,delivery_assigned:0,
    last_seen_at:time('11:11'),round_tracking:first.roundTracking},
    d,{pending:0},{pending:0},batch,time('11:11'));
  assert.equal(replay.currentRound,1);
  assert.equal(replay.roundTracking.pending.samples,1);
});

test('an archived partial recovery retains the observed scan, never invents a start or closes',()=>{
  const boundary={round:2,scan_at:time('15:01'),qty:36,samples:2,reason:'recovered_scan'};
  const prev={current_round:2,round1_delivery_started_at:time('10:00'),
    round2_scan_started_at:boundary.scan_at,round2_delivery_started_at:null,
    last_seen_at:time('17:50'),delivery_completed:125,delivery_scanned:3,
    round_tracking:{round:2,last_delivery_at:time('17:48'),transitions:[boundary]}};
  const p=advanceProgress(prev,{assigned:0,scanned:0,completed:128,total:128},
    {pending:0},{pending:0},batch,time('17:52'));
  assert.equal(p.currentRound,2);
  assert.equal(p.rounds[2].scan,boundary.scan_at);
  assert.equal(p.rounds[2].delivery,null);
  assert.equal(p.workCompletedAt,null);
  assert.deepEqual(p.roundTracking.transitions,[boundary]);
});

test('day: 60-minute small tail, new activity reopens it without losing the previous run',async()=>{
  const poll=collector();
  await poll('09:00',[[['A'],10,0]]);
  await poll('10:00',[[['A'],2,8]]);
  await poll('10:31',[[['A'],5,8]]);
  await poll('11:00',[[['A'],2,11]]);
  assert.equal((await poll('11:59',[[['A'],2,11]])).rows[0].work_completed_at,null);
  const {rows:[done],patch}=await poll('12:00',[[['A'],2,11]]);
  assert.equal(done.work_completed_at,time('11:00'));
  assert.equal(patch.completion_method,'stale_tail_60m');
  const {rows:[open]}=await poll('12:01',[[['A'],1,12]]);
  assert.equal(open.work_completed_at,null);
  assert.equal(open.current_round,2);
  assert.equal(open.round1_completed_at,done.round1_completed_at);
  assert.equal(open.round2_completed_at,null);
});

test('a late first sighting does not pretend hundreds of deliveries started at the poll time',async()=>{
  const poll=collector();
  await poll('20:18',[[['A'],58,424]]);
  const {rows:[r]}=await poll('20:20',[[['A'],57,425]]);
  assert.equal(r.round1_scan_started_at,null);
  assert.equal(r.round1_delivery_started_at,null);
  assert.equal(r.scan_started_at,null);
  assert.equal(r.delivery_started_at,null);
});

test('mid-run first observation does not count as a later rescan after idle',async()=>{
  const poll=collector();
  await poll('15:00',[[['A'],58,424]]);
  const {rows:[r]}=await poll('15:32',[[['A'],58,424]]);
  assert.equal(r.current_round,1);
  assert.equal(r.round2_scan_started_at,null);
});

test('night: a new scan after a stop advances once, with delivery recorded on that same poll',async()=>{
  const poll=collector('WAVE1');
  await poll('20:00',[[['N'],10,0]]);
  await poll('21:00',[[['N'],1,9]]);
  await poll('21:31',[[['N'],1,9,40]]);
  const {rows:[second]}=await poll('21:32',[[['N'],40,10]]);
  assert.equal(second.current_round,2);
  assert.equal(second.round2_scan_started_at,time('21:32'));
  assert.equal(second.round2_delivery_started_at,time('21:32'));
  assert.equal(second.round1_delivery_started_at,time('21:00'));
  assert.equal(second.work_completed_at,null);
  await poll('22:40',[[['N'],1,49]]);
  await poll('23:11',[[['N'],15,49]]);
  await poll('00:01',[[['N'],1,63]]);
  const {rows:[third]}=await poll('00:31',[[['N'],1,63]]);
  assert.equal(third.current_round,3);
  assert.equal(third.completion_method,'stale_tail_30m');
  assert.equal(third.work_completed_at,time('00:02',next));
});

test('resolved evidence enables automatic day finalization only after two stable polls and grace',async()=>{
  const control={unresolved:1058};
  const collect=collector('WAVE2',control);
  const poll=(at,s,d)=>collect(at,[[['A'],s,d]]);
  await poll('09:00',5,0);
  await poll('10:00',0,5);
  await poll('10:02',0,5);
  await poll('12:00',8,5);
  await poll('17:00',0,13);
  const blocked=await poll('17:02',0,13);
  assert.equal(blocked.patch.status,'collecting');
  assert.equal(blocked.patch.stable_complete_poll_count,0);
  assert.equal(blocked.patch.work_completed_at,null);
  assert.equal(blocked.rows[0].work_completed_at,time('17:00'));
  control.unresolved=undefined;
  assert.equal((await poll('19:45',0,13)).patch.stable_complete_poll_count,0);
  control.unresolved=0;
  const ready=await poll('20:58',0,13);
  assert.equal(ready.patch.status,'completion_candidate');
  assert.equal(ready.patch.stable_complete_poll_count,1);
  assert.equal((await poll('20:59',0,13)).patch.stable_complete_poll_count,2);
  assert.equal(control.finalized,undefined);
  await poll('21:00',0,13);
  assert.equal(control.finalized,time('21:00'));
});

test('no unresolved rows never substitutes for a missing third round or pending delivery',async()=>{
  const control={unresolved:0};
  const collect=collector('WAVE1',control);
  const poll=(at,s,d)=>collect(at,[[['A'],s,d]]);
  await poll('20:05',5,0);
  await poll('21:01',0,5);
  await poll('21:03',0,5);
  await poll('22:03',9,5);
  await poll('23:41',0,14);
  await poll('23:43',0,14);
  const blocked=await poll('08:00',0,14);
  assert.equal(blocked.patch.stable_complete_poll_count,0);
  assert.equal(blocked.patch.status,'collecting');
  assert.equal(control.finalized,undefined);
  await poll('08:02',5,14);
  await poll('08:03',4,15);
  assert.equal(control.finalized,undefined);
  await poll('08:05',0,19);
  await poll('08:06',0,19);
  assert.equal(control.finalized,undefined);
  await poll('08:07',0,19);
  assert.equal(control.finalized,time('08:07',next));
});
