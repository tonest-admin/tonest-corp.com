import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html=readFileSync(new URL('../public/realtime',import.meta.url),'utf8');
const script=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
  .map(m=>m[1]).join('\n').replace('boot();','globalThis.ui={S,buildCamps,renderAll,roundTimeline,toModel};');
function dashboard(){
  const elements=new Map();
  function el(id){
    if(!elements.has(id))elements.set(id,{
      before(node){this.previousElementSibling=node;},
      after(){this.previousElementSibling=null;},
    });
    return elements.get(id);
  }
  const env={document:{getElementById:el},localStorage:{getItem:()=>null}};
  vm.runInNewContext(script,env);
  const {S,buildCamps,renderAll}=env.ui;
  const day={wave:'WAVE2',camp_name:'M안성1',camp_code:'CL12',delivery_scanned:5,
    round1_scan_started_at:'2026-12-23T00:30Z',round1_delivery_started_at:'2026-12-23T10:10'};
  S.rows=[
    {...day,driver_name:'가람',actual_routes:['913A02'],delivery_total:20},
    {...day,actual_routes:['914C01'],delivery_total:30},
    {...day,wave:'WAVE1',camp_name:'김포1',camp_code:'CL09',coupang_id:'test-id',delivery_total:60},
  ];
  S.camps=buildCamps();
  return {...env.ui,el,day,renderAll};
}
test('search groups only matching drivers, including anonymous subroutes, and updates totals',()=>{
  const {S,renderAll,el}=dashboard();
  for(const [q,count,total] of [['가람',1,20],['914c',1,30],['TEST-ID',1,60],['cl12',2,50],['M_안성1, 김포1',3,110],['없음X',0,0],['',3,110]]){
    S.campFilter=q;
    assert.equal(renderAll(),!!q);
    assert.equal(el('attendanceCount').textContent,String(count));
    assert.equal(el('deliveryTotal').textContent,String(total));
    assert.equal(el('campSection').previousElementSibling===el('driverSection'),!!q);
    assert.equal(el('driverClearSelectionBtn').hidden,!q);
  }
});
test('camp selection moves drivers first, preserves the other camp cards and survives refresh',()=>{
  const {S,renderAll,buildCamps,el}=dashboard();
  S.selected.add('M안성1|WAVE2');
  assert.equal(renderAll(),true);
  assert.equal(el('attendanceCount').textContent,'2');
  assert.equal((el('campBody').innerHTML.match(/data-key=/g)||[]).length,2);
  S.camps=buildCamps();
  renderAll();
  assert.equal(el('deliveryTotal').textContent,'50');
  S.selected.add('김포1|WAVE1');
  renderAll();
  assert.equal(el('deliveryTotal').textContent,'110');
  S.selected.clear();
  assert.equal(renderAll(),false);
});
test('round track uses KST and only marks verified final rounds complete',()=>{
  const {toModel,roundTimeline,day}=dashboard();
  const row={...day,current_round:2,round2_scan_started_at:'2026-12-23T14:09',
    round2_delivery_started_at:'2026-12-23T15:10',work_completed_at:'2026-12-23T17:00'};
  const dayTrack=roundTimeline(toModel(row));
  assert.match(dayTrack,/--steps:5/);
  assert.match(dayTrack,/09:30[\s\S]*10:10[\s\S]*14:09[\s\S]*15:10[\s\S]*17:00/);
  const night={...row,wave:'WAVE1'};
  const early=roundTimeline(toModel(night));
  assert.match(early,/--steps:7/);
  assert.doesNotMatch(early,/17:00|done final/);
  const final=roundTimeline(toModel({...night,current_round:3,round3_scan_started_at:'2026-12-23T23:25',
    round3_delivery_started_at:'2026-12-23T15:07Z',work_completed_at:'2026-12-23T17:30Z'}));
  assert.match(final,/23:25[\s\S]*00:07[\s\S]*done final[\s\S]*02:30/);
});
