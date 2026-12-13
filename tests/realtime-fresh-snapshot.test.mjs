import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../workers/meta-collector/entry.js',import.meta.url),'utf8');
const start=source.indexOf('function alignFreshSnapshot('),end=source.indexOf('// Match anonymous records only',start);
assert(start>=0&&end>start);
const align=new Function('text','uniq','normRoute',source.slice(start,end)+'\nreturn alignFreshSnapshot;')(
 v=>String(v??'').trim(),xs=>[...new Set(xs.filter(Boolean))],v=>String(v??'').trim().toUpperCase().replace(/[^0-9A-Z가-힣]/g,''));
const scope={batch_id:'batch',schedule_date:'2026-12-13',meta_work_date:'2026-12-13',wave:'WAVE2',camp_code:'CL12',last_seen_at:'2026-12-13T19:32:55.373',driver_pk:null,coupang_id:null,driver_name:null};
const main=(id,rs,over={})=>({...scope,meta_worker_key:'camp:CL12|anon:'+id,actual_routes:rs,...over});
const fresh=(id,rs,total=10,over={})=>({...scope,meta_worker_key:'camp:CL12|fallback:'+id,raw_payload:{workerInfo:{workSubRoutes:rs}},delivery_total:total,...over});
test('exact and strict-subset anonymous routes link in same snapshot, counts unchanged',()=>{
 const rows=[main('a',['501C00','501C01','501C02','501C04','501D03']),main('b',['411C06','411D01','411D02'])];
 const fs=[fresh('c',['501C01','501C02','501C04','501D03'],14),fresh('d',['411C06','411D01','411D02'],13)];
 const result=align(rows,fs);
 assert.deepEqual(result.map(r=>r.meta_worker_key),rows.map(r=>r.meta_worker_key));
 assert.equal(result.reduce((n,r)=>n+r.delivery_total,0),27);
 assert.equal(fs[0].meta_worker_key,'camp:CL12|fallback:c');
 assert.equal(result[0].driver_pk,null);
});
test('one fresh row cannot be attached to two overlapping main workers',()=>{
 const f=fresh('f',['501C01']);assert.deepEqual(align([main('a',['501C01']),main('b',['501C01','501C02'])],[f]),[f]);
});
test('two fresh rows cannot be assigned to the same main track',()=>{
 const fs=[fresh('a',['501C01']),fresh('b',['501C02'])];assert.deepEqual(align([main('a',['501C01','501C02'])],fs),fs);
});
test('scope, capture time, exact route and anonymous restrictions are mandatory',()=>{
 const f=fresh('f',['501C01']);
 for(const row of [main('a',['501C01'],{camp_code:'CL25'}),main('a',['501C01'],{batch_id:'old'}),main('a',['501C01'],{schedule_date:'2026-12-12'}),main('a',['501C01'],{meta_work_date:'2026-12-12'}),main('a',['501C01'],{wave:'WAVE1'}),main('a',['501C01'],{last_seen_at:'2026-12-13T19:31:57'}),main('a',['501C02']),main('a',['501C01'],{driver_pk:123}),main('a',['501C01'],{driver_name:'known'}),main('a',['501C01'],{coupang_id:'known'})])assert.deepEqual(align([row],[f]),[f]);
 assert.deepEqual(align([main('a',['501C01'])],[f],new Set([f.meta_worker_key])),[f]);
 const none=fresh('none',[]);assert.deepEqual(align([main('a',['501C01'])],[none]),[none]);
});
test('stable exact key is not overwritten by an anonymous fallback',()=>{
 const row=main('a',['501C01'],{driver_pk:5,meta_worker_key:'camp:CL12|pk:5'});
 const same=fresh('x',['501C01'],10,{driver_pk:5,meta_worker_key:row.meta_worker_key});
 const other=fresh('y',['501C01']);assert.deepEqual(align([row],[same,other]),[same,other]);
});
test('aligned keys feed the current metrics and atomic fresh snapshot before finalization',()=>{
 const a=source.indexOf('const freshRows=alignFreshSnapshot('),b=source.indexOf('const freshMap=new Map(freshRows.map',a),c=source.indexOf("rpc/tn_commit_realtime_snapshot",b);
 assert(a>=0&&a<b&&b<c);
 assert(source.slice(b,c).includes('fr=freshMap.get(r.meta_worker_key)'));
 assert(source.slice(c,c+350).includes("p_fresh:batch.wave==='WAVE2'?freshRows:null"));
});
