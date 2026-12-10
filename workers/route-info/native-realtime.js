const nameKey=v=>String(v||"").trim().replace(/\s+/g,"").toLowerCase();
const addIso=(date,days)=>{const d=new Date(date+"T00:00:00Z");d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10)};
const kstNow=()=>{const d=new Date(Date.now()+9*3600000);return{date:d.toISOString().slice(0,10),hour:d.getUTCHours()}};
const activeDate=wave=>{const k=kstNow();return wave==="WAVE1"&&k.hour<12?addIso(k.date,-1):k.date};
const parseKst=v=>{if(!v)return null;const s=String(v).trim().replace(" ","T");const d=new Date(/[zZ]|[+-]\d\d:\d\d$/.test(s)?s:s+"+09:00");return Number.isFinite(d.getTime())?d:null};

function batchCurrent(b){return String(b?.schedule_date||"")===activeDate(String(b?.wave||"").toUpperCase())}
function visibleUntil(batch,rows){
  const started=(rows||[]).filter(isStarted);if(started.some(r=>!doneAt(r)))return null;
  const stored=parseKst(batch?.visible_until);if(stored)return stored;
  const done=started.map(r=>parseKst(doneAt(r))).filter(Boolean);if(!done.length)return null;
  const plus=Math.max(...done.map(d=>d.getTime()))+3600000,day=String(batch.schedule_date||'');
  if(batch.wave==='WAVE1')return new Date(Math.min(Date.parse(addIso(day,1)+'T12:00:00+09:00'),plus));
  return new Date(Math.min(Date.parse(addIso(day,1)+'T00:00:00+09:00'),Math.max(Date.parse(day+'T21:00:00+09:00'),plus)));
}
function mergeFresh(rows,fresh){
  const maps=[new Map(),new Map(),new Map(),new Map()];
  const fields=['driver_pk','meta_worker_key','coupang_id','driver_name'];
  for(const r of fresh||[])fields.forEach((f,i)=>{if(r[f]==null||r[f]==='')return;const k=r.batch_id+'|'+stableKey(r[f]);maps[i].set(k,maps[i].has(k)?null:r);});
  return (rows||[]).map(r=>{let f;for(let i=0;i<fields.length;i++){if(r[fields[i]]==null||r[fields[i]]==='')continue;f=maps[i].get(r.batch_id+'|'+stableKey(r[fields[i]]));if(f)break;}if(!f)return r;
    const out={...r};for(const field of ['assigned','scanned','completed','impossible','pdd_miss','total','complete_rate'])out['fresh_delivery_'+field]=f['delivery_'+field]??0;out.fresh_miss=f.fresh_miss||r.fresh_miss;return out;});
}
function infoLookupKey(value){return String(value??"").trim().toLowerCase();}
function infoWaveMatches(infoWave,wave){
  const v=String(infoWave??"").replace(/\s/g,"");
  return !v||v==="주/야"||v==="주야"||v==="WAVE1"&&wave==="WAVE1"||v==="WAVE2"&&wave==="WAVE2"||v==="야간"&&wave==="WAVE1"||v==="주간"&&wave==="WAVE2";
}
function resolveInfoForRealtime(row,directory){
  const key=infoLookupKey(row.coupang_id);
  const pk=row.driver_pk!=null?Number(row.driver_pk):null;
  if(!key&&pk===null)return {person:null,status:"meta_id_missing"};
  const candidates=(directory||[]).filter(d=>
    (pk!==null&&Number(d.pk_id)===pk)||
    (!!key&&infoLookupKey(d.coupang_id)===key)
  );
  if(!candidates.length)return {person:null,status:"info_not_found"};
  let matches=candidates.filter(d=>d.is_resigned!==true);
  if(!matches.length)matches=candidates;
  if(matches.length!==1){
    // Never choose among duplicate accounts solely by a common route.
    const exactCamp=matches.filter(d=>String(d.camp_code||"").trim()===String(row.camp_name||"").trim()&&infoWaveMatches(d.wave,row.wave));
    if(exactCamp.length===1)matches=exactCamp;
    else return {person:null,status:"info_ambiguous"};
  }
  const person=matches[0];
  return {person:person?.person_name?person:null,status:person?.person_name?"info_verified":"info_no_name"};
}
function scheduleVerification(row,person,schedules){
  const items=(schedules||[]).filter(s=>s.is_active!==false
    &&String(s.schedule_date||"")===String(row.schedule_date||"")
    &&String(s.wave||"")===String(row.wave||"")
    &&String(s.camp||"").trim()===String(row.camp_name||"").trim()
    &&String(s.route_label||"")!=="휴무자");
  if(!items.length)return "schedule_unavailable";
  const cid=infoLookupKey(row.coupang_id);
  if(!cid&&!person)return "identity_unavailable";
  const exact=items.filter(s=>person?.pk_id!=null&&s.driver_pk!=null&&Number(s.driver_pk)===Number(person.pk_id)
    ||cid&&infoLookupKey(s.driver_coupang_id)===cid);
  if(!exact.length)return "schedule_mismatch";
  const actual=(row.actual_routes||[]).map(x=>String(x||"").trim().toUpperCase()).filter(Boolean);
  if(!actual.length)return "schedule_identity_only";
  return actual.some(route=>exact.some(s=>{
    const scheduled=String(s.route_label||"").trim().toUpperCase();
    return !!scheduled&&(route===scheduled||route.startsWith(scheduled));
  }))?"schedule_matched":"schedule_route_mismatch";
}
function enrichRealtimeRows(rows,directory,schedules){
  return (rows||[]).map(row=>{
    const info=resolveInfoForRealtime(row,directory);
    return {...row,
      display_info_name:info.person?.person_name||null,
      display_identity_status:info.status,
      display_schedule_status:scheduleVerification(row,info.person,schedules)};
  });
}
const stableKey=v=>String(v??'').trim().toLowerCase();
function doneAt(r){
  const expected=r.wave==='WAVE1'?3:2,round=Number(r.current_round||r.actual_rounds||1);
  return round>=expected&&r['round'+expected+'_delivery_started_at']?(r.work_completed_at||r.all_completed_at||null):null;
}
function isStarted(r){return !!r.scan_started_at||Number(r.delivery_scanned)>0||Number(r.delivery_completed)>0||Number(r.delivery_impossible)>0||Number(r.delivery_pdd_miss)>0;}
// META fallback keys can change when routes are reassigned. Show the
// last successful poll as the live snapshot; retain the one-hour completion
// grace and do not drop data on failed/empty/error polls.
function latestSuccessfulSnapshotRows(rows,batches){
  const byBatch=new Map((batches||[]).map(b=>[b.id,b]));
  return (rows||[]).filter(r=>{
    const b=byBatch.get(r.batch_id);
    if(!b)return true;
    const snapshot=b.last_successful_snapshot_at||(!b.last_error?b.last_polled_at:null);
    if(!snapshot)return true;
    const seen=parseKst(r.last_seen_at),polled=parseKst(snapshot);
    if(!seen||!polled)return true;
    if(seen.getTime()>=polled.getTime()-15000)return true;
    const completed=parseKst(r.work_completed_at);
    return !!completed&&(!!r.driver_pk||!!r.coupang_id)&&Date.now()-completed.getTime()<3600000;
  });
}
function dedupeRows(rows){
  const map=new Map();for(const row of rows){
    const id=row.driver_pk!=null?'pk:'+row.driver_pk:row.coupang_id?'id:'+stableKey(row.coupang_id):'key:'+stableKey(row.meta_worker_key||row.driver_name);
    const key=row.batch_id+'|'+(String(row.meta_worker_key||'').startsWith('camp:')?String(row.camp_code||row.camp_name||'')+'|':'')+id,old=map.get(key);
    if(!old||String(row.last_seen_at||'')>String(old.last_seen_at||'')||String(row.last_seen_at||'')===String(old.last_seen_at||'')&&Number(row.delivery_total)>Number(old.delivery_total))map.set(key,row);
  }return [...map.values()];
}

export async function loadNativeRealtime(read) {
  const dates=[...new Set([activeDate("WAVE1"),activeDate("WAVE2")])];
  const batches0=(await read("meta_realtime_batch","id,schedule_date,meta_work_date,camp_code,camp_name,wave,status,worker_count,last_polled_at,last_successful_snapshot_at,unresolved_identity_count,next_poll_at,last_error,work_completed_at,visible_until,expected_rounds,metrics_status,metrics_close_at,metrics_closed_at,finalized_at,updated_at",{schedule_date:"in.("+dates.join(",")+")",status:"in.(collecting,completion_candidate,overdue,error,paused,finalized)"})).filter(batchCurrent);
  const aggregate=new Set(batches0.filter(b=>b.camp_code==="__ALL__"&&b.last_polled_at&&Number(b.worker_count)>0).map(b=>b.schedule_date+"|"+b.wave));
  const batches=batches0.filter(b=>b.camp_code==="__ALL__"||!aggregate.has(b.schedule_date+"|"+b.wave));
  const ids=batches.map(b=>b.id),activeIds=batches.filter(b=>b.status!=="finalized").map(b=>b.id);
  const byIds=(table,cols,list)=>list.length?read(table,cols,{batch_id:"in.("+list.join(",")+")"}):Promise.resolve([]);
  const base="id,batch_id,schedule_date,meta_worker_key,driver_pk,camp_code,camp_name,wave,coupang_id,driver_name,scheduled_routes,actual_routes,extra_routes,delivery_assigned,delivery_scanned,delivery_completed,delivery_impossible,delivery_pdd_miss,delivery_total,delivery_complete_rate,return_pending,return_collected,return_uncollected,return_uncollected_raw,return_absent_raw,return_total,return_attempt_rate,return_collection_rate,freshbag_pending,freshbag_collected,freshbag_uncollected,freshbag_total,freshbag_attempt_rate,freshbag_collection_rate,scan_started_at,delivery_started_at,round1_delivery_started_at,round2_scan_started_at,round2_delivery_started_at,round3_scan_started_at,round3_delivery_started_at,round3_completed_at,expected_rounds,work_completed_at,all_completed_at,last_seen_at,all_done,dawn_miss,fresh_miss,raw_payload,fresh_delivery_assigned,fresh_delivery_scanned,fresh_delivery_completed,fresh_delivery_impossible,fresh_delivery_pdd_miss,fresh_delivery_total,fresh_delivery_complete_rate";
  const [current,fresh,finals,schedules,directory]=await Promise.all([
    byIds("meta_realtime_current",base+",current_round",activeIds),
    byIds("meta_realtime_fresh_current","id,batch_id,meta_worker_key,driver_pk,coupang_id,driver_name,delivery_assigned,delivery_scanned,delivery_completed,delivery_impossible,delivery_pdd_miss,delivery_total,delivery_complete_rate,fresh_miss",activeIds),
    byIds("meta_realtime_final",base+",current_round:actual_rounds",ids),
    read("tonest_schedule","id,schedule_date,camp,wave,route_label,driver_name,driver_display_name,driver_owner_name,driver_coupang_id,driver_pk,is_active",{schedule_date:"in.("+dates.join(",")+")",is_active:"eq.true"}),
    read("tonest_info","pk_id,person_name,coupang_id,camp_code,wave,is_resigned",{},"pk_id").catch(()=>[])
  ]);
  const present=new Set(current.map(r=>r.batch_id+"|"+r.meta_worker_key));
  const merged=[...mergeFresh(current,fresh),...finals.filter(r=>!present.has(r.batch_id+"|"+r.meta_worker_key))];
  const byBatch=new Map();for(const r of merged){if(!byBatch.has(r.batch_id))byBatch.set(r.batch_id,[]);byBatch.get(r.batch_id).push(r);}
  const visible=batches.filter(b=>{const until=visibleUntil(b,byBatch.get(b.id)||[]);return !until||Date.now()<until.getTime();});
  const idsVisible=new Set(visible.map(b=>b.id));
  const rows=enrichRealtimeRows(dedupeRows(latestSuccessfulSnapshotRows(merged.filter(r=>idsVisible.has(r.batch_id)),visible)),directory,schedules).map(r=>{
    const done=doneAt(r);
    // A two-round legacy completion never becomes an overnight completion.
    return {...r,driver_name:r.display_info_name||r.driver_name,work_completed_at:done,all_completed_at:done,expected_rounds:r.wave==="WAVE1"?3:2};
  });
  return {batches:visible,rows,schedules,last_polled_at:visible.map(b=>b.last_polled_at).filter(Boolean).sort().at(-1)||""};
}
