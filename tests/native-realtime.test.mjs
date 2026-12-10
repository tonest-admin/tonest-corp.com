import test from "node:test";
import assert from "node:assert/strict";
import {loadNativeRealtime} from "../workers/route-info/native-realtime.js";

test("night three-round completion and aggregated batches",async()=>{
  const now=new Date(Date.now()+9*3600000);
  const day=new Date(now.getTime()-(now.getUTCHours()<12?86400000:0)).toISOString().slice(0,10);
  const stamp=new Date().toISOString();
  const result=await loadNativeRealtime(async(table)=>{
    if(table==="meta_realtime_batch")return [{id:"agg",wave:"WAVE1",camp_code:"__ALL__",schedule_date:day,status:"collecting",worker_count:1,last_polled_at:stamp},{id:"old",wave:"WAVE1",camp_code:"A",schedule_date:day,status:"collecting",worker_count:1}];
    if(table==="meta_realtime_current")return [{id:1,batch_id:"agg",wave:"WAVE1",schedule_date:day,camp_name:"fixture",driver_pk:1,driver_name:"fixture",meta_worker_key:"a",current_round:2,round2_delivery_started_at:stamp,work_completed_at:stamp,all_completed_at:stamp,last_seen_at:stamp,delivery_completed:10}];
    return [];
  });
  assert.equal(result.batches.length,1);
  assert.equal(result.rows.length,1);
  assert.equal(result.rows[0].expected_rounds,3);
  assert.equal(result.rows[0].work_completed_at,null);
});
