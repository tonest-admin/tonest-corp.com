import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../workers/route-info/entry.js";

const A="10000000-0000-4000-8000-000000000001",B="20000000-0000-4000-8000-000000000002";
const origin="https://tonest-corp.com";
const base={camp:"테스트",code:"123A"};
const route={...base,id:57,full_code:"123A",vendor_1w_id:A,vendor_2w_id:B,
  vendor_id:"owner",vendor_name_1w:"동일상호",vendor_name_2w:"동일상호",route_memo:"private"};
function fixture(t,{role="team_leader",stored=[],lookup=route,write=null}={}){
  const calls=[],local=[];
  const env={SUPABASE_URL:"https://db.test",SUPABASE_SERVICE_ROLE_KEY:"fake",TONEST_VENDOR_ID:A,
    MAP_API:{fetch:async req=>{
      const url=new URL(req.url),body=req.body?await req.json():null;
      calls.push({path:url.pathname,params:url.searchParams,method:req.method,body});
      assert.equal(req.headers.has("Authorization"),false);
      if(url.pathname==="/api/v1/vendors/quick-search")return Response.json({rows:[
        {id:A,name:"동일상호",business_number:"1",memo:"hidden"},{id:B,name:"동일상호",business_number:"1"}
      ]});
      if(req.method==="GET")return Response.json({rows:[lookup]});
      if(write)return write(body);
      if(url.pathname==="/api/v1/route-master")return Response.json({result:{...body,vendor_1w_id:B,ok:true}});
      return Response.json({row:{...route,...body}});
    }}};
  t.mock.method(globalThis,"fetch",async (url,opts)=>{
    const u=new URL(url);
    assert.equal(u.hostname,"db.test");
    if(u.pathname==="/auth/v1/user")return Response.json({id:"account"});
    if(u.pathname==="/rest/v1/profiles")return Response.json([{role,status:"active"}]);
    assert.equal(u.pathname,"/rest/v1/tonest_route_info");
    if(opts.method==="GET"){
      return Response.json(stored.filter(row=>["id","camp","route_code","wave","maroowell_subsubroute_id"].every(k=>
        !u.searchParams.has(k)||u.searchParams.get(k)==="eq."+row[k])));
    }
    const patch=JSON.parse(opts.body);
    local.push({method:opts.method,patch});
    return Response.json([{id:20,...patch}]);
  });
  const send=async (path,method="GET",body)=>{
    const req=new Request("https://route-info.test"+path,{method,headers:{Origin:origin,Authorization:"Bearer app"},
      body:body?JSON.stringify(body):undefined});
    const res=await worker.fetch(req,env);
    return {status:res.status,...await res.json()};
  };
  return {env,calls,local,send};
}

test("team leaders can distinguish matching vendor names and numbers by their IDs",async t=>{
  const {send,calls}=fixture(t);
  const vendors=await send("/map/vendors?q=동일상호&include_details=1");
  assert.equal(vendors.status,200);
  assert.deepEqual(vendors.rows.map(r=>r.id),[A,B]);
  assert.equal(vendors.rows[0].memo,undefined);
  assert.equal(calls[0].params.has("include_details"),false);
  const {rows}=await send("/map/routes?camp=테스트&code=123A&mode=exact");
  assert.equal(calls[1].path,"/api/v1/subsubroutes");
  assert.equal(calls[1].params.get("mode"),"exact");
  assert.equal(rows[0].vendor_1w_id,A);
  assert.equal(rows[0].vendor_2w_id,B);
  assert.equal(rows[0].route_memo,undefined);
  assert.equal(rows[0].vendor_id,undefined);
});
test("only selected waves are written, null unlinks and polygon edits omit both",async t=>{
  const {send,calls}=fixture(t);
  for(const [method,patch] of [["POST",{vendor_2w_id:A}],["PATCH",{vendor_1w_id:B}],
      ["PATCH",{vendor_2w_id:null}],["PATCH",{vendor_1w_id:null,vendor_2w_id:A}],["PATCH",{polygon_wgs84:null}]]){
    const suffix=method==="PATCH"?"/57":"";
    const r=await send("/map/routes"+suffix,method,{...base,...patch});
    assert.equal(r.status,200,JSON.stringify(r));
    assert.equal(calls.at(-1).path,"/api/v1/subsubroutes"+suffix);
    assert.deepEqual(calls.at(-1).body,{...base,...patch});
    assert.equal(r.row.vendor_1w_id,Object.hasOwn(patch,"vendor_1w_id")?patch.vendor_1w_id:A);
  }
});
test("legacy number, name, owner, malformed UUID and conflicting route ID never pass the map boundary",async t=>{
  const {send,calls}=fixture(t);
  for(const patch of [{vendor_business_number_1w:"123"},{vendor_name_1w:"동일상호"},{vendor_id:A},
      {id:12},{vendor_1w_id:""},{vendor_2w_id:123},{vendor_1w_id:"123"},{is_active:false}]){
    assert.equal((await send("/map/routes/57","PATCH",{...base,...patch})).status,400);
  }
  assert.equal(calls.length,0);
});
test("no authenticated driver access to vendor search, map write or sync",async t=>{
  const {send,calls}=fixture(t,{role:"driver"});
  for(const [path,method] of [["/map/vendors?q=A","GET"],["/map/routes?camp=X","GET"],
    ["/map/routes","POST"],["/map/routes/57","PATCH"],["/from-map","POST"]]){
    assert.equal((await send(path,method)).status,403);
  }
  assert.equal(calls.length,0);
});
test("mismatched response or missing ID cannot yield false success",async t=>{
  const {send,local}=fixture(t,{write:()=>Response.json({row:route})});
  const r=await send("/map/routes/57","PATCH",{...base,vendor_2w_id:A});
  assert.equal(r.status,502);
  assert.deepEqual(local,[]);
});
test("partner rejects an unknown UUID without retrying by number",async t=>{
  const {send,calls}=fixture(t,{write:()=>Response.json({error:"invalid route vendor"},{status:409})});
  assert.equal((await send("/map/routes/57","PATCH",{...base,vendor_1w_id:B})).status,409);
  assert.equal(calls.length,1);
});
test("map import rechecks the night FK on the server and ignores names, owner and client claims",async t=>{
  const {send,local}=fixture(t,{lookup:{...route,vendor_name_1w:"주식회사 투네스트",vendor_1w_id:B,vendor_2w_id:A}});
  const r=await send("/from-map","POST",{...base,source:route});
  assert.equal(r.skipped,true);
  assert.deepEqual(local,[]);
});
test("map import recognizes the tenant after a name change using the verified FK",async t=>{
  const {send,local}=fixture(t);
  const r=await send("/from-map","POST",{...base,source:{id:57,vendor_1w_id:B}});
  assert.equal(r.created,true);
  assert.equal(local[0].patch.maroowell_subsubroute_id,57);
  assert.equal(local[0].patch.wave,"WAVE1");
  assert.equal(Object.hasOwn(local[0].patch,"id"),false);
});
test("map import respects existing local day row, private fields and independently assigned ID",async t=>{
  const {send,local}=fixture(t,{lookup:{...route,vendor_2w_id:A},stored:[{...base,id:20,
    route_code:base.code,maroowell_subsubroute_id:57,wave:"WAVE2",rates:{},tonest_memo:"preserve"}]});
  await send("/from-map","POST",{source:route});
  assert.equal(local.length,1);
  assert.equal(local[0].method,"PATCH");
  for(const k of ["wave","rates","tonest_memo","route_details","id"])assert.equal(Object.hasOwn(local[0].patch,k),false);
});
test("manual route linking uses only the configured vendor PK on the correct wave",async t=>{
  const {send,calls}=fixture(t,{stored:[{...base,route_code:base.code,wave:"WAVE1",id:20,is_active:true},
    {...base,code:"123B",route_code:"123B",wave:"WAVE2",id:21,is_active:true,maroowell_subsubroute_id:57}]});
  for(const [id,key,other,path] of [[20,"vendor_1w_id","vendor_2w_id","subsubroutes"],[21,"vendor_2w_id","vendor_1w_id","route-master"]]){
    const result=await send("/routes/"+id+"/sync","POST");
    assert.equal(result.status,200,JSON.stringify(result));
    const call=calls.at(-1);
    assert.equal(call.path,"/api/v1/"+path);
    assert.equal(call.body[key],A);
    assert.ok(!Object.hasOwn(call.body,other));
    assert.ok(!JSON.stringify(call.body).includes("business_number"));
  }
});

test("a vendor-only PATCH never sends stale geometry, camp, code or location fields",async t=>{
  const {send,calls}=fixture(t);
  assert.equal((await send("/map/routes/57","PATCH",{vendor_1w_id:null})).status,200);
  assert.deepEqual(calls[0].body,{vendor_1w_id:null});
  assert.equal((await send("/map/routes/57","PATCH",{polygon_wgs84:[[[0,0]]]})).status,400);
  assert.equal(calls.length,1);
});
test("a local route without a wave cannot assign the night vendor implicitly",async t=>{
  const {send,calls}=fixture(t,{stored:[{id:20,...base,route_code:base.code,wave:null}]});
  assert.equal((await send("/routes/20/sync","POST")).status,400);
  assert.equal(calls.length,0);
});
test("a second local wave cannot mutate the partner before a unique-link conflict",async t=>{
  const {send,calls,local}=fixture(t,{stored:[
    {id:20,...base,route_code:base.code,wave:"WAVE1",maroowell_subsubroute_id:57},
    {id:21,...base,route_code:base.code,wave:"WAVE2"}]});
  assert.equal((await send("/routes/21/sync","POST")).status,409);
  assert.equal(calls.length,0);
  assert.equal(local.length,0);
});
test("a route from another camp cannot be linked by supplying a stale ID",async t=>{
  const {send,local}=fixture(t);
  assert.equal((await send("/from-map","POST",{source:{...route,camp:"다른캠프"}})).status,404);
  assert.equal(local.length,0);
});
test("linked rows keep unsynced edits when only the vendor is saved",async t=>{
  const {send,local}=fixture(t,{stored:[{id:20,...base,route_code:base.code,wave:"WAVE1",
    maroowell_subsubroute_id:57,maroowell_sync_status:"pending",delivery_location_name:"원본"}]});
  const r=await send("/from-map","POST",{source:{id:57,...base}});
  assert.equal(r.status,200);
  assert.deepEqual(Object.keys(local[0].patch).sort(),["maroowell_subsubroute_id","updated_at"]);
});
