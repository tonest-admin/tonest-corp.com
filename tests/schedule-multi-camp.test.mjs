import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const page=fs.readFileSync(path.join(root,'public','tonest_schedule'),'utf8');
function functions(s){
  const m=[...s.replace(/\r\n?/g,'\n').matchAll(/^      (?:async )?function (\w+)\(/gm)];
  const normalized=s.replace(/\r\n?/g,'\n');
  return new Map(m.map((v,i)=>[v[1],normalized.slice(v.index,m[i+1]?.index??normalized.length)]));
}
const src=functions(page);
function build(names,globals={}){
  const ctx=vm.createContext({console,Date,Set,Map,URLSearchParams,window:{},...globals});
  vm.runInContext(names.map(name=>{
    assert(src.has(name),'function not found: '+name);
    return src.get(name);
  }).join('\n')+'\nthis.fns={'+names.join(',')+'};',ctx);
  return ctx.fns;
}
const clean=v=>String(v??'').trim();
const normalizeRouteLabel=v=>clean(v).replace(/[^a-zA-Z0-9가-힣]/g,'').toUpperCase();
const sortText=(a,b)=>String(a).localeCompare(String(b));
const dates=['2026-11-08','2026-11-09'];
const groups=[
 {camp:'대구1',routes:[{route_label:'804C',parent_route_label:'804C',is_active:true}],
  schedules:[{schedule_date:dates[0],route_label:'804C',driver_display_name:'Alice',driver_coupang_id:'alice',is_active:true}]},
 {camp:'대구2',routes:[{route_label:'804C',parent_route_label:'804C',is_active:true}],
  schedules:[{schedule_date:dates[0],route_label:'804C',driver_display_name:'Bob',driver_coupang_id:'bob',is_active:true},
   {schedule_date:dates[1],route_label:'휴무자',driver_display_name:'Bob',driver_coupang_id:'bob',is_active:true}]}
];
function context(override={}){
 const downloads=[];
 const state={camps:['대구1','대구2'],wave:'WAVE1',weekDates:dates,multiCampData:groups,
   metaInfoAccountsByName:new Map(),multiExportBusy:false};
 const els={btnExcelDateGenerate:{disabled:false}};
 const XLSX={utils:{
   book_new:()=>({worksheets:[]}),
   aoa_to_sheet:aoa=>{const ws={};
     for(let row=0;row<aoa.length;row++)for(let col=0;col<aoa[row].length;col++){
       ws[String.fromCharCode(65+col)+(row+1)]={v:aoa[row][col],t:'s'};
     }
     return ws;
   },
   book_append_sheet:(wb,ws,name)=>wb.worksheets.push({ws,name})
 },writeFile:(wb,name)=>downloads.push({wb,name})};
 const globals={state,els,window:{XLSX},XLSX,clean,keyOf:v=>clean(v).toUpperCase(),
   campKey:v=>clean(v).replace(/[_\s]/g,'').toUpperCase(),
   metaCampName:clean,normalizeRouteLabel,normalizeDateInput:clean,normalizeWave:x=>x,
   addDays:(date,n)=>new Date(Date.parse(date+'T00:00:00Z')+n*86400000).toISOString().slice(0,10),
   metaRotationByWave:()=> 'D1,D2,F3',
   routeBaseLabel:(a,b)=>clean(a)+clean(b),isOffRoute:v=>normalizeRouteLabel(v)==='휴무자',
   splitPersonNames:v=>clean(v).split(/[,;\n/]+/).map(clean).filter(Boolean),
   resolveMetaAdminExportIdentity:(name,source)=>({name,id:clean(source?.driver_coupang_id||name.toLowerCase())}),
   ensureGlobalInfoAccountsForNames:async()=>true,
   sortText,forceMetaAdminCellTypes:(ws,len)=>{for(let i=2;i<=len;i++){ws['A'+i].t='n';ws['A'+i].z='mm-dd-yy';ws['C'+i].t='s'}},
   META_VENDOR_NAME:'주식회사 투네스트/TONET',META_BUSINESS_NO:'1658803281',
   excelFileDatePart:arr=>arr.join('_'),setStatus:()=>{},
   ...override};
 return {globals,state,els,downloads};
}
test('camp input accepts arbitrary Unicode separators and matches registered names',()=>{
 const expected=['대구1','대구2','대구3','서울4','인천5'];
 const CONFIG={camps:[...expected,'대구10','M_용인1','테스트-캠프2'].map(camp=>({camp}))};
 const {parseCampInput}=build(['parseCampInput'],{clean,CONFIG,campKey:v=>clean(v).replace(/\s|_/g,'').toUpperCase()});
 for(const sep of [',',' ','/',';','\t','\n','\\','|','·','ㆍ','、','，','／','；','—','_','~','!@#$%^&*+=?','()[]{}<>','🟢','　','\u00a0']){
   assert.deepEqual(Array.from(parseCampInput([...expected,'대구1'].join(sep))),expected,sep);
 }
 assert.deepEqual(Array.from(parseCampInput('대구10 / 대구1')),['대구10','대구1']);
 assert.deepEqual(Array.from(parseCampInput('대구100 대구3')),['대구100','대구3']);
 assert.deepEqual(Array.from(parseCampInput('M_용인1 / 테스트-캠프2')),['M_용인1','테스트-캠프2']);
 assert.deepEqual(Array.from(parseCampInput('대구１ / 대구2')),['대구1','대구2']);
 assert.deepEqual(Array.from(parseCampInput(' / ; | ')),[]);
 assert.match(page,/grid-template-columns:320px 82px minmax\(205px,220px\)/);
 assert(!page.includes('multiCampHint'));
});
test('multi camp rows stay isolated even when route labels match and missing dates become off-duty',()=>{
 const {globals}=context();
 const {multiCampMetaRows}=build(['multiCampMetaRows'],globals);
 const rows=groups.flatMap(g=>multiCampMetaRows(g,dates));
 assert.equal(rows.length,4);
 assert.equal(rows.find(x=>x.camp==='대구1'&&x.date===dates[0]).id,'alice');
 assert.equal(rows.find(x=>x.camp==='대구2'&&x.date===dates[0]).id,'bob');
 assert.equal(rows.find(x=>x.camp==='대구1'&&x.date===dates[1]).status,'휴무');
 assert.equal(rows.find(x=>x.camp==='대구2'&&x.date===dates[1]).status,'휴무');
 assert.deepEqual(Array.from(rows.find(x=>x.camp==='대구2'&&x.date===dates[1]).routes),[]);
});
test('multi XLSX creates Sheet0 once, with correct camp per row, 10 columns, blank off-duty routes and date types',async()=>{
 const {globals,downloads,state,els}=context();
 const {multiCampMetaRows,exportMultiCampMetaExcel}=build(['multiCampMetaRows','metaUploadDateForScheduleDate','exportMultiCampMetaExcel'],globals);
 globals.multiCampMetaRows=multiCampMetaRows;
 await exportMultiCampMetaExcel(groups.flatMap((g,index)=>dates.map(date=>({index,date}))));
 assert.equal(downloads.length,1);
 const {wb,name}=downloads[0];
 assert.equal(wb.worksheets[0].name,'Sheet0');
 assert(name.includes('대구1_대구2'));
 const ws=wb.worksheets[0].ws;
 assert.deepEqual(Array.from({length:10},(_,i)=>ws[String.fromCharCode(65+i)+'1'].v),
 ['업무일','벤더명','사업자등록번호','캠프명','웨이브','이름','아이디','업무상태','회전','업무라우트']);
 assert.equal(ws.C2.t,'s');
 assert.equal(ws.A2.z,'mm-dd-yy');
 const records=Array.from({length:4},(_,i)=>Object.fromEntries('ABCDEFGHIJ'.split('').map(col=>[col,ws[col+(i+2)].v])));
 assert.deepEqual(new Set(records.map(r=>r.D)),new Set(['대구1','대구2']));
 assert(records.every(r=>r.B==='주식회사 투네스트/TONET'&&r.C==='1658803281'));
 assert(records.filter(r=>r.H==='휴무').every(r=>r.I===''&&r.J===''));
 assert.equal(state.multiExportBusy,false);
 assert.equal(els.btnExcelDateGenerate.disabled,false);
});
test('second export request while first is in flight does not duplicate file',async()=>{
 let resume;let calls=0;
 const blocker=new Promise(resolve=>{resume=resolve});
 const {globals,downloads,state}=context({ensureGlobalInfoAccountsForNames:async()=>{
   calls++;await blocker;
 }});
 const {multiCampMetaRows,exportMultiCampMetaExcel}=build(['multiCampMetaRows','metaUploadDateForScheduleDate','exportMultiCampMetaExcel'],globals);
 globals.multiCampMetaRows=multiCampMetaRows;
 const first=exportMultiCampMetaExcel(groups.flatMap((g,index)=>dates.map(date=>({index,date}))));
 await exportMultiCampMetaExcel(groups.flatMap((g,index)=>dates.map(date=>({index,date}))));
 assert.equal(calls,1);
 resume();
 await first;
 assert.equal(downloads.length,1);
 assert.equal(state.multiExportBusy,false);
});
test('failed account lookup releases busy state and download is not attempted',async()=>{
 const {globals,state,downloads,els}=context({ensureGlobalInfoAccountsForNames:async()=>{throw Error('account lookup failed')}});
 const {multiCampMetaRows,exportMultiCampMetaExcel}=build(['multiCampMetaRows','metaUploadDateForScheduleDate','exportMultiCampMetaExcel'],globals);
 globals.multiCampMetaRows=multiCampMetaRows;
 await assert.rejects(()=>exportMultiCampMetaExcel(groups.flatMap((g,index)=>dates.map(date=>({index,date})))),/account lookup failed/);
 assert.equal(downloads.length,0);
 assert.equal(state.multiExportBusy,false);
 assert.equal(els.btnExcelDateGenerate.disabled,false);
});
test('account lookup has bounded request time and clears its timeout',()=>{
 const text=page.slice(page.indexOf('async function loadAllMaroowellInfoRowsForAccountLookup'),page.indexOf('async function ensureGlobalInfoAccountsForNames'));
 assert.match(text,/AbortController/);
 assert.match(text,/setTimeout\(\(\)=>controller.abort\(\),12000\)/);
 assert.match(text,/signal:controller.signal/);
 assert.match(text,/clearTimeout\(deadline\)/);
});

test('Sunday and official Korean holidays share the red date header in every camp view',()=>{
 const {isScheduleRedDay}=build(['scheduleHolidaySet','isScheduleRedDay'],{
  parseIso:iso=>/^\d{4}-\d{2}-\d{2}$/.test(iso)?new Date(...iso.split('-').map((x,i)=>Number(x)-(i===1?1:0))):null
 });
 for(const date of ['2026-11-29','2026-12-25','2026-02-16','2026-03-02','2026-05-01','2026-05-25','2026-06-03','2026-07-17','2026-08-17','2026-09-26','2027-02-09','2027-05-03','2027-07-19','2027-12-27','2025-01-27','2025-06-03']){
  assert.equal(isScheduleRedDay(date),true,date);
 }
 for(const date of ['2026-12-04','2026-12-05','2026-09-28','2025-07-17','2027-06-07']){
  assert.equal(isScheduleRedDay(date),false,date);
 }
 assert.match(src.get('renderMultiCamp'),/withMultiCamp\(entry,\(\)=>\{buildDisplayRows\(\);renderTable\(\)\}\)/);
 assert.match(src.get('renderTable'),/isScheduleRedDay\(d\)/);
 assert.match(page,/\.scheduleTable th\.sun\{color:#dc2626!important;/);
});

test('multi camp scoped state restores the outer context and isolates equal route codes',()=>{
 const state={camp:'',camps:['대구1','대구2'],wave:'WAVE2',dirty:new Map(),multiCampData:[],activeMultiCamp:null};
 const els={tableHost:{outer:true}};
 const entryA={camp:'대구1',context:{dirty:new Map(),schedules:[],driverAccounts:['A']},host:{camp:'A'}};
 const entryB={camp:'대구2',context:{dirty:new Map(),schedules:[],driverAccounts:['B']},host:{camp:'B'}};
 state.multiCampData=[entryA,entryB];
 const {withMultiCamp}=build(['withMultiCamp','collectMultiCampDirty'],{state,els});
 withMultiCamp(entryA,()=>{assert.equal(state.camp,'대구1');assert.equal(state.driverAccounts[0],'A');state.dirty.set('2026-12-04||대구1||WAVE2||114A',{camp:state.camp,driver_name:'A'})});
 withMultiCamp(entryB,()=>{assert.equal(state.driverAccounts[0],'B');assert.equal(state.dirty.size,0);state.dirty.set('2026-12-04||대구2||WAVE2||114A',{camp:state.camp,driver_name:'B'})});
 assert.equal(state.camp,'');assert.equal(state.activeMultiCamp,null);assert.equal(els.tableHost.outer,true);
 assert.equal(state.dirty.size,2);assert.equal(entryA.context.dirty.size,1);assert.equal(entryB.context.dirty.size,1);
 assert.throws(()=>withMultiCamp(entryA,()=>{throw Error('test error')}),/test error/);
 assert.equal(state.camp,'');assert.equal(state.dirty.size,2);
});
test('multi camp edit and save reuse the existing schedule input, preserve scoped keys and refuse stale export',()=>{
 assert.match(src.get('renderMultiCamp'),/renderTable\(\)/);
 assert.match(src.get('onCellInput'),/withMultiCamp\(entry,\(\)=>onCellInput\(e\)\)/);
 assert.match(src.get('showSuggest'),/withMultiCamp\(entry,\(\)=>showSuggest\(input\)\)/);
 assert.match(src.get('saveMultiCampSchedules'),/normalizeUniformChildrenBeforeSave\(\)/);
 assert.match(src.get('saveMultiCampSchedules'),/row\.camp!==entry\.camp/);
 assert.match(src.get('saveAll'),/return saveMultiCampSchedules\(\)/);
 assert.match(src.get('exportMetaExcel'),/state\.dirty\.size\|\|state\.savingMulti/);
});

test('driver camp membership uses identical Unicode separators in single and multi camp recommendations',()=>{
 const CONFIG={camps:['대구1','대구2','대구3','대구10','M_용인1','테스트-캠프2'].map(camp=>({camp}))};
 const state={camp:'대구1',wave:'WAVE1'};
 const key=v=>clean(v).replace(/[\s_]/g,'').toUpperCase();
 const {campMatches,accountCampAllowed,isOffSuggestCandidate}=build(
  ['parseCampInput','campMatches','accountCampAllowed','isOffSuggestCandidate'],
  {CONFIG,state,clean,campKey:key,explicitWaveMatches:(a,b)=>a===b,
   isRetiredPosition:p=>p==='퇴사',isSubAccountRole:p=>p==='서브계정'});
 const separators=[',',' ','/',';','\t','\n','\\','|','·','ㆍ','、','，','／','；','—','_','~','!@#$%^&*+=?','()[]{}<>','🟢','　','\u00a0','☑️','👩‍💻','\u200b'];
 for(const separator of separators){
  const camp=['대구1','대구3','대구1'].join(separator);
  const account={camp,wave:'WAVE1',position:'기사',accountType:'본계정'};
  for(const selected of ['대구1','대구3']){
   state.camp=selected;
   assert.equal(campMatches(camp,selected),true,separator+selected);
   assert.equal(accountCampAllowed(account),true,separator+selected);
   assert.equal(isOffSuggestCandidate(account),true,separator+selected);
  }
  state.camp='대구2';
  assert.equal(accountCampAllowed(account),false);
  assert.equal(isOffSuggestCandidate(account),false);
 }
 assert.equal(campMatches('대구10 / 대구3','대구1'),false);
 assert.equal(campMatches('대구１ / 대구3','대구1'),true);
 assert.equal(campMatches('M_용인1 / 테스트-캠프2','M_용인1'),true);
 assert.equal(campMatches('M_용인1 / 테스트-캠프2','테스트-캠프2'),true);
 assert.equal(campMatches('대구 백업','대구1'),false);
 assert.equal(campMatches('전국 백업','대구1'),false);
 assert.equal(campMatches('','대구1'),false);
 state.camp='대구3';
 assert.equal(isOffSuggestCandidate({camp:'대구1, 대구3',wave:'WAVE2',position:'기사',accountType:'본계정'}),false);
 assert.equal(isOffSuggestCandidate({camp:'대구1, 대구3',wave:'WAVE1',position:'퇴사',accountType:'본계정'}),false);
});

test('automatic off is scoped to planned dates and excludes backup working in another camp or wave',()=>{
 const {attendanceRowKey,mergeAttendanceRows,autoOffRows}=build(['attendanceRowKey','mergeAttendanceRows','autoOffRows']);
 const date='2026-12-27',future='2026-12-28',camps=['광주1','광주2','광주10'];
 const driver=(name,camp,wave='야간',extra={})=>({person_name:name,camp_code:camp,wave,coupang_id:name.toLowerCase(),position_title:'팀원',...extra});
 const drivers=[driver('Alice','광주1 ☑️ 광주2'),driver('Bob','광주1'),driver('Carol','광주1','주/야'),driver('Retired','광주1','야간',{is_resigned:true}),driver('Other','광주10'),driver('New','광주1','야간',{hire_date:'2027-01-01'})];
 const work=(camp,name,wave='WAVE1')=>({schedule_date:date,camp,wave,route_label:'112A',driver_name:name,driver_coupang_id:name.toLowerCase(),is_active:true});
 const base=[work('광주1','Bob'),work('광주2','Alice')];
 const targets=[{schedule_date:date,camp:'광주1',wave:'WAVE1'},{schedule_date:future,camp:'광주1',wave:'WAVE1'}];
 const rows=autoOffRows(base,[],drivers,targets,camps);
 assert.equal(rows.length,1);assert.equal(rows[0].driver_display_name,'Carol');assert.equal(rows[0].memo,undefined);
 const noOff=autoOffRows([...base,rows[0]], [work('광주2','Carol','WAVE2')],drivers,targets,camps);
 assert.equal(noOff.length,0);
 // A previously planned day still displays its off-duty roster after midnight.
 assert.equal(autoOffRows(base,[],drivers,targets,camps)[0].driver_display_name,'Carol');
 assert.equal(autoOffRows(base,[{...base[0],is_active:false}],drivers,targets,camps).length,0);
 assert.equal(autoOffRows(base,[],drivers.map(d=>({...d,eligible_dates:[]})),targets,camps).length,0);
});
test('multi META transfers reset all camps before applying and verify all before advancing',()=>{
 const source=src.get('uploadMultiCampMeta');
 assert.match(source,/for\(const plan of day\)/);
 assert(source.indexOf('phase:"reset"')<source.indexOf('phase:"apply"'));
 assert(source.indexOf('phase:"apply"')<source.indexOf('plan.actual.filter'));
 assert.match(src.get('openMetaUploadDatePicker'),/state\.camps\.join/);
 assert.match(src.get('bind'),/uploadMultiCampMeta\(selectedMultiMetaTargets\(\)\)/);
});

test('attendance outage is isolated from ordinary week loading but strict META preflight still rejects',async()=>{
 const state={weekStart:'2026-11-29'};
 let cleared=0;
 const globals={state,URLSearchParams,AbortController,setTimeout:()=>1,clearTimeout:()=>{cleared++},console:{warn:()=>{}},apiFetch:async()=>{throw Object.assign(Error('not_found'),{status:404})}};
 const {fetchAttendanceWeek}=build(['fetchAttendanceWeek'],globals);
 assert.equal(await fetchAttendanceWeek(true),null);
 await assert.rejects(()=>fetchAttendanceWeek(),/not_found/);
 assert.equal(cleared,2);
 assert.match(src.get('loadAll'),/fetchAttendanceWeek\(true\)/);
 assert.match(src.get('loadMultipleCamps'),/fetchAttendanceWeek\(true\)/);
 assert.match(src.get('renderMultiCamp'),/!Array\.isArray\(state\.attendanceRows\)/);
});

test('META pending marks are based on persisted flags and deleted routes; unchanged row stays complete',()=>{
 const date='2026-12-04';const state={schedules:[{schedule_date:date,route_label:'213A',meta_uploaded:false},{schedule_date:date,route_label:'213B',meta_uploaded:true}],metaSync:[{schedule_date:date,revision:'r1',removed_routes:['213C']}],metaSyncReady:true,expanded:new Set()};
 const {savedMetaPendingRoutes,metaDayStatus,metaCellPending}=build(['savedMetaPendingRoutes','metaDayStatus','metaCellPending'],{state,normalizeRouteLabel:s=>String(s).toUpperCase()});
 assert.equal(metaDayStatus(date).kind,'pending');assert.equal(metaDayStatus(date).count,2);
 assert.equal(metaCellPending(date,{label:'213A'}),true);assert.equal(metaCellPending(date,{label:'213B'}),false);assert.equal(metaCellPending(date,{label:'213C'}),true);
 state.schedules[0].meta_uploaded=true;state.metaSync[0].removed_routes=[];state.metaSync[0].verified_at='2026-12-04T10:00:00Z';
 assert.equal(metaDayStatus(date).kind,'done');assert.equal(metaCellPending(date,{label:'213A'}),false);
});
test('both save paths and all META paths reload persisted UI status',()=>{
 for(const name of ['saveAll','saveMultiCampSchedules','uploadMetaScheduleForDate','uploadMultiCampMeta','uploadMetaSchedulesForDates'])assert.match(src.get(name),/await refreshSavedMetaBoard\(\)/);
 assert.match(src.get('renderTable'),/metaCellPending\(date,row\)/);assert.match(src.get('openMetaUploadDatePicker'),/openMultiMetaPicker\(\)/);assert.match(src.get('renderCampDatePicker'),/metaDayStatus\(date\)/);
});

test('multi META selection preserves exact camp-date pairs rather than Cartesian product',()=>{
 const state={weekDates:['2026-12-01','2026-12-02'],multiCampData:[{context:{}},{context:{}}]};
 const els={metaUploadDateList:{querySelectorAll:()=>[{dataset:{campIndex:'0',date:'2026-12-01'}},{dataset:{campIndex:'1',date:'2026-12-02'}}]}};
 const {selectedMultiMetaTargets}=build(['selectedCampDateTargets','selectedMultiMetaTargets'],{state,els,normalizeDateInput:x=>x});
 assert.equal(JSON.stringify(selectedMultiMetaTargets()),JSON.stringify([{index:0,date:'2026-12-01'},{index:1,date:'2026-12-02'}]));
 const upload=src.get('uploadMultiCampMeta');assert.match(upload,/for\(const target of jobs\)/);assert.match(upload,/selected\.has\(r\.camp\+"\|"\+r\.schedule_date\)/);
});

test('Excel uses the same independent camp date selector as META and exports only selected pairs',async()=>{
 const {globals,downloads}=context();
 const {multiCampMetaRows,exportMultiCampMetaExcel}=build(['multiCampMetaRows','metaUploadDateForScheduleDate','exportMultiCampMetaExcel'],globals);
 await exportMultiCampMetaExcel([{index:0,date:dates[0]},{index:1,date:dates[1]},{index:0,date:dates[0]}]);
 assert.equal(downloads.length,1);
 const ws=downloads[0].wb.worksheets[0].ws;
 assert.equal(ws.A2.v,'2026-11-09');assert.equal(ws.D2.v,'대구1');assert.equal(ws.G2.v,'alice');
 assert.equal(ws.A3.v,'2026-11-10');assert.equal(ws.D3.v,'대구2');assert.equal(ws.G3.v,'bob');
 assert.equal(ws.A4,undefined);
 assert.match(src.get('openMultiExcelPicker'),/renderCampDatePicker\(els\.excelDateList/);
 assert.match(src.get('openMultiMetaPicker'),/renderCampDatePicker\(els\.metaUploadDateList/);
 assert.match(src.get('bind'),/exportMultiExcelTargets\(selectedMultiExcelTargets\(\)\)/);
});
test('single selected camp is the only camp in workbook and filename',async()=>{
 const {globals,downloads}=context();
 const {exportMultiCampMetaExcel}=build(['multiCampMetaRows','metaUploadDateForScheduleDate','exportMultiCampMetaExcel'],globals);
 await exportMultiCampMetaExcel([{index:1,date:dates[0]}]);
 assert.equal(downloads.length,1);
 assert(downloads[0].name.includes('대구2'));assert(!downloads[0].name.includes('대구1'));
 const ws=downloads[0].wb.worksheets[0].ws;
 assert.equal(ws.D2.v,'대구2');assert.equal(ws.D3,undefined);
});
test('Excel and META selected date controls remain separate',()=>{
 const state={weekDates:dates,multiCampData:[{context:{}},{context:{}}]};
 const list=(index,date)=>({querySelectorAll:()=>[{dataset:{campIndex:String(index),date}}]});
 const els={excelDateList:list(0,dates[0]),metaUploadDateList:list(1,dates[1])};
 const {selectedMultiExcelTargets,selectedMultiMetaTargets}=build(['selectedMultiExcelTargets','selectedCampDateTargets','selectedMultiMetaTargets'],{state,els,normalizeDateInput:clean});
 assert.equal(JSON.stringify(selectedMultiExcelTargets()),JSON.stringify([{index:0,date:dates[0]}]));
 assert.equal(JSON.stringify(selectedMultiMetaTargets()),JSON.stringify([{index:1,date:dates[1]}]));
});

test('read-only week load never inserts derived off-duty changes into dirty state',()=>{
 const date='2026-12-04',wave='WAVE2';
 const base=[{schedule_date:date,camp:'대구3',wave,route_label:'201C',driver_name:'Alice',driver_coupang_id:'alice',is_active:true},
 {schedule_date:date,camp:'대구3',wave,route_label:'휴무자',driver_name:'Bob',is_active:true}];
 const drivers=['Alice','Bob','Carol'].map(name=>({person_name:name,coupang_id:name.toLowerCase(),camp_code:'대구3',wave:'주간'}));
 const camps=[{camp:'대구2'},{camp:'대구3'}],generatedKey=date+'||대구3||'+wave+'||휴무자';
 for(const multi of [false,true]){
   const entry={camp:'대구3',context:{dirty:new Map()}};
   const empty={camp:'대구2',context:{dirty:new Map()}};
   const state={camp:multi?'':'대구3',camps:multi?['대구2','대구3']:['대구3'],wave,weekDates:[date],
     attendanceRows:base,driversRaw:drivers,dirty:new Map(),multiCampData:multi?[empty,entry]:[]};
   const fns=build(['attendanceRowKey','mergeAttendanceRows','autoOffRows','collectMultiCampDirty','refreshAutoOff'],{state,CONFIG:{camps},multipleCampMode:()=>multi});
   const dirty=multi?entry.context.dirty:state.dirty;
   // A legacy record must not suppress live calculation.
   assert.equal(fns.autoOffRows(base,[],drivers,[{camp:'대구3',wave,schedule_date:date}],camps)[0].driver_display_name,'Bob,Carol');
   fns.refreshAutoOff();fns.refreshAutoOff();
   assert.equal(state.offByCell.get(generatedKey),'Bob,Carol');
   assert.equal(state.dirty.size,0);assert.equal(dirty.size,0);
   // A clean Save and a stale off row both leave the payload empty.
   fns.refreshAutoOff();
   assert.equal(state.dirty.size,0);
   dirty.set(generatedKey,{...base[1],driver_name:'Bob,Carol',_autoOff:true});
   fns.refreshAutoOff();
   assert.equal(state.dirty.size,0);assert.equal(dirty.size,0);
   // A genuine assignment edit still recalculates derived off-duty rows.
   const change={...base[0],driver_name:'Bob',driver_coupang_id:'bob'};
   dirty.set(fns.attendanceRowKey(change),change);
   if(multi)fns.collectMultiCampDirty();
   fns.refreshAutoOff();
   assert.equal(state.offByCell.get(generatedKey),'Alice,Carol');
   assert.equal(dirty.has(generatedKey),false);
   assert.equal(state.dirty.size,1);
 }
});
test('save and render keep derived rest days outside the change set',()=>{
 assert.match(src.get('saveAll'),/refreshAutoOff\(\)/);
 assert.match(src.get('saveMultiCampSchedules'),/refreshAutoOff\(\)/);
 assert.match(src.get('render'),/refreshAutoOff\(\)/);
});

test('day multi-camp Excel keeps selected schedule date',async()=>{
 const {globals,state,downloads}=context();state.wave='WAVE2';
 const {exportMultiCampMetaExcel}=build(['multiCampMetaRows','metaUploadDateForScheduleDate','exportMultiCampMetaExcel'],globals);
 await exportMultiCampMetaExcel([{index:0,date:dates[0]}]);
 assert.equal(downloads[0].wb.worksheets[0].ws.A2.v,dates[0]);
});

test('a Friday reassignment leaves the other days and an unedited second camp alone',()=>{
 const weekDates=Array.from({length:7},(_,i)=>'2027-01-0'+(i+3));
 const camp='테스트1',other='테스트2',wave='WAVE1',fri=weekDates[5];
 const row=(day,route_label,driver_name,site=camp)=>({schedule_date:weekDates[day],camp:site,wave,route_label,driver_name,is_active:true});
 const base=[...[0,1,4].flatMap(i=>['101A','101B'].map(r=>row(i,r,'Alice'))),
    ...[1,2,3,4,5].flatMap(i=>['202A','202B'].map(r=>row(i,r,'Bob'))),row(5,'101A','Other',other)];
 const driversRaw=['Alice','Bob','Other','Fourth'].map((name,i)=>({person_name:name,camp_code:i<2?camp:other,wave:'야간'}));
 for(const multi of [false,true]){
   const dirty=new Map(),second=new Map();
   const state={camp:multi?'':camp,camps:multi?[camp,other]:[camp],wave,weekDates,attendanceRows:base,driversRaw,dirty:multi?new Map():dirty,
     multiCampData:multi?[{camp,context:{dirty}},{camp:other,context:{dirty:second}}]:[]};
   const fns=build(['attendanceRowKey','mergeAttendanceRows','autoOffRows','collectMultiCampDirty','refreshAutoOff',
     'savedMetaPendingRoutes','metaDayStatus'],
     {state,CONFIG:{camps:[camp,other]},multipleCampMode:()=>multi,normalizeRouteLabel});
   const off=(day,site=camp)=>state.offByCell.get(weekDates[day]+'||'+site+'||'+wave+'||휴무자')||'';
   fns.refreshAutoOff();
   assert.equal(state.dirty.size,0);
   assert.deepEqual(weekDates.map((_,i)=>off(i)),['Bob','','Alice','Alice','','Alice','']);
   if(multi)assert.equal(off(5,other),'Fourth');
   for(const r of ['202A','202B']){const changed=row(5,r,'Guest');dirty.set(fns.attendanceRowKey(changed),changed);}
   for(let i=0;i<2;i++){
     fns.refreshAutoOff();
     assert.deepEqual([...state.dirty.values()].map(r=>r.schedule_date),[fri,fri]);
     assert.equal(second.size,0);
     assert.equal(off(5),'Alice,Bob');
     assert.equal(off(0),'Bob');
   }
   const saved=[...dirty.values()].map(r=>({...r,meta_uploaded:false}));
   assert.deepEqual(weekDates.map(d=>fns.metaDayStatus(d,saved,[],true).count),[0,0,0,0,0,2,0]);
   const tuesday=row(2,'202A','Guest');
   dirty.set(fns.attendanceRowKey(tuesday),tuesday);
   fns.refreshAutoOff();
   assert.equal(off(2),'Alice'); // Bob still has his second route.
   const secondRoute=row(2,'202B','Guest');
   dirty.set(fns.attendanceRowKey(secondRoute),secondRoute);
   fns.refreshAutoOff();
   assert.equal(off(2),'Alice,Bob');assert.equal(off(5),'Alice,Bob');
   dirty.set(fns.attendanceRowKey(tuesday),row(2,'202A','Bob'));
   fns.refreshAutoOff();
   assert.equal(off(2),'Alice');assert.equal(off(5),'Alice,Bob');
   assert(![...state.dirty.values()].some(r=>r.route_label==='휴무자'));
 }
});

test('uniform child consolidation is limited to the route and date being edited',()=>{
 const [other,edited]=dates;
 const parent=label=>({label,children:[{label:label+'01'},{label:label+'02'}]});
 const state={weekDates:dates,routeParents:[parent('101A'),parent('102A')],dirty:new Map()};
 const scheduleKey=(date,label)=>date+'|'+label;
 const {normalizeUniformChildrenBeforeSave}=build(['normalizeUniformChildrenBeforeSave'],{
   state,scheduleKey,clean,valueForCell:(d,label)=>label.length===6?'Alice':'',
   rowForCell:()=>({}),assignmentIdentity:x=>x,makeDirtyRecord:r=>r
 });
 assert.equal(normalizeUniformChildrenBeforeSave(),0);
 state.dirty.set(scheduleKey(edited,'101A01'),{});
 assert.equal(normalizeUniformChildrenBeforeSave(),1);
 assert.deepEqual([...state.dirty.keys()].sort(),['101A','101A01','101A02'].map(label=>scheduleKey(edited,label)));
 assert.equal(state.dirty.has(scheduleKey(other,'101A')),false);
});

test('legacy off-duty flags and removed rest labels never hide genuine pending route changes',()=>{
 const date=dates[0],state={schedules:[{schedule_date:date,route_label:'101A',meta_uploaded:true},
    {schedule_date:date,route_label:'휴무자',meta_uploaded:false}],
    metaSync:[{schedule_date:date,revision:'r1',removed_routes:['휴무자']}],metaSyncReady:true,expanded:new Set()};
 const api=build(['savedMetaPendingRoutes','metaDayStatus','metaCellPending'],{state,normalizeRouteLabel});
 assert.equal(api.metaDayStatus(date).kind,'done');
 assert.equal(api.metaCellPending(date,{label:'휴무자'}),false);
 state.metaSync[0].removed_routes.push('202A','202B');
 assert.deepEqual([...api.savedMetaPendingRoutes(date)],['202A','202B']);
 assert.equal(api.metaDayStatus(date).count,2);
 state.metaSync[0].removed_routes=['휴무자'];state.metaSync[0].pending_workflow_id='job';
 assert.equal(api.metaDayStatus(date).kind,'pending');
});

test('an unsaved backup on another wave removes only the computed rest name, even with a stale off row',()=>{
 const date='2027-01-08',camp='테스트1',wave='WAVE1';
 const other={camp:'테스트2',wave:'WAVE2',schedule_date:date,route_label:'휴무자',driver_name:'Alice',memo:'AUTO_OFF'};
 const base=[other,{...other,route_label:'201A',driver_name:'Bob',memo:null}];
 const drivers=[{person_name:'Alice',wave:'주/야',camp_code:'테스트2'}];
 const change={camp,wave,schedule_date:date,route_label:'101A',driver_name:'Alice'};
 const {autoOffRows}=build(['attendanceRowKey','mergeAttendanceRows','autoOffRows']);
 const calc=changes=>autoOffRows(base,changes,drivers,[other],[camp,other.camp]);
 assert.equal(calc([])[0].driver_display_name,'Alice');
 assert.equal(calc([change]).length,0);
 assert.equal(calc([])[0].driver_display_name,'Alice');
});

test('copy, legacy paste and week import only carry assignments, not displayed or cached rest rows',async()=>{
 const [source,target]=dates,weekStart='2026-11-08',state={camp:'테스트1',weekStart,wave:'WAVE1',weekDates:dates,dirty:new Map()};
 const legacy={route_label:'휴무자',driver_display_name:'Wrong',schedule_date:'2026-11-01'};
 const globals={state,clean,normalizeRouteLabel,isOffRoute:v=>v==='휴무자',allRouteLabels:({includeOff})=>includeOff?['휴무자','101A']:['101A'],
   isRouteLockedForDate:()=>false,valueForCell:()=> 'Alice',rowForCell:()=>({}),localStorage:{setItem(){}},
   confirm:()=>true,render(){},dateLabel:clean,setStatus(){},setState(){},makeDirtyRecord:x=>x,scheduleKey:(d,l)=>d+'|'+l,
   addDays:()=>legacy.schedule_date,fullWeekOptionLabel:clean,prompt:()=>legacy.schedule_date,normalizeDateInput:clean,
   parseWeekLabelInput:()=>'',scheduleWeekForDate:start=>({start}),daysBetween:()=>0,normalizeWave:clean,
   apiFetch:async()=>({schedules:[legacy,{...legacy,route_label:'101A',driver_display_name:'Alice'}]})};
 const api=build(['copyDay','pasteDay','importWeek'],globals);
 api.copyDay(source);
 assert.equal(state.dayClipboard.rows.length,1);
 state.dayClipboard.rows.push({routeLabel:'휴무자',value:'Wrong'});
 api.pasteDay(target);
 assert.deepEqual([...state.dirty.keys()],[target+'|101A']);
 state.dirty.clear();
 await api.importWeek();
 assert.deepEqual([...state.dirty.keys()],[source+'|101A']);
});

test('camp picker treats completed names as selections and searches only the new fragment',()=>{
 const camps=['광주1','광주2','대구1','대구2','대구10','M_안성1','테스트-캠프2'].map(camp=>({camp}));
 const {campChoices}=build(['parseCampInput','campChoices'],{clean,CONFIG:{camps},campKey:v=>clean(v).replace(/\s|_/g,'').toUpperCase()});
 const names=v=>Array.from(campChoices(v).matches,c=>c.camp);
 assert.deepEqual(names(''),camps.map(c=>c.camp));
 assert.deepEqual(names('광주1'),camps.slice(1).map(c=>c.camp));
 for(const sep of [', ',' / ',' ','ㆍ','，','·']){
   assert.deepEqual(names('광주1'+sep),names('광주1'));
   assert.deepEqual(names('광주1'+sep+'대구'),['대구1','대구2','대구10']);
 }
 assert.deepEqual(Array.from(campChoices('광주1, 광주2, 대').selected),['광주1','광주2']);
 assert.deepEqual(names('광주1, 광주1, 광주'),['광주2']);
 assert.deepEqual(names('광주1, M_안'),['M_안성1']);
 assert.deepEqual(names('광주1, 테스트-캠'),['테스트-캠프2']);
 assert.deepEqual(names('광주1, 없는캠프'),[]);
 assert.deepEqual(names('광주1, 광주2, 대구１'),['대구2','대구10','M_안성1','테스트-캠프2']);
 assert.deepEqual(names(camps.map(c=>c.camp).join(', ')),[]);
 assert(!page.includes('list="campOptions"'));
 assert.match(page,/role="combobox".*aria-controls="campOptions"/);
});

test('loading multiple exclusively night camps uses the same Saturday week as one night camp',()=>{
 const CONFIG={camps:[{camp:'첫번째',waves:['WAVE1']},{camp:'두번째',waves:['WAVE1']},
    {camp:'주간전용',waves:['WAVE2']},{camp:'공용',waves:['WAVE1','WAVE2']}]};
 const {fixedWaveForCamps}=build(['waveForCamp','fixedWaveForCamps'],{CONFIG,campKey:clean});
 assert.equal(fixedWaveForCamps(['첫번째','두번째']),'WAVE1');
 assert.equal(fixedWaveForCamps(['주간전용']),'WAVE2');
 assert.equal(fixedWaveForCamps(['공용','첫번째']),'');
 assert.equal(fixedWaveForCamps(['주간전용','첫번째']),'');
});

const uploadHeader=['업무일','벤더명','사업자등록번호','캠프명','웨이브','이름','아이디','업무상태','회전','업무라우트'];
const uploadLine=(date,name='Alice',id='a',route='101A,101B',camp='M_테스트1',wave='WAVE1')=>
 [date,'테스트','1234567890',camp,wave,name,id,route?'출근':'휴무',route?(wave==='WAVE1'?'D1,D2,F3':'1회전,2회전'):'',route];
function uploadFixture(){
 const CONFIG={camps:[{camp:'M테스트1',waves:['WAVE1','WAVE2']},{camp:'테스트2',waves:['WAVE1']}]};
 const state={wave:'WAVE1',camp:'M테스트1',weekDates:['2027-01-02','2027-01-03','2027-01-08'],dirty:new Map(),schedules:[],
  routeLookup:new Map(['101A','101B','102C'].map(label=>[label,{label,parentKey:label,isChild:false}])),
  accountById:new Map([['A',{displayName:'Alice',exportId:'a',exportName:'Alice'}],['B',{displayName:'Bob',exportId:'b',exportName:'Bob'}]])};
 const f=build(['readMetaGrid','metaGridDate','planCampImport','parseIso','toIso','addDays','sundayOf','isoWeekInfoFromMondayRef','scheduleWeekForDate',
   'compact','keyOf','campKey','metaRotationByWave','normalizeWave','scheduleKey','scheduleLookupKey','metaUploadDateForScheduleDate'],
   {CONFIG,state,clean,normalizeDateInput:clean,normalizeRouteLabel,META_BUSINESS_NO:'1234567890',META_VENDOR_NAME:'테스트',isOffRoute:v=>v==='휴무자',
    isRouteLockedForDate:()=>false,makeDirtyRecord:({date,routeLabel,value})=>({schedule_date:date,route_label:routeLabel,driver_display_name:value,is_active:!!value}),
    resolveMetaAdminExportIdentity:(v,r)=>({id:r.driver_coupang_id}),rowForCell:(d,r)=>state.schedules.find(s=>s.schedule_date===d&&s.route_label===r)});
 return {state,parse:(...lines)=>f.readMetaGrid([uploadHeader,...lines]),...f};
}

test('Excel import reverses META calendar and keeps identifiers, camp and route scope',()=>{
 const {parse,planCampImport,metaGridDate}=uploadFixture();
 const serial=Date.UTC(2027,0,3)/86400000+25569;
 assert.equal(metaGridDate(serial-1462,true),'2027-01-03');
 const batch=parse(uploadLine(serial),uploadLine('2027-01-09','Bob','b',''),uploadLine('2027-01-03','Bob','b','101A','테스트2'));
 assert.equal(batch.groups[0].start,'2027-01-02');
 assert.deepEqual(Array.from(batch.groups[0].camps),['M테스트1','테스트2']);
 assert.equal(batch.rows[1].date,'2027-01-08');
 const {changes}=planCampImport(batch.rows);
 assert.deepEqual(Array.from(changes,c=>[c.record.schedule_date,c.record.route_label,c.record.driver_coupang_id]),[['2027-01-02','101A','a'],['2027-01-02','101B','a']]);
 assert.equal(parse(uploadLine(serial,'Alice','a','101A','M_테스트1','WAVE2')).rows[0].date,'2027-01-03');
});

test('Excel preview is idempotent, scoped and never persists a 휴무 row',()=>{
 const {parse,state,planCampImport}=uploadFixture();
 state.schedules=[['101A','Alice','a'],['101B','Bob','b'],['102C','Other','other']].map(([route_label,driver_display_name,driver_coupang_id])=>
  ({schedule_date:'2027-01-02',route_label,driver_display_name,driver_coupang_id}));
 const rows=parse(uploadLine('2027-01-03','Alice','a','101A'),uploadLine('2027-01-03','Bob','b','')).rows;
 const result=planCampImport(rows);
 assert.equal(result.changes.length,1);
 assert.equal(result.changes[0].record.route_label,'101B');
 assert.equal(result.changes[0].record.is_active,false);
 assert.equal(state.dirty.size,0);
 assert.equal(planCampImport(rows.slice(0,1)).changes.length,0);
});

test('invalid workbooks and ambiguous assignments never partly apply',()=>{
 const {parse,state,planCampImport,readMetaGrid}=uploadFixture();
 const line=uploadLine('2027-01-03');
 assert.throws(()=>readMetaGrid([['이름'],['Alice']]),/양식/);
 for(const [index,v] of [[0,'2027-02-30'],[3,'없는캠프'],[4,'bad'],[7,'unknown'],[9,'']]){
  const bad=line.slice();bad[index]=v;assert.throws(()=>parse(bad),/2행/);
 }
 assert.throws(()=>parse(line,uploadLine('2027-01-10')),/주차/);
 assert.throws(()=>parse(uploadLine('2027-01-03','Alice','a','101B','테스트2','WAVE2')),/웨이브/);
 for(const r of [uploadLine(line[0],'Bob','a'),uploadLine(line[0],'Alice','a','799X')]){
  assert.throws(()=>planCampImport(parse(r).rows),/2행/);
 }
 for(const r of [uploadLine(line[0],'Bob','b','101A'),uploadLine(line[0],'Alice','a','')]){
  assert.throws(()=>planCampImport(parse(line,r).rows),/3행/);
 }
 assert.equal(state.dirty.size,0);
});

test('Ctrl selection excludes locked, off and simultaneous parent/child cells but supports multiple dates and camps',()=>{
 const {canPickTogether}=build(['canPickTogether'],{isOffRoute:v=>v==='휴무자'});
 const cell=(route,date='2027-01-02',camp='A',parent=route)=>({dataset:{date,route,parentKey:parent,camp}});
 const a=cell('101A');
 assert(canPickTogether([a],cell('101B')));
 assert(canPickTogether([a],cell('101A01','2027-01-03','A','101A')));
 assert(canPickTogether([a],cell('101A01','2027-01-02','B','101A')));
 assert(!canPickTogether([a],cell('101A01','2027-01-02','A','101A')));
 assert(!canPickTogether([a],{...cell('101B'),disabled:true}));
 assert(!canPickTogether([a],cell('휴무자')));
});

test('Excel import protects folded sub-sub assignments and only releases a listed driver on that day',()=>{
 const {state,parse,planCampImport}=uploadFixture();
 const previous={schedule_date:'2027-01-02',route_label:'101A',driver_coupang_id:'a',driver_display_name:'Alice',camp:state.camp,wave:state.wave};
 state.schedules=[previous,{...previous,schedule_date:'2027-01-03'}];
 const rows=parse(uploadLine('2027-01-03','Alice','a','101B')).rows;
 assert.deepEqual(Array.from(planCampImport(rows).changes,c=>[c.record.route_label,c.record.is_active]),[['101B',true],['101A',false]]);
 state.routeLookup.set('101A01',{isChild:true,parentKey:'101A'});
 state.attendanceRows=[{...previous,route_label:'101A01'}];
 assert.throws(()=>planCampImport(rows),/서서브/);
 assert.equal(state.dirty.size,0);
});

test('a typed name or account selection applies once per picked cell and recalculates off days once',()=>{
 const a={value:'Alice',isConnected:true},b={value:'',isConnected:true},other={value:'keep',isConnected:true};
 const state={pickedCells:new Set([a,b])},calls=[],driver={exportId:'a'};
 let updates=0;
 const {applySelectedCells}=build(['applySelectedCells'],{state,clean,multiCampEntryForElement:()=>null,resolveMetaInfoAccount:()=>driver,
  onCellInput:e=>calls.push([e.currentTarget,e.currentTarget.value,e.account,e.batch]),refreshAutoOff:()=>updates++,updatePills:()=>{}});
 assert.equal(applySelectedCells(other),false);
 assert.equal(applySelectedCells(a),true);
 assert.equal(updates,1);
 assert.deepEqual(calls,[[a,'Alice',driver,true],[b,'Alice',driver,true]]);
 assert.equal(other.value,'keep');
 b.value='Bob';
 const bob={exportId:'b'};
 applySelectedCells(b,bob);
 assert.equal(a.value,'Bob');
 assert.equal(calls.at(-1)[2],bob);
});

test('import accepts just one assignment without validating or depending on vendor columns',()=>{
 const {readMetaGrid,planCampImport}=uploadFixture();
 const row=uploadLine('2027-01-03','Alice','a','101A');
 const wrong=row.slice();wrong[1]='external';wrong[2]='000-00-00000';
 const blank=row.slice();blank[1]='';blank[2]='';
 const strip=arr=>arr.filter((_,i)=>i!==1&&i!==2);
 for(const grid of [[uploadHeader,wrong],[uploadHeader,blank],[strip(uploadHeader),strip(row)],
   [row],[strip(row)],[[],['제목'],['','사명','123'],wrong],
   [uploadHeader,['','업체만','000'],wrong,['','업체만','000']]]){
   const {rows}=readMetaGrid(grid);
   assert.equal(rows.length,1);
   assert.equal(rows[0].line,grid.indexOf(grid.find(r=>r.includes('101A')))+1);
   const {changes}=planCampImport(rows);
   assert.equal(changes.length,1);
   assert.equal(changes[0].record.schedule_date,'2027-01-02');
   assert.equal(changes[0].record.route_label,'101A');
   assert.equal(changes[0].record.driver_coupang_id,'a');
 }
});

test('import matches assignment columns by header and handles notes, blank rows and one rotation',()=>{
 const {readMetaGrid,planCampImport}=uploadFixture();
 const header=['번호','캠프','업무 일자','주/야','기사명','기사 ID','근무상태','회전','업무 라우트','업체','비고'];
 const row=[1,'M_테스트1','2027-01-03','야간','Alice','a','출근','D1','101B','other','note'];
 const {rows}=readMetaGrid([['배차표'],[],header,[],row]);
 assert.equal(rows[0].line,5);
 assert.equal(planCampImport(rows).changes[0].record.route_label,'101B');
 const small=readMetaGrid([['아이디','캠프명','업무일','웨이브','업무라우트'],['a','M_테스트1','2027-01-03','WAVE1','101A']]);
 assert.equal(planCampImport(small.rows).changes[0].record.driver_display_name,'Alice');
 assert.equal(readMetaGrid([header,[...row.slice(0,5),'',...row.slice(6)]]).skipped[0].line,2);
 assert.throws(()=>readMetaGrid([header,[...row.slice(0,8),'']]),/2행/);
 assert.throws(()=>readMetaGrid([header,[...row.slice(0,6),'휴무',...row.slice(7)]]),/2행/);
});

test('a single upload week accepts both waves, reversing only the META night offset even across New Year',()=>{
 const {parse,metaUploadDateForScheduleDate}=uploadFixture();
 const night=uploadLine('2026-12-27'),day=uploadLine('2026-12-27','Bob','b','101A','M_테스트1','WAVE2');
 const nightEnd=uploadLine('2027-01-02'),dayEnd=uploadLine('2027-01-02','Alice','a','101A','M_테스트1','WAVE2');
 for(const lines of [[night,day,nightEnd,dayEnd],[day,night,dayEnd,nightEnd]]){
  const result=parse(...lines);
  assert.equal(result.groups.length,2);
  for(const group of result.groups){
    const isNight=group.wave==='WAVE1';
    assert.equal(group.start,isNight?'2026-12-26':'2026-12-27');
    assert.deepEqual(Array.from(group.rows,r=>r.date),isNight?['2026-12-26','2027-01-01']:['2026-12-27','2027-01-02']);
    for(const r of group.rows){
      assert.equal(r.wave,group.wave);
      assert.equal(metaUploadDateForScheduleDate(r.date,r.wave),r.metaDate);
    }
  }
 }
});

test('missing info IDs, optionally unnamed, and blank IDs are reported without suppressing registered assignments',()=>{
 const {readMetaGrid,state,planCampImport}=uploadFixture();
 const night=uploadLine('2027-01-03','Alice','a','101B');
 const unknown=uploadLine('2027-01-03','New','missing','101A');
 const unnamed=uploadLine('2027-01-03','','missing2','','테스트2','WAVE2');
 const blank=uploadLine('2027-01-03','Blank','','102C');
 const day=uploadLine('2027-01-03','Bob','b','101A','M_테스트1','WAVE2');
 const result=readMetaGrid([uploadHeader,unknown,night,unnamed,day,blank],false,state.accountById);
 assert.deepEqual(Array.from(result.skipped,r=>[r.line,r.id,r.name]),[[2,'missing','New'],[4,'missing2',''],[6,'','Blank']]);
 assert.deepEqual(Array.from(result.groups,g=>g.rows.length),[1,1]);
 assert.equal(result.rows.length,2);
 state.schedules=[{schedule_date:'2027-01-02',route_label:'101A',driver_coupang_id:'a',driver_display_name:'Alice'}];
 const plan=planCampImport(result.rows,result.skipped);
 assert.deepEqual(Array.from(plan.changes,c=>c.record.route_label),['101B']);
 assert.equal(plan.changes[0].record.driver_coupang_id,'a');
 assert.equal(state.dirty.size,0);
 const empty=readMetaGrid([uploadHeader,unknown,unnamed,blank],false,state.accountById);
 assert.equal(empty.groups.length,0);
 assert.equal(empty.skipped.length,3);
});

test('omission preview combines repeated IDs by name, keeps row numbers and shows missing names safely',()=>{
 const {importOmissionList}=build(['importOmissionList','keyOf','compact'],{clean});
 const list=importOmissionList([
   {line:190,id:'ABC',name:'Alice'},{line:4,id:'xyz',name:''},{line:3,id:'abc',name:'Alice'},
   {line:191,id:'abc',name:'Bob'},{line:5,id:'',name:'Eve'}
 ]);
 assert.deepEqual(Array.from(list,p=>[p.id,p.name,...p.lines]),[
   ['abc','Alice',3,190],['xyz','',4],['','Eve',5],['abc','Bob',191]
 ]);
});

test('a driver missing from the refreshed roster cannot trigger an assignment or a release',()=>{
 const {state,parse,planCampImport}=uploadFixture();
 const {rows}=parse(uploadLine('2027-01-03','Ghost','gone',''),uploadLine('2027-01-03','Alice','a','101A'));
 state.schedules=[{schedule_date:'2027-01-02',route_label:'101B',driver_coupang_id:'gone',driver_display_name:'Ghost'}];
 const plan=planCampImport(rows);
 assert.deepEqual(Array.from(plan.skipped,r=>r.id),['gone']);
 assert.deepEqual(Array.from(plan.changes,c=>c.record.route_label),['101A']);
});
