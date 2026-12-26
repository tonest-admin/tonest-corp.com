import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import scheduleWorker from '../workers/schedule-api/worker.js';
import routeWorker from '../workers/route-info/entry.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const page=fs.readFileSync(path.join(root,'public/tonest_schedule'),'utf8');
const backend=fs.readFileSync(path.join(root,'workers/schedule-api/worker.js'),'utf8');
const parity=JSON.parse(fs.readFileSync(path.join(root,'tests/fixtures/schedule-source-parity.json'),'utf8'));
const origin='https://tonest-corp.com';
const env={SUPABASE_URL:'https://tenant.example',SUPABASE_PUBLISHABLE_KEY:'mock-public',SUPABASE_SERVICE_ROLE:'mock-server',CAMP_DIRECTORY:{async listCamps(camp){return [{camp:camp||'대구3',code:'CL18',mb_camp:'본캠프',updated_at:'2026-11-01'}];}}};
const sourceFunctions=(s,indent)=>{
  s=s.replace(/\r\n?/g,'\n');
 const matches=[...s.matchAll(new RegExp('^'+indent+'(?:async )?function (\\w+)\\(','gm'))];
 return new Map(matches.map((m,i)=>[m[1],s.slice(m.index,matches[i+1]?.index??s.length).trim()]));
};
const sha=x=>createHash('sha256').update(x).digest('hex');
const functions=sourceFunctions(backend,'');
const internal=names=>new Function('clean','httpError',names.map(n=>functions.get(n)).join('\n')+'\nreturn {'+names.join(',')+'};')(v=>String(v??'').trim(),(status,message)=>Object.assign(new Error(message),{status}));
const request=(p,method='GET',body,token='test-token')=>new Request('https://route-info.tonest-admin.workers.dev'+p,{method,headers:{Origin:origin,...(token?{Authorization:'Bearer '+token}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});

async function scenario(fn,options={}){
 const previous=globalThis.fetch;
 const calls=[];
 const rows=options.schedules||[];
 const routes=options.routes||[{id:21,camp:'대구3',route_code:'213A',route_details:[{sub_sub:'01'},{sub_sub:'02'}],is_active:true}];
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(typeof input==='string'?input:input.url),method=init.method||'GET';
  calls.push({url,method,headers:new Headers(init.headers||{}),body:init.body});
  if(url.pathname==='/auth/v1/user')return Response.json({id:'test-user',email:options.email||'test@tenant.test'});
  if(url.pathname==='/rest/v1/profiles')return Response.json([{user_id:'test-user',status:options.status||'active',role:options.role||'admin',display_name:'테스트 관리자'}]);
  if(url.pathname==='/rest/v1/tonest_route_info')return Response.json(routes);
  if(url.pathname==='/rest/v1/tonest_info')return Response.json([{pk_id:1,person_name:'기사테스트',coupang_id:'driver-test',camp_code:'대구3',wave:'야간',position_title:'기사',is_resigned:false}]);
  if(url.pathname==='/rest/v1/tonest_schedule_update_status')return Response.json([]);
  if(url.pathname==='/rest/v1/tonest_schedule_meta_state')return Response.json(options.metaScopes||[]);
  if(url.pathname==='/rest/v1/rpc/tn_mark_schedule_meta_uploaded')return Response.json(true);
  if(url.pathname==='/rest/v1/tonest_schedule'){
   if(method==='GET')return Response.json(rows);
   if(method==='DELETE')return new Response('[]',{headers:{'content-range':'*/1','content-type':'application/json'}});
   return new Response(null,{status:204});
  }
  if(url.pathname==='/rest/v1/meta_backend_state'){
   if(method==='GET')return Response.json([{id:1,cookie_bundle:'WEB-GATEWAY-SESSION=old; bm=before',session_generation:9,status:'active',cookie_jar:[{name:'WEB-GATEWAY-SESSION',value:'old',domain:'fly.coupang.com',path:'/',hostOnly:true,secure:true},{name:'bm',value:'before',domain:'coupang.com',path:'/',hostOnly:false,secure:true},{name:'AUTH_SESSION_ID',value:'keep',domain:'xauth.coupang.com',path:'/auth/realms/trans/',hostOnly:true,secure:true}]}]);
   return new Response(null,{status:204});
  }
  if(url.hostname==='fly.coupang.com'){
   if(options.upstreamFailure)return new Response('{"message":"unavailable"}',{status:503});
   if(url.pathname==='/v2/schedules')return Response.json(options.metaPayload||{data:{scheduleGroups:[]}},{headers:options.rotate?{'set-cookie':'WEB-GATEWAY-SESSION=new; Domain=fly.coupang.com; Path=/; Secure'}:{}});
   if(url.pathname==='/v2/schedules/upload/excel')return Response.json({message:'SUCCESS',data:'workflow-test-id'});
   if(url.pathname==='/v1/schedules/upload-workflow/signal')return Response.json({message:'SUCCESS',data:true});
   if(url.pathname==='/v1/workflows/workflow-test-id/excel-upload-status')return Response.json({message:'SUCCESS',data:{workflowId:'workflow-test-id',status:'SUCCESS',data:{created:2,totalRows:2}}});
  }
  throw new Error('Unexpected mock upstream '+method+' '+url);
 };
 try{return await fn(calls);}finally{globalThis.fetch=previous;}
}

test('source parity: original schedule UI functions preserved after branding',()=>{
 const actual=sourceFunctions(page,'      ');
 assert.equal(parity.source_commit,'5d127cf124f0149113380393c74b1328c0065d29');
 assert(parity.front_functions_same_after_branding>=180);
 // The extractor groups differently indented save helpers into the blank-row predicate hash. The changed save helper is verified independently below.
 // Child consolidation now has a per-date edit guard. Its behavior is exercised in schedule-multi-camp.
 // TO:NEST labels and selectors now use the upload calendar tested below.
 const intentionallyAdapted=new Set(['updateWeekState','fullWeekOptionLabel','renderWeekOptions','copyDay','pasteDay','normalizeUniformChildrenBeforeSave','refreshAutoOff','closeExcelDatePicker','selectedExcelDates','updateExcelDateGenerateButton','weekDatesFromStart','closeMetaUploadDatePicker','updateMetaUploadRunButton','selectedMetaUploadDates','isoWeekInfoFromMondayRef','weekStartFromIsoWeek','parseWeekLabelInput','normalizeDateInput','importWeek','applyInputVisual','copyImage','isBlankScheduleSaveRow','bindCellInputEvents','collectMetaSampleRows','campMatches','onCellInput','showSuggest','renderTable','applyWeekStart','appendInfoRowsToDrivers','loadAll','render','renderHeader','rowForCell','updatePills','saveAll','exportMetaExcel','exportMetaExcelForDates','countMetaRowsForScheduleDate','openExcelDatePicker','openMetaUploadDatePicker','resetFilters','applyAppMetaUploadPreset','bind','boot','syncWaveFromCamp','metaDisplayNamesOnBoard','forceMetaAdminCellTypes','collectMetaRows','openExcelDatePicker','countMetaRowsForScheduleDate','writeMetaExcelFileForDates','exportMetaExcelForDates','metaUploadDateForScheduleDate','buildMetaUploadWorkbook','uploadMetaScheduleForDate','uploadMetaSchedulesForDates','apiFetch','uploadMetaWorkbook','saveMultiCampSchedules','exportMultiCampMetaExcel','uploadMultiCampMeta']);
 for(const [name,hash] of Object.entries(parity.front_unchanged_functions))if(!intentionallyAdapted.has(name))assert.equal(sha(actual.get(name)),hash,name);
});
test('source parity: original save/export/two-phase META workflow retained',()=>{
 assert(parity.worker_functions_same_after_branding>=65);
 const intentionallyAdapted=new Set(['selectSchedules','nativeMetaScheduleRows','json','prepareNativeMetaTransfer','readMetaUploadForm']);
 for(const [name,hash] of Object.entries(parity.worker_unchanged_functions))if(!intentionallyAdapted.has(name))assert.equal(sha(functions.get(name)),hash,name);
 for(const name of ['getMetaCurrentSchedule','uploadMetaScheduleExcel','continueMetaScheduleUpload','getMetaWorkflowStatus','saveScheduleRows','nativeMetaScheduleRows'])assert(functions.has(name),name);
 for(const name of ['uploadMetaScheduleForDate','uploadMetaSchedulesForDates','verifyMetaScheduleState','buildMetaUploadWorkbook','collapseUniformChildSchedulesForDisplay'])assert(parity.front_unchanged_functions[name],name);
});
test('all frontend inline JavaScript parses; no legacy vendor export or endpoint',()=>{
 for(const m of page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi))if(m[1].trim())new vm.Script(m[1]);
 assert(!page.includes('2591501828'));
 assert(!page.includes('https://schedule.maroowell.com'));
 assert(!page.includes('src="/config.js"'));
 assert(page.includes('1658803281'));
 assert(page.includes('id="tnBoardMenuToggle"'));
 assert(page.includes('id="btnMetaUpload"'));
});
test('CORS and route-info prefix dispatch reach the schedule API',async()=>{
 const health=await routeWorker.fetch(request('/schedule-api/health'),env);
 assert.equal(health.status,200);
 assert.equal((await health.json()).service,'tonest-schedule-api');
 const cors=await routeWorker.fetch(request('/schedule-api/schedule/save','OPTIONS'),env);
 assert.equal(cors.status,204);assert.equal(cors.headers.get('Access-Control-Allow-Origin'),origin);
});
test('anonymous, ordinary driver, rejected admin and old email bypass are denied',async()=>{
 const anonymous=await scheduleWorker.fetch(request('/me','GET',undefined,''),env);
 assert.equal(anonymous.status,401);
 for(const opt of [{role:'driver'},{role:'admin',status:'rejected'},{role:'driver',email:'brain@maroowell.com'}])await scenario(async()=>{
  const response=await scheduleWorker.fetch(request('/schedule/save','POST',{rows:[]}),env);
  assert.equal(response.status,403);
 },opt);
});
test('active admin/team leader can load a week and camp-specific route children',async()=>{
 for(const role of ['admin','team_leader','super_admin'])await scenario(async(calls)=>{
  const res=await scheduleWorker.fetch(request('/schedule/week?camp='+encodeURIComponent('대구3')+'&wave=WAVE1&week_start=2026-11-08'),env);
  assert.equal(res.status,200);
  const body=await res.json();assert.deepEqual(body.routes.map(r=>r.route_label),['213A','213A01','213A02']);
  assert.equal(body.drivers[0].coupang_id,'driver-test');
  const people=calls.find(c=>c.url.pathname==='/rest/v1/tonest_info');
  assert(!people.url.searchParams.get('select').includes('resident_registration_number'));
  assert(!calls.some(c=>/user_access|vendor_members|maroowell_/.test(c.url.pathname)));
 },{role});
});
test('config contains TO:NEST business number and dynamically available camps',async()=>scenario(async()=>{
 const r=await scheduleWorker.fetch(request('/config'),env);assert.equal(r.status,200);
 const b=await r.json();assert.equal(b.business_number,'1658803281');assert.equal(b.vendor_name,'주식회사 투네스트');assert.equal(b.camps[0].camp,'대구3');
}));
test('save and clear use the existing schedule key, not realtime mutations',async()=>scenario(async(calls)=>{
 const rows=[{schedule_date:'2026-11-11',camp:'대구3',wave:'WAVE1',route_label:'213A',driver_name:'기사테스트',driver_display_name:'기사테스트',driver_coupang_id:'driver-test'},{schedule_date:'2026-11-11',camp:'대구3',wave:'WAVE1',route_label:'213B',driver_name:'',is_active:false}];
 const r=await scheduleWorker.fetch(request('/schedule/save','POST',{rows}),env);assert.equal(r.status,200);
 assert(calls.some(c=>c.method==='DELETE'&&c.url.pathname.endsWith('/tonest_schedule')));
 const write=calls.find(c=>c.method==='POST'&&c.url.pathname.endsWith('/tonest_schedule'));
 assert.equal(write.url.searchParams.get('on_conflict'),'schedule_date,camp,wave,route_label');
 assert.equal(JSON.parse(write.body)[0].driver_coupang_id,'driver-test');
 assert(!calls.some(c=>/meta_realtime|meta_backend_state/.test(c.url.pathname)));
}));
test('META schedule query keeps Sunday-Saturday range and wave/camp scoping',async()=>scenario(async(calls)=>{
 const r=await scheduleWorker.fetch(request('/schedule/meta/current?camp='+encodeURIComponent('대구3')+'&wave=WAVE1&date=2026-11-12'),env);
 assert.equal(r.status,200);
 const meta=calls.find(c=>c.url.hostname==='fly.coupang.com');
 assert.equal(meta.url.pathname,'/v2/schedules');assert.equal(meta.url.searchParams.get('waveCode'),'WAVE1');
 assert.equal(meta.url.searchParams.get('dateFrom'),'2026-11-08');assert.equal(meta.url.searchParams.get('dateTo'),'2026-11-14');assert.equal(meta.url.searchParams.get('campCodes'),'CL18');
}));
test('cookie rotation is guarded and does not reset collector status or pause state',async()=>scenario(async(calls)=>{
 await scheduleWorker.fetch(request('/schedule/meta/current?camp='+encodeURIComponent('대구3')+'&wave=WAVE2&date=2026-11-11'),env);
 const patch=calls.find(c=>c.method==='PATCH'&&c.url.pathname.endsWith('/meta_backend_state'));
 assert(patch);assert.equal(patch.url.searchParams.get('session_generation'),'eq.9');assert(patch.url.searchParams.has('cookie_bundle'));
 const b=JSON.parse(patch.body);assert(!Object.hasOwn(b,'collector_paused'));assert(!Object.hasOwn(b,'status'));assert.equal(b.cookie_jar.find(c=>c.name==='AUTH_SESSION_ID').value,'keep');assert.equal(b.cookie_jar.find(c=>c.name==='WEB-GATEWAY-SESSION').value,'new');
},{rotate:true}));
test('cookie scopes and logout expiry are respected while preserving OAuth cookies',()=>{
 const {rotateTenantCookieJar}=internal(['splitSetCookieHeader','rotateTenantCookieJar']);
 const jar=[{name:'AUTH',value:'oauth',domain:'xauth.coupang.com',path:'/auth/'},{name:'bm',value:'old',domain:'coupang.com',path:'/'}];
 const resp=new Response('',{headers:{'set-cookie':'bm=gone; Domain=.coupang.com; Path=/; Max-Age=0'}});
 const out=rotateTenantCookieJar(jar,resp);assert.equal(out.length,1);assert.equal(out[0].name,'AUTH');
});
test('multipart upload and workflow continuation use the original endpoints (mock only)',async()=>scenario(async(calls)=>{
 const form=new FormData();form.append('camp','대구3');form.append('wave','WAVE1');form.append('schedule_date','2026-11-11');form.append('meta_date','2026-11-12');form.append('phase','apply');form.append('file',new File([new Uint8Array([80,75,3,4])],'test.xlsx'));
 const upload=new Request('https://test/schedule/meta/upload-excel',{method:'POST',headers:{Origin:origin,Authorization:'Bearer test-token'},body:form});
 const res=await scheduleWorker.fetch(upload,env);assert.equal(res.status,200);assert.equal((await res.json()).workflow_id,'workflow-test-id');
 const sent=calls.find(c=>c.url.pathname==='/v2/schedules/upload/excel');assert(sent);assert(sent.body instanceof FormData);
 const next=await scheduleWorker.fetch(request('/schedule/meta/continue','POST',{workflow_id:'workflow-test-id'}),env);assert.equal(next.status,200);
 const cont=calls.find(c=>c.url.pathname==='/v1/schedules/upload-workflow/signal');assert.deepEqual(JSON.parse(cont.body),{workflowId:'workflow-test-id',status:'CONTINUE'});
 const status=await scheduleWorker.fetch(request('/schedule/meta/workflow?workflow_id=workflow-test-id'),env);const b=await status.json();assert.equal(b.status,'SUCCESS');assert.equal(b.data.created,2);
}));
test('native submission requires a fresh fingerprint and fails before writing META',async()=>scenario(async(calls)=>{
 const body={camp:'대구3',wave:'WAVE1',date:'2026-11-11',phase:'apply',fingerprint:'old'};
 const r=await scheduleWorker.fetch(request('/schedule/meta/native/submit','POST',body),env);
 assert.equal(r.status,409);
 assert(!calls.some(c=>c.url.hostname==='fly.coupang.com'&&c.method==='POST'));
}));
test('upstream failure returns JSON+CORS rather than unhandled exception',async()=>scenario(async()=>{
 const r=await scheduleWorker.fetch(request('/schedule/meta/current?camp='+encodeURIComponent('대구3')+'&wave=WAVE2&date=2026-11-11'),env);
 assert.equal(r.status,503);assert.equal(r.headers.get('Access-Control-Allow-Origin'),origin);assert.equal((await r.json()).error,'meta_request_failed');
},{upstreamFailure:true}));

test('camp options come exclusively from active route information, not driver info',async()=>scenario(async(calls)=>{
 const response=await scheduleWorker.fetch(request('/config'),env);
 assert.equal(response.status,200);
 const data=await response.json();
 assert.deepEqual(data.camps.map(x=>x.camp),['광주','군포1','대구3']);
 assert.deepEqual(data.camps.find(x=>x.camp==='대구3').waves,['WAVE2','WAVE1']);
 assert(!data.camps.some(x=>x.camp==='인천9'));
 assert(!calls.some(x=>x.url.pathname==='/rest/v1/tonest_info'),
   '/config must not query driver information');
 assert(calls.some(x=>x.url.pathname==='/rest/v1/tonest_route_info'),
   '/config must read the route information table');
}, {routes:[
 {id:1,camp:'대구3',route_code:'213A',is_active:true},
 {id:2,camp:'군포1',route_code:'503C',is_active:true},
 {id:3,camp:'대구3',route_code:'213B',is_active:true},
 {id:4,camp:'인천9',route_code:'908A',is_active:false},
 {id:5,camp:'광주',route_code:'111A',is_active:true}
]}));

test('empty route information yields an empty camp list without driver fallback',async()=>scenario(async(calls)=>{
 const response=await scheduleWorker.fetch(request('/config'),env);
 assert.equal(response.status,200);
 const data=await response.json();
 assert.deepEqual(data.camps,[]);
 assert(!calls.some(x=>x.url.pathname==='/rest/v1/tonest_info'));
},{routes:[]}));

test('schedule selects only requested shift plus legacy unassigned routes',async()=>scenario(async()=>{
 const night=await scheduleWorker.fetch(request('/schedule/week?camp='+encodeURIComponent('대구3')+'&wave=WAVE1&week_start=2026-11-08'),env);
 assert.equal(night.status,200);assert.deepEqual((await night.json()).routes.map(x=>x.route_label),['213A','213C']);
 const day=await scheduleWorker.fetch(request('/schedule/week?camp='+encodeURIComponent('대구3')+'&wave=WAVE2&week_start=2026-11-08'),env);
 assert.equal(day.status,200);assert.deepEqual((await day.json()).routes.map(x=>x.route_label),['213B','213C']);
 const config=await scheduleWorker.fetch(request('/config'),env);
 assert.deepEqual((await config.json()).camps,[{camp:'대구3',waves:['WAVE2','WAVE1']}]);
},{routes:[
 {id:21,camp:'대구3',route_code:'213A',wave:'WAVE1',is_active:true},
 {id:22,camp:'대구3',route_code:'213B',wave:'WAVE2',is_active:true},
 {id:23,camp:'대구3',route_code:'213C',wave:null,is_active:true}
]}));
test('route information UI includes wave dropdown and keeps wave-only PATCH',()=>{
 const front=fs.readFileSync(path.join(root,'public/route_info'),'utf8');
 assert(front.includes('editable(row,"wave","wave")'));
 assert(front.includes('미지정'));
 assert(front.includes('WAVE1'));
 assert(front.includes('WAVE2'));
 assert(front.includes('const patch=localOnly?{wave:body.wave,tonest_memo:body.tonest_memo}:body'));
 for(const match of front.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)){
  if(match[1].trim())new vm.Script(match[1]);
 }
});

test('attendance route is dispatched through route-info prefix, including cross-camp rows',async()=>scenario(async(calls)=>{
 const result=await routeWorker.fetch(request('/schedule-api/schedule/attendance?week_start=2026-11-29'),env);
 assert.equal(result.status,200);
 const body=await result.json();
 assert.equal(body.rows.length,2);
 assert.deepEqual(body.rows.map(r=>r.camp),['광주1','광주2']);
 const read=calls.find(c=>c.url.pathname==='/rest/v1/tonest_schedule');
 assert.equal(read.url.searchParams.get('and'),'(schedule_date.gte.2026-11-29,schedule_date.lte.2026-12-05)');
 assert.equal(read.url.searchParams.get('camp'),null);
 assert.equal(read.method,'GET');
},{schedules:[{schedule_date:'2026-11-29',camp:'광주1',wave:'WAVE1'},{schedule_date:'2026-11-29',camp:'광주2',wave:'WAVE1'}]}));
test('blank row predicate unchanged and save request includes auto-off scope',()=>{
 const actual=sourceFunctions(page,'      ');
 assert.match(actual.get('isBlankScheduleSaveRow'),/return row\?\.is_active===false && !clean\(row\?\.driver_name\) && !clean\(row\?\.driver_display_name\);/);
 assert.match(actual.get('isBlankScheduleSaveRow'),/body:JSON\.stringify\(\{rows:payload,auto_off:autoOffSaveScope\(\)\}\)/);
});

test('off-duty color change preserves pale red on board and image',()=>{const f=sourceFunctions(page,'      ');assert.match(f.get('applyInputVisual'),/isOff\?"#fee2e2"/);assert.match(f.get('copyImage'),/off\?"#fee2e2"/);});

test('META Sunday-based weeks roll over at the week containing January 1',()=>{
 const f=sourceFunctions(page,'      ');
 const names=['toIso','parseIso','sundayOf','isoWeekInfoFromMondayRef','weekStartFromIsoWeek','parseWeekLabelInput','normalizeDateInput'];
 const state={isoYear:2027,weekDates:['2026-12-27','2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02']};
 const fn=new Function('clean','state',names.map(n=>f.get(n)).join('\n')+'\nreturn {'+names.join(',')+'};')(v=>String(v??'').trim(),state);
 for(const [date,year,week] of [['2026-11-29',2026,49],['2026-12-13',2026,51],['2026-12-20',2026,52],['2026-12-27',2027,1],['2027-01-02',2027,1],['2027-01-03',2027,2],['2025-12-28',2026,1],['2024-12-29',2025,1],['2022-12-25',2022,53]]){
  const result=fn.isoWeekInfoFromMondayRef(date);
  assert.equal(result.isoYear,year,date);
  assert.equal(result.isoWeek,week,date);
  assert.equal(fn.weekStartFromIsoWeek(year,week),fn.sundayOf(date),date);
 }
 assert.equal(fn.parseWeekLabelInput('2026 - 53W'),'');
 assert.equal(fn.parseWeekLabelInput('2027 - 1W'),'2026-12-27');
 assert.equal(fn.parseWeekLabelInput('2027-W01'),'2026-12-27');
 assert.equal(fn.parseWeekLabelInput('2027 - 2W'),'2027-01-03');
 assert.equal(fn.normalizeDateInput('12/27'),'2026-12-27');
 assert.equal(fn.normalizeDateInput('1/2'),'2027-01-02');
 assert.match(f.get('importWeek'),/scheduleWeekForDate\(sourceAnchor\)\.start/);
});

// The API reads state before and after schedule rows, and refuses stale confirmation.
test('META week exposes persisted flags and per-date revision',async()=>scenario(async()=>{
 const date='2026-11-08',revision='11111111-1111-4111-8111-111111111111';
 const response=await scheduleWorker.fetch(request('/schedule/week?camp='+encodeURIComponent('대구3')+'&wave=WAVE1&week_start='+date),env);
 assert.equal(response.status,200);const data=await response.json();
 assert.equal(data.schedules[0].meta_uploaded,false);assert.equal(data.meta_sync[0].revision,revision);
},{schedules:[{schedule_date:'2026-11-08',camp:'대구3',wave:'WAVE1',route_label:'213A',meta_uploaded:false}],metaScopes:[{schedule_date:'2026-11-08',revision:'11111111-1111-4111-8111-111111111111',removed_routes:[]}]}));
test('META confirmation rejects stale revision without touching live registrations or marking DB',async()=>scenario(async(calls)=>{
 const response=await scheduleWorker.fetch(request('/schedule/meta/sync-confirm','POST',{camp:'대구3',wave:'WAVE1',date:'2026-11-08',revision:'stale',workflow_id:'workflow-test-id'}),env);
 assert.equal(response.status,200);assert.equal((await response.json()).marked,false);
 assert(!calls.some(c=>c.url.hostname==='fly.coupang.com'||c.url.pathname.includes('/rpc/')));
},{metaScopes:[{schedule_date:'2026-11-08',revision:'current'}]}));

test('night web upload rejects old same-day or missing schedule date before upstream mutation',async()=>scenario(async(calls)=>{
 for(const scheduleDate of ['', '2026-11-12']){
  const form=new FormData();form.append('camp','대구3');form.append('wave','WAVE1');form.append('meta_date','2026-11-12');
  if(scheduleDate)form.append('schedule_date',scheduleDate);
  form.append('phase','apply');form.append('file',new File([new Uint8Array([80,75,3,4])],'test.xlsx'));
  const req=new Request('https://test/schedule/meta/upload-excel',{method:'POST',headers:{Origin:origin,Authorization:'Bearer test-token'},body:form});
  const response=await scheduleWorker.fetch(req,env);assert.equal(response.status,409);
 }
 assert(!calls.some(c=>c.url.hostname==='fly.coupang.com'&&c.method==='POST'));
}));
test('night workflow tracking keeps original schedule date when META work date rolls into next year',async()=>scenario(async(calls)=>{
 const revision='11111111-1111-4111-8111-111111111111';
 const form=new FormData();for(const [k,v] of Object.entries({camp:'대구3',wave:'WAVE1',schedule_date:'2026-12-31',meta_date:'2027-01-01',phase:'apply',meta_revision:revision}))form.append(k,v);
 form.append('file',new File([new Uint8Array([80,75,3,4])],'test.xlsx'));
 const res=await scheduleWorker.fetch(new Request('https://test/schedule/meta/upload-excel',{method:'POST',headers:{Origin:origin,Authorization:'Bearer test-token'},body:form}),env);
 assert.equal(res.status,200);
 const tracking=calls.filter(c=>c.url.pathname==='/rest/v1/tonest_schedule_meta_state');
 assert(tracking.some(c=>c.method==='GET'&&c.url.searchParams.get('and').includes('2026-12-31')));
 assert(tracking.some(c=>c.method==='PATCH'&&c.url.searchParams.get('schedule_date')==='eq.2026-12-31'));
},{metaScopes:[{schedule_date:'2026-12-31',revision:'11111111-1111-4111-8111-111111111111'}]}));
test('native Saturday night uses the next META Sunday and the Saturday to Friday roster',async()=>scenario(async(calls)=>{
 const res=await scheduleWorker.fetch(request('/schedule/meta/native/preview?camp='+encodeURIComponent('대구3')+'&wave=WAVE1&date=2026-11-14'),env);
 assert.equal(res.status,200);const p=await res.json();assert.equal(p.schedule_date,'2026-11-14');assert.equal(p.meta_date,'2026-11-15');
 assert(p.actual_rows.every(r=>r.date==='2026-11-15'));assert.equal(p.actual_rows.length,1);
 const upstream=calls.find(c=>c.url.pathname==='/v2/schedules');assert.equal(upstream.url.searchParams.get('dateFrom'),'2026-11-15');
 const schedule=calls.find(c=>c.url.pathname==='/rest/v1/tonest_schedule'&&c.url.searchParams.get('camp')==='eq.대구3');
 assert.deepEqual(schedule.url.searchParams.getAll('schedule_date'),['gte.2026-11-14','lte.2026-11-20']);
 const attendance=calls.find(c=>c.url.pathname==='/rest/v1/tonest_schedule'&&c.url.searchParams.has('and'));
 assert.equal(attendance.url.searchParams.get('and'),'(schedule_date.gte.2026-11-14,schedule_date.lte.2026-11-20)');
},{schedules:[{schedule_date:'2026-11-14',camp:'대구3',wave:'WAVE1',route_label:'213A',driver_display_name:'기사테스트',driver_coupang_id:'driver-test',is_active:true}]}));

test('schedule/save ignores stale weekly off rows from old clients and persists only actual assignments',async()=>{
 const camp='대구3',wave='WAVE1',sun='2099-01-04',fri='2099-01-09';
 const work=(schedule_date,route_label,driver_name='Other')=>({camp,wave,schedule_date,route_label,driver_name,is_active:true});
 const schedules=[work(sun,'213A'),work(fri,'213A'),work(fri,'213B')];
 const auto_off={camps:[camp],wave,week_start:sun};
 const off=work(sun,'휴무자','Wrong');
 await scenario(async calls=>{
   const send=async rows=>{
     const r=await routeWorker.fetch(request('/schedule-api/schedule/save','POST',{rows,auto_off}),env);
     const result=await r.json();
     assert.equal(r.status,200,JSON.stringify(result));
     return result;
   };
   const writeCalls=()=>calls.filter(c=>c.url.pathname.endsWith('/tonest_schedule')&&c.method!=='GET');
   const apply=await send([work(fri,'213A','Guest'),work(fri,'213B','Guest'),off,work(fri,'휴무자','Wrong')]);
   assert.equal(apply.saved,2);
   assert.deepEqual(apply.committed_rows.map(r=>r.schedule_date),[fri,fri]);
   assert(!apply.committed_rows.some(r=>r.route_label==='휴무자'));
   assert.deepEqual(JSON.parse(writeCalls()[0].body).map(r=>r.schedule_date),[fri,fri]);
   assert.equal((await send([off])).saved,0);
   assert.equal((await send([])).saved,0);
   assert.equal(writeCalls().length,1);
   const deleted=await send([{...work(fri,'213A',null),is_active:false}]);
   assert.equal(deleted.saved,1);
   assert.ok(deleted.committed_rows.every(r=>r.schedule_date===fri));
   const invalid=await routeWorker.fetch(request('/schedule-api/schedule/save','POST',{rows:[work('2099-01-12','213A')],auto_off}),env);
   assert.equal(invalid.status,400);
 },{schedules});
});

test('legacy save without scope and past rows cannot add, overwrite or delete off-duty cells',async()=>scenario(async calls=>{
 const off={camp:'대구3',wave:'WAVE1',schedule_date:'2026-11-08',route_label:'휴무자',driver_name:'Other'};
 const r=await routeWorker.fetch(request('/schedule-api/schedule/save','POST',{rows:[off,{...off,is_active:false},{...off,route_label:'휴 무 자'}]}),env);
 assert.equal(r.status,200);
 assert.equal((await r.json()).saved,0);
 assert(!calls.some(c=>c.url.pathname.endsWith('/tonest_schedule')&&c.method!=='GET'));
}));

test('week and attendance ignore legacy automatic rest records while preserving real removals and revision',async()=>scenario(async()=>{
 const date='2026-11-08',query='?camp=대구3&wave=WAVE1&week_start='+date;
 const get=async path=>(await routeWorker.fetch(request('/schedule-api/schedule/'+path+query),env)).json();
 const week=await get('week');
 assert.deepEqual(week.schedules.map(r=>r.route_label),['213A']);
 assert.deepEqual(week.meta_sync[0].removed_routes,['213B']);
 assert.equal(week.meta_sync[0].revision,'r1');
 assert.deepEqual((await get('attendance')).rows.map(r=>r.route_label),['213A']);
},{schedules:['213A','휴무자'].map(route_label=>({route_label,camp:'대구3',wave:'WAVE1',schedule_date:'2026-11-08',driver_display_name:'Alice'})),
 metaScopes:[{schedule_date:'2026-11-08',revision:'r1',removed_routes:['213B','휴무자']}]}));

test('TO:NEST upload week uses actual entry dates and keeps the same META week when switching shifts',()=>{
 const f=sourceFunctions(page,'      ');
 const names=['toIso','parseIso','addDays','sundayOf','weekDatesFromStart','isoWeekInfoFromMondayRef',
  'weekStartFromIsoWeek','parseWeekLabelInput','scheduleWeekForDate','mdLabel','weekRangeLabel','fullWeekOptionLabel',
  'updateWeekState','applyWeekStart','normalizeDateInput','metaUploadDateForScheduleDate','autoOffSaveScope'];
 const els={weekButtonText:{},weekPill:{}};
 const state={baseDate:'2026-12-27',wave:'WAVE1',dirty:new Map(),camps:[],attendanceRows:[]};
 const notExpected=()=>{throw Error('unexpected prompt or API call')},noop=()=>{};
 const globals={state,els,clean:s=>String(s).trim(),normalizeWave:v=>v,closeWeekPicker:noop,hideSuggest:noop,renderHeader:noop,
  renderWeekOptions:noop,updatePills:noop,confirm:notExpected,loadAll:notExpected};
 const api=new Function(...Object.keys(globals),names.map(n=>f.get(n)).join('\n')+'\nreturn {'+names.join(',')+'};')(...Object.values(globals));
 api.updateWeekState();
 assert.equal(els.weekButtonText.textContent,'2027 - 1W (12/26 ~ 1/1)');
 assert.equal(state.weekStart,'2026-12-26');assert.equal(state.weekEnd,'2027-01-01');
 assert.equal(api.normalizeDateInput('12/26'),'2026-12-26');
 api.applyWeekStart(api.parseWeekLabelInput('2027 - 2W'),false);
 assert.equal(els.weekButtonText.textContent,'2027 - 2W (1/2 ~ 1/8)');
 assert.equal(api.autoOffSaveScope().week_start,'2027-01-02');
 const night=[...state.weekDates];
 assert.deepEqual(night,['2027-01-02','2027-01-03','2027-01-04','2027-01-05','2027-01-06','2027-01-07','2027-01-08']);
 const business=night.map(date=>api.metaUploadDateForScheduleDate(date));
 for(const date of night)assert.equal(api.scheduleWeekForDate(date).start,night[0]);
 assert.equal(api.scheduleWeekForDate('2027-01-09').weekLabel,'2027 - 3W');
 state.wave='WAVE2';api.updateWeekState();
 assert.deepEqual(state.weekDates,business);
 assert.equal(els.weekButtonText.textContent,'2027 - 2W (1/3 ~ 1/9)');
 assert.deepEqual(state.weekDates.map(date=>api.metaUploadDateForScheduleDate(date)),business);
 state.wave='WAVE1';api.updateWeekState();assert.deepEqual(state.weekDates,night);
 api.applyWeekStart(api.addDays(state.weekStart,7),false);
 assert.equal(els.weekButtonText.textContent,'2027 - 3W (1/9 ~ 1/15)');
 api.applyWeekStart(api.addDays(state.weekStart,-7),false);assert.deepEqual(state.weekDates,night);
 for(const year of [2024,2025,2026,2027,2028,2029,2030,2031,2032]){
  for(let i=-10;i<=10;i++){
   const date=api.addDays(year+'-01-01',i),w=api.scheduleWeekForDate(date);
   assert.equal(api.parseIso(w.start).getDay(),6);
   assert.equal(api.parseIso(w.metaStart).getDay(),0);
   assert.equal(api.addDays(w.start,1),w.metaStart);
   assert.equal(api.parseWeekLabelInput(w.weekLabel),w.metaStart);
   assert.equal(api.scheduleWeekForDate(w.metaStart,'WAVE2').weekLabel,w.weekLabel);
  }
 }
});

test('night Friday ends the upload week, day Saturday stays in the prior Sunday week, driver reads honor explicit Sunday',async()=>scenario(async calls=>{
 for(const [wave,date,start,end,business] of [
  ['WAVE1','2027-01-01','2026-12-26','2027-01-01','2027-01-02'],
  ['WAVE1','2027-01-02','2027-01-02','2027-01-08','2027-01-03'],
  ['WAVE1','2027-01-08','2027-01-02','2027-01-08','2027-01-09'],
  ['WAVE2','2027-01-09','2027-01-03','2027-01-09','2027-01-09']
 ]){
  const offset=calls.length;
  const r=await scheduleWorker.fetch(request('/schedule/meta/native/preview?camp=대구3&wave='+wave+'&date='+date),env);
  assert.equal(r.status,200);
  const body=await r.json();
  assert.equal(body.schedule_date,date);assert.equal(body.meta_date,business);
  const reads=calls.slice(offset).filter(c=>c.url.pathname==='/rest/v1/tonest_schedule');
  assert.deepEqual(reads.find(c=>c.url.searchParams.has('camp')).url.searchParams.getAll('schedule_date'),['gte.'+start,'lte.'+end]);
  assert.equal(reads.find(c=>c.url.searchParams.has('and')).url.searchParams.get('and'),'(schedule_date.gte.'+start+',schedule_date.lte.'+end+')');
  const meta=calls.slice(offset).find(c=>c.url.pathname==='/v2/schedules').url.searchParams;
  assert.equal(meta.get('dateFrom'),date==='2027-01-01'?'2026-12-27':'2027-01-03');
  assert.equal(meta.get('dateTo'),date==='2027-01-01'?'2027-01-02':'2027-01-09');
 }
 for(const [start,end] of [['2027-01-02','2027-01-08'],['2027-01-03','2027-01-09']]){
  const offset=calls.length;
  const r=await scheduleWorker.fetch(request('/schedule/week?camp=대구3&wave=WAVE1&week_start='+start),env);
  assert.equal(r.status,200);
  const query=calls.slice(offset).find(c=>c.url.pathname==='/rest/v1/tonest_schedule').url.searchParams;
  assert.deepEqual(query.getAll('schedule_date'),['gte.'+start,'lte.'+end]);
 }
 assert(!calls.some(c=>c.method!=='GET'));
}));

test('Saturday night save accepts entry dates through Friday and rejects the next Saturday',async()=>scenario(async calls=>{
 const camp='대구3',wave='WAVE1',auto_off={camps:[camp],wave,week_start:'2027-01-02'};
 const send=dates=>scheduleWorker.fetch(request('/schedule/save','POST',{auto_off,rows:dates.map(schedule_date=>({
  camp,wave,schedule_date,route_label:'213A',driver_name:'Driver',is_active:true
 }))}),env);
 assert.equal((await send(['2027-01-02','2027-01-08'])).status,200);
 for(const date of ['2027-01-01','2027-01-09'])assert.equal((await send([date])).status,400);
 const writes=calls.filter(c=>c.method==='POST'&&c.url.pathname==='/rest/v1/tonest_schedule');
 assert.equal(writes.length,1);
 assert.deepEqual(JSON.parse(writes[0].body).map(r=>r.schedule_date),['2027-01-02','2027-01-08']);
}));

test('mixed upload validates both calendar windows before writing day and night together',async()=>scenario(async calls=>{
 const camp='대구3',night={camps:[camp],wave:'WAVE1',week_start:'2026-12-26'},day={camps:[camp],wave:'WAVE2',week_start:'2026-12-27'};
 const item=(wave,schedule_date)=>({camp,wave,schedule_date,route_label:'213A',driver_name:'Driver',driver_coupang_id:'test-id',is_active:true});
 const both=[item('WAVE2','2026-12-27'),item('WAVE1','2026-12-26'),item('WAVE1','2026-12-27'),item('WAVE2','2027-01-02')];
 const writeCalls=()=>calls.filter(c=>c.method!=='GET'&&c.url.pathname==='/rest/v1/tonest_schedule');
 const send=(rows,auto_off=[day,night])=>scheduleWorker.fetch(request('/schedule/save','POST',{auto_off,rows}),env);
 for(const [rows,scope] of [
  [[...both,item('WAVE2','2026-12-26')]],[[...both,item('WAVE1','2027-01-02')]],
  [[...both,{...both[0],camp:'Other'}]],[[...both,{...both[1],wave:'BAD'}]],
  [both,[day,day]],[both,[day,{...night,week_start:'2026-12-27'}]],
  [both,[{...day,week_start:'2027-01-03'},night]]
 ])assert.equal((await send(rows,scope)).status,400);
 assert.equal(writeCalls().length,0);
 const res=await send([...both,{...both[0],route_label:'휴무자'}]);
 const data=await res.json();
 assert.equal(res.status,200,JSON.stringify(data));
 assert.equal(data.saved,4);
 assert.equal(writeCalls().length,1);
 const keys=rows=>rows.map(r=>[r.wave,r.schedule_date,r.route_label].join('/')).sort();
 assert.deepEqual(keys(JSON.parse(writeCalls()[0].body)),keys(both));
 assert.deepEqual(keys(data.committed_rows),keys(both));
}));
