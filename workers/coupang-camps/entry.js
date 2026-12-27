import { WorkerEntrypoint } from "cloudflare:workers";
const ALLOWED_ORIGINS = new Set([
  "https://tonest-corp.com",
  "https://www.tonest-corp.com"
]);

const READ_ROLES = new Set([
  "super_admin",
  "admin",
  "team_leader",
  "driver"
]);

const WRITE_ROLES = new Set([
  "super_admin",
  "admin",
  "team_leader"
]);

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  return {
    "Access-Control-Allow-Origin":
      ALLOWED_ORIGINS.has(origin) ? origin : "https://tonest-corp.com",
    "Access-Control-Allow-Methods":
      "GET,POST,PATCH,DELETE,OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type,Authorization",
    "Access-Control-Max-Age":"86400",
    "Vary":"Origin"
  };
}

function json(request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers:{
      ...corsHeaders(request),
      "Content-Type":"application/json; charset=utf-8",
      "Cache-Control":"no-store"
    }
  });
}

function text(value) {
  return String(value ?? "").trim();
}

function supabaseUrl(env) {
  return text(env.SUPABASE_URL).replace(/\/+$/,"");
}

function publicKey(env) {
  return text(
    env.SUPABASE_PUBLISHABLE_KEY ||
    env.SUPABASE_ANON_KEY
  );
}

function serviceKey(env) {
  return text(
    env.SUPABASE_SERVICE_ROLE ||
    env.SUPABASE_SECRET_KEY
  );
}

function maroApiKey(env) {
  return text(env.MAROOWELL_API_KEY);
}

function kakaoRestKey(env) {
  return text(env.KAKAO_REST_API_KEY);
}

function maroBase(env) {
  return text(
    env.MAROOWELL_API_BASE ||
    "https://purple-river-0717.brain-0f6.workers.dev"
  ).replace(/\/+$/,"");
}

function bearer(request) {
  const raw = request.headers.get("Authorization") || "";
  const match = raw.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

async function supabaseFetch(env, path, options = {}, useService = false) {
  const base = supabaseUrl(env);
  const key = useService ? serviceKey(env) : publicKey(env);

  if (!base || !key) {
    throw new Error("Supabase 환경변수가 누락되었습니다.");
  }

  const headers = new Headers(options.headers || {});
  headers.set("apikey", key);

  if (useService) {
    headers.set("Authorization", "Bearer " + key);
  }

  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  return fetch(base + path, {
    ...options,
    headers
  });
}

async function sessionUser(request, env) {
  const token = bearer(request);
  if (!token) {
    throw httpError(401, "로그인이 필요합니다.");
  }

  const response = await supabaseFetch(
    env,
    "/auth/v1/user",
    {
      headers:{
        "Authorization":"Bearer " + token
      }
    },
    false
  );

  if (!response.ok) {
    throw httpError(401, "로그인 세션이 만료되었습니다.");
  }

  const user = await response.json().catch(() => null);
  if (!user?.id) {
    throw httpError(401, "로그인 사용자를 확인할 수 없습니다.");
  }

  return user;
}

async function profileFor(env, userId) {
  const response = await supabaseFetch(
    env,
    "/rest/v1/profiles" +
      "?select=user_id,email,display_name,role,status" +
      "&user_id=eq." + encodeURIComponent(userId) +
      "&limit=1",
    {},
    true
  );

  if (!response.ok) {
    throw new Error("TO:NEST 프로필 조회에 실패했습니다.");
  }

  const rows = await response.json().catch(() => []);
  return Array.isArray(rows) ? rows[0] || null : null;
}

async function requireAccess(request, env, write = false) {
  const user = await sessionUser(request, env);
  const profile = await profileFor(env, user.id);

  if (!profile || profile.status !== "active") {
    throw httpError(403, "활성화된 TO:NEST 계정이 필요합니다.");
  }

  const allowed = write
    ? WRITE_ROLES.has(profile.role)
    : READ_ROLES.has(profile.role);

  if (!allowed) {
    throw httpError(
      403,
      write
        ? "캠프 수정 권한이 없습니다."
        : "캠프 조회 권한이 없습니다."
    );
  }

  return { user, profile };
}

async function maroFetch(env, path, options = {}) {
  const key = maroApiKey(env);
  if (!key) {
    throw new Error("MAROOWELL_API_KEY가 설정되지 않았습니다.");
  }

  const headers = new Headers(options.headers || {});
  headers.set("Authorization", "Bearer " + key);

  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  return fetch(maroBase(env) + path, {
    ...options,
    headers
  });
}


function parseCoordinate(value, min, max, label) {
  const n = Number(value);

  if (
    !Number.isFinite(n) ||
    n < min ||
    n > max
  ) {
    throw httpError(
      400,
      `${label} 좌표가 올바르지 않습니다.`
    );
  }

  return n;
}

async function kakaoDirections(
  env,
  originLng,
  originLat,
  destinationLng,
  destinationLat,
  priority
) {
  const key = kakaoRestKey(env);

  if (!key) {
    throw new Error(
      "KAKAO_REST_API_KEY가 설정되지 않았습니다."
    );
  }

  const params =
    new URLSearchParams({
      origin:
        `${originLng},${originLat}`,
      destination:
        `${destinationLng},${destinationLat}`,
      priority,
      summary:"true"
    });

  const response =
    await fetch(
      "https://apis-navi.kakaomobility.com/v1/directions?" +
      params.toString(),
      {
        method:"GET",
        headers:{
          "Authorization":
            "KakaoAK " + key,
          "Content-Type":
            "application/json"
        }
      }
    );

  const payload =
    await response
      .json()
      .catch(() => ({}));

  if (!response.ok) {
    throw httpError(
      response.status,
      payload?.msg ||
      payload?.message ||
      payload?.error ||
      `카카오 길찾기 HTTP ${response.status}`
    );
  }

  const summary =
    payload?.routes?.[0]?.summary;

  if (!summary) {
    throw httpError(
      502,
      "카카오 길찾기 응답에 경로 요약이 없습니다."
    );
  }

  return {
    distance:
      Number(summary.distance || 0),
    duration:
      Number(summary.duration || 0)
  };
}

async function handleDirections(
  request,
  env,
  url
) {
  await requireAccess(
    request,
    env,
    false
  );

  const originLng =
    parseCoordinate(
      url.searchParams.get(
        "origin_lng"
      ),
      -180,
      180,
      "출발지 경도"
    );

  const originLat =
    parseCoordinate(
      url.searchParams.get(
        "origin_lat"
      ),
      -90,
      90,
      "출발지 위도"
    );

  const destinationLng =
    parseCoordinate(
      url.searchParams.get(
        "destination_lng"
      ),
      -180,
      180,
      "도착지 경도"
    );

  const destinationLat =
    parseCoordinate(
      url.searchParams.get(
        "destination_lat"
      ),
      -90,
      90,
      "도착지 위도"
    );

  const [
    shortestDistance,
    fastestTime
  ] =
    await Promise.all([
      kakaoDirections(
        env,
        originLng,
        originLat,
        destinationLng,
        destinationLat,
        "DISTANCE"
      ),
      kakaoDirections(
        env,
        originLng,
        originLat,
        destinationLng,
        destinationLat,
        "TIME"
      )
    ]);

  return json(
    request,
    {
      ok:true,
      shortestDistance,
      fastestTime,
      queriedAt:
        new Date().toISOString()
    }
  );
}

async function proxyJson(request, env, targetPath, options = {}) {
  const response = await maroFetch(env, targetPath, options);
  const body = await response.text();

  return new Response(body, {
    status:response.status,
    headers:{
      ...corsHeaders(request),
      "Content-Type":
        response.headers.get("Content-Type") ||
        "application/json; charset=utf-8",
      "Cache-Control":"no-store"
    }
  });
}



async function verifyMirrorWebhook(request,env) {
  const raw=request.headers.get("X-Mirror-Token")||"";
  if(!/^[0-9a-f]{64}$/.test(raw)) throw httpError(403,"Unauthorized mirror event");
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(raw));
  const value=Array.from(new Uint8Array(digest)).map(x=>x.toString(16).padStart(2,"0")).join("");
  const response=await supabaseFetch(env,
    "/rest/v1/camps_mirror_webhook_auth?select=token_sha256&id=eq.1&limit=1",{},true);
  if(!response.ok) throw new Error("mirror auth unavailable");
  const rows=await response.json();
  const known=rows?.[0]?.token_sha256||"";
  if(known.length!==value.length) throw httpError(403,"Unauthorized mirror event");
  // Bytewise comparison without short-circuit differences.
  let mismatch=0;
  for(let i=0;i<known.length;i++) mismatch |= known.charCodeAt(i)^value.charCodeAt(i);
  if(mismatch!==0) throw httpError(403,"Unauthorized mirror event");
}
async function handleMirrorWebhook(request,env) {
  await verifyMirrorWebhook(request,env);
  const raw=await request.text();
  if(raw.length>35000) throw httpError(413,"Mirror event too large");
  const event=JSON.parse(raw);
  if(event?.event==="PING") return json(request,{ok:true,mirror:"connected"});
  if(event?.event==="SYNC") return json(request,{ok:true,result:await syncTonestCamps(env)});
  const table=event?.table;
  if(!["camps","subsubroutes"].includes(table) ||
     !["INSERT","UPDATE","DELETE"].includes(event?.event)) throw httpError(400,"Invalid event");
  const record=event.record;
  if(!record||!Number.isSafeInteger(Number(record.id))||Number(record.id)<1)
    throw httpError(400,"Invalid source row");
  const target=table==="camps"?"camps_mirror":"subsubroutes_mirror";
  const id=Number(record.id);
  if(event.event==="DELETE") {
    const response=await supabaseFetch(env,
      "/rest/v1/"+target+"?source_id=eq."+id,{method:"DELETE"},true);
    if(!response.ok) throw new Error("Mirror removal HTTP "+response.status);
  }else{
    const mapped=table==="camps"
      ? asCampRow(record,await fingerprint(record))
      : asRouteRow(record,await fingerprint(record));
    await mirrorFetch(env,target,{method:"POST",query:"?on_conflict=source_id",
      headers:{"Content-Type":"application/json","Prefer":"resolution=merge-duplicates,return=minimal"},
      body:JSON.stringify([mapped])});
  }
  return json(request,{ok:true,table,event:event.event,id});
}

async function sourceDirectory(env, path) {
  const res = await maroFetch(env,path);
  if(!res.ok) throw new Error("Marowell source API HTTP " + res.status);
  const raw = await res.json();
  const rows = Array.isArray(raw) ? raw : raw.rows || raw.data || raw.items;
  if(!Array.isArray(rows) || rows.length === 0 || rows.length >= 1000)
    throw new Error("Refusing partial/empty source snapshot " + path);
  return rows;
}
async function mirrorFetch(env,table,options={}) {
  const result = await supabaseFetch(env,"/rest/v1/"+table+(options.query||""),{
    method:options.method||"GET",
    headers:options.headers||{},
    body:options.body
  },true);
  if(!result.ok) throw new Error("TO:NEST "+table+" HTTP "+result.status+" "+(await result.text()).slice(0,120));
  if(options.method==="POST") return null;
  return result.json();
}
async function fingerprint(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hashed = await crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(hashed)).map(b=>b.toString(16).padStart(2,"0")).join("");
}
async function syncMirrorTable(env,table,endpoint,makeRow) {
  const source = await sourceDirectory(env,endpoint);
  const existing = await mirrorFetch(env,table,{query:"?select=source_id,row_hash&limit=2000"});
  const hashes = new Map(existing.map(r=>[Number(r.source_id),r.row_hash]));
  const changed=[];
  for(const row of source){
    const id=Number(row.id);
    if(!Number.isSafeInteger(id)||id<1) throw new Error("Invalid mirror row ID");
    const hash=await fingerprint(row);
    if(hashes.get(id)!==hash) changed.push(makeRow(row,hash));
  }
  for(let i=0;i<changed.length;i+=75)
    await mirrorFetch(env,table,{
      method:"POST",query:"?on_conflict=source_id",
      headers:{"Content-Type":"application/json","Prefer":"resolution=merge-duplicates,return=minimal"},
      body:JSON.stringify(changed.slice(i,i+75))
    });
  // The complete source list is bounded below 1,000. Reconcile deletions only
  // when the change is small, otherwise protect against a truncated API response.
  const sourceIds=new Set(source.map(x=>Number(x.id)));
  const missing=[...hashes.keys()].filter(id=>!sourceIds.has(id));
  if(missing.length>0) {
    if(missing.length>Math.max(15,Math.ceil(hashes.size*0.10)) ||
       source.length<Math.floor(hashes.size*0.90)) {
      throw new Error("Refusing unexpectedly large mirror deletion: "+missing.length);
    }
    for(let i=0;i<missing.length;i+=60) {
      const ids=missing.slice(i,i+60).join(",");
      const res=await supabaseFetch(env,
        "/rest/v1/"+table+"?source_id=in.("+ids+")",
        {method:"DELETE"},true);
      if(!res.ok) throw new Error("Mirror prune failed HTTP "+res.status);
    }
  }
  // POST/DELETE accepted by PostgREST is not sufficient: verify the app-facing
  // mirror against the complete source snapshot before reporting success.
  const confirmed=await mirrorFetch(env,table,{query:"?select=source_id,row_hash&limit=2000"});
  const confirmedHashes=new Map(confirmed.map(r=>[Number(r.source_id),r.row_hash]));
  if(confirmedHashes.size!==source.length) {
    throw new Error("Mirror verification count mismatch for "+table);
  }
  for(const row of source) {
    const id=Number(row.id);
    if(confirmedHashes.get(id)!==await fingerprint(row)) {
      throw new Error("Mirror verification hash mismatch for "+table+" ID "+id);
    }
  }
  return {total:source.length,changed:changed.length,deleted:missing.length,verified:true};
}
function asCampRow(r,h) {
  const fields=["mb_camp","code","camp_type","address","region","area",
  "latitude","longitude","parent_camp_id","receiving_sh_id","numbering_url","description"];
  const row={source_id:Number(r.id),camp:String(r.camp||""),source_updated_at:r.updated_at||null,
    source_payload:r,row_hash:h};
  for(const field of fields) row[field]=r[field]??null;
  return row;
}
function asRouteRow(r,h){
  return {source_id:Number(r.id),camp:r.camp??null,code:String(r.code||""),
    full_code:r.full_code??null,delivery_location_name:r.delivery_location_name??null,
    delivery_location_address:r.delivery_location_address??null,
    is_active:r.is_active!==false,source_updated_at:r.updated_at??null,row_hash:h};
}
async function syncTonestCamps(env){
  const start=new Date().toISOString();
  let camp=null, route=null, error="";
  try{
    camp=await syncMirrorTable(env,"camps_mirror","/api/v1/camps?limit=1000",asCampRow);
    // Source API for subsubroutes requires a camp filter; the database
    // trigger mirrors single-route INSERT/UPDATE/DELETE events immediately.
    // A single hourly camps GET is the complete bounded reconciliation.
    route={total:null,changed:0,mode:"source-triggers"};
  }catch(e){error="Camps mirror: "+String(e?.message||e);}
  const status=error?"failed":"success";
  try{
    await mirrorFetch(env,"camps_sync_runs",{
      method:"POST",headers:{"Content-Type":"application/json","Prefer":"return=minimal"},
      body:JSON.stringify({started_at:start,finished_at:new Date().toISOString(),
        status,total_rows:camp?.total||0,changed_rows:(camp?.changed||0)+(route?.changed||0),
        deleted_rows:(camp?.deleted||0)+(route?.deleted||0),error_message:error||null})
    });
  }catch(e){console.error("camp sync audit failed",e);}
  if(!camp) throw new Error(error);
  return {status,camps:camp,subsubroutes:route,warning:error};
}
const nativeKey=value=>text(value).toUpperCase().replace(/[^0-9A-Z가-힣]/g,"");
const nativeLocation=value=>nativeKey(value).replace(/MOBILE|CAMP/g,"").replace(/MB$/,"");
async function nativeArrival(request,env,url){
  await requireAccess(request,env,false);
  const camp=text(url.searchParams.get("camp")),wave=text(url.searchParams.get("wave"));
  const codes=[...new Set(text(url.searchParams.get("routes")).split(",").map(nativeKey).filter(Boolean))];
  if(!camp||camp.length>80||!["WAVE1","WAVE2"].includes(wave)||!codes.length||codes.length>50||codes.some(x=>x.length>32))throw httpError(400,"입차 캠프와 라우트를 확인해주세요.");
  const p=new URLSearchParams({select:"camp,route_code,wave,arrival_camp_id,delivery_location_name,delivery_location_address",camp:"eq."+camp,is_active:"eq.true",limit:"1000"});
  const catalog=await mirrorFetch(env,"tonest_route_info",{query:"?"+p});
  const campRows=await mirrorFetch(env,"camps_mirror",{query:"?select=source_payload&limit=1000"});
  const relevant=campRows.map(r=>r.source_payload).filter(r=>r&&nativeKey(r.camp)===nativeKey(camp));
  const found=new Map(),missing=[];
  for(const route of codes){
    const matches=catalog.filter(row=>{
      const key=nativeKey(row.route_code);
      return key&&(route===key||route.startsWith(key)||key.startsWith(route))&&(!row.wave||row.wave===wave);
    });
    const exact=matches.filter(row=>nativeKey(row.route_code)===route);
    const candidates=exact.length?exact:matches;
    if(!candidates.length){missing.push(route);continue;}
    for(const row of candidates){
      const selectedId=Number(row.arrival_camp_id)||0;
      const location=nativeLocation(row.delivery_location_name);
      const options=selectedId?relevant.filter(item=>Number(item.id)===selectedId):location?relevant.filter(item=>nativeLocation(item.mb_camp)===location):relevant.filter(item=>!text(item.mb_camp)||nativeKey(item.mb_camp)==="본캠프");
      if(options.length!==1){missing.push(route);continue;}
      const item=options[0],id=Number(item.id);
      if(!Number.isSafeInteger(id)||id<=0){missing.push(route);continue;}
      const entry=found.get(id)||{id,camp:text(item.camp),mb_camp:text(item.mb_camp),code:text(item.code),address:text(item.address),latitude:item.latitude,longitude:item.longitude,routes:[]};
      if(!entry.routes.includes(route))entry.routes.push(route);
      found.set(id,entry);
    }
  }
  if(missing.length)throw httpError(422,"입차지가 미등록이거나 모호한 라우트: "+[...new Set(missing)].join(", "));
  const rows=[...found.values()];
  if(url.searchParams.get("geocode")==="1"){
    for(const row of rows){
      const lat=Number(row.latitude),lon=Number(row.longitude);
      if(row.latitude!=null&&row.longitude!=null&&lat>=33&&lat<=39&&lon>=124&&lon<=132)continue;
      row.latitude=null;row.longitude=null;
      if(!row.address||!kakaoRestKey(env))continue;
      const geo=new URL("https://dapi.kakao.com/v2/local/search/address.json");
      geo.searchParams.set("query",row.address);
      try{
        const res=await fetch(geo,{headers:{Authorization:"KakaoAK "+kakaoRestKey(env)},redirect:"error",signal:AbortSignal.timeout(10000)});
        if(!res.ok)continue;
        const docs=(await res.json()).documents||[];
        const exact=docs.filter(d=>[d.address_name,d.road_address?.address_name,d.address?.address_name].some(a=>nativeKey(a)===nativeKey(row.address)));
        const match=exact.length===1?exact[0]:docs.length===1?docs[0]:null;
        const y=Number(match?.y),x=Number(match?.x);
        if(Number.isFinite(y)&&Number.isFinite(x)&&y>=33&&y<=39&&x>=124&&x<=132){row.latitude=y;row.longitude=x;}
      }catch(_){}
    }
  }
  return json(request,{rows});
}

async function nativeRouteBuildings(request,env,url){
  const {profile}=await requireAccess(request,env,false);
  const routeId=Number(url.searchParams.get("route_id")),offset=Number(url.searchParams.get("offset")||0),limit=Number(url.searchParams.get("limit")||200);
  if(!Number.isSafeInteger(routeId)||routeId<=0||!Number.isSafeInteger(offset)||offset<0||offset>16000||!Number.isSafeInteger(limit)||limit<1||limit>200)throw httpError(400,"Invalid building query");
  const global=url.searchParams.get("global")==="1";
  if(global&&!WRITE_ROLES.has(profile.role))throw httpError(403,"팀장 이상 전용 기능입니다.");
  if(!global){
    const p=new URLSearchParams({select:"id",maroowell_subsubroute_id:"eq."+routeId,is_active:"eq.true",limit:"1"});
    const rows=await mirrorFetch(env,"tonest_route_info",{query:"?"+p});
    if(!rows.length)throw httpError(403,"투네스트 등록 라우트만 조회할 수 있습니다.");
  }
  const key=maroApiKey(env);
  if(!key)throw httpError(503,"건물 API 설정이 없습니다.");
  const target=maroBase(env)+"/api/v1/buildings/route?route_id="+routeId+"&offset="+offset+"&limit="+limit;
  const res=await fetch(target,{headers:{"X-API-Key":key},redirect:"manual",signal:AbortSignal.timeout(45000)});
  if(res.status>=300&&res.status<400)throw httpError(502,"건물 API 이동 응답");
  return new Response(await res.text(),{status:res.status,headers:{...corsHeaders(request),"Content-Type":"application/json","Cache-Control":"no-store"}});
}

async function localCamps(request,env,url){
  // Both app clients use a native HTTP GET with no Origin. This only selects
  // the read projection. Authorization remains requireAccess for both paths.
  const records=request.headers.has("Origin")
    ? await mirrorFetch(env,"camps_mirror",{
        query:"?select=source_payload&order=source_updated_at.desc.nullslast,source_id.desc&limit=1000"
      })
    : await mirrorFetch(env,"rpc/tn_numbering_camp_payloads",{query:"?limit=1000"});
  const q=text(url.searchParams.get("q")).toLowerCase();
  const camp=text(url.searchParams.get("camp")).toLowerCase();
  const mb=text(url.searchParams.get("mb_camp")||url.searchParams.get("ormb_camp")||url.searchParams.get("orbm_camp")).toLowerCase();
  const limit=Math.max(1,Math.min(1000,Number(url.searchParams.get("limit"))||500));
  const rows=records.map(r=>r.source_payload).filter(r=>{
    const a=String(r.camp||"").trim().toLowerCase(),b=String(r.mb_camp||"").trim().toLowerCase();
    return (!q||a.includes(q)||b.includes(q))&&(!camp||a===camp)&&(!mb||b===mb);
  }).slice(0,limit);
  return json(request,{rows,source:"tonest-mirror"});
}
// Never acknowledge a web write until the app-facing mirror is verified.
// Source writes cannot be rolled back here (the upstream batch is not atomic).
// Report partial success explicitly so clients never replay inserts/deletes.
async function finishCampWrite(request,env,response) {
  if(!response.ok) {
    // A failed upstream batch can still have partially committed writes.
    // Reconcile those in the foreground as best effort, without hiding
    // the original API failure or misreporting it as a clean success.
    try { await syncTonestCamps(env); }
    catch(e) { console.error("Camp mirror after upstream error",e); }
    return response;
  }
  const source=await response.clone().json().catch(()=>({}));
  try {
    const mirror=await syncTonestCamps(env);
    if(mirror.status!=="success"||mirror.camps?.verified!==true)
      throw new Error("Mirror verification incomplete");
    return json(request,{...source,ok:true,mirrorSynced:true,mirror},response.status);
  } catch(e) {
    console.error("Camp source saved but mirror sync failed",e);
    return json(request,{
      ok:false,sourceSaved:true,mirrorSynced:false,
      message:"원본 캠프 저장은 완료됐으나 앱용 복제 DB 반영 확인에 실패했습니다. 원본 저장을 다시 실행하지 말고 동기화 재시도를 사용하세요.",
      syncError:String(e?.message||e)
    },502);
  }
}

export default {
  async scheduled(_event,env,ctx) {
    ctx.waitUntil(syncTonestCamps(env));
  },
  async fetch(request, env,ctx) {
    try {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/+$/,"") || "/";

      if (request.method === "OPTIONS") {
        return new Response(null, {
          status:204,
          headers:corsHeaders(request)
        });
      }

      if (path === "/health" && request.method === "GET") {
        return json(request, {
          ok:true,
          service:"tonest-coupang-camps",
          maroApiConfigured:!!maroApiKey(env),
          routeVendorApi:"uuid-v1",
          kakaoDirectionsConfigured:!!kakaoRestKey(env),
          time:new Date().toISOString()
        });
      }

      if(path==="/cleansing-history"||path==="/cleansing-history/meta") return await handleTonestCleansingHistory(request,env,url,path);
      if(path.startsWith("/zipcode/")) return await handleTonestZipcode(request,env,url,path);
      if(path==="/mirror-webhook" && request.method==="POST") {
        return handleMirrorWebhook(request,env);
      }

      if (path === "/me" && request.method === "GET") {
        const access = await requireAccess(request, env, false);
        return json(request, {
          ok:true,
          user:{
            id:access.user.id,
            email:access.user.email || ""
          },
          profile:access.profile,
          canEdit:WRITE_ROLES.has(access.profile.role)
        });
      }

      if (
        path === "/directions" &&
        request.method === "GET"
      ) {
        return handleDirections(
          request,
          env,
          url
        );
      }

      if (path === "/sync" && request.method === "POST") {
        const access=await requireAccess(request,env,true);
        if(access.profile.role!=="super_admin") throw httpError(403,"최고관리자만 수동 동기화할 수 있습니다.");
        return json(request,await syncTonestCamps(env));
      }
      if (path === "/camps/reconcile" && request.method === "POST") {
        await requireAccess(request,env,true);
        const mirror=await syncTonestCamps(env);
        if(mirror.status!=="success"||mirror.camps?.verified!==true)
          throw httpError(502,"Mirror verification incomplete");
        return json(request,{ok:true,mirrorSynced:true,mirror});
      }
      if (path === "/native/arrival" && request.method === "GET") return await nativeArrival(request,env,url);
      if (path === "/native/route-buildings" && request.method === "GET") return await nativeRouteBuildings(request,env,url);
      if (path === "/camps" && request.method === "GET") {
        await requireAccess(request,env,false);
        return await localCamps(request,env,url);
      }

      if (path === "/camps" && request.method === "POST") {
        await requireAccess(request, env, true);
        const body = await request.text();

        const response=await proxyJson(
          request,
          env,
          "/api/v1/camps",
          {
            method:"POST",
            body
          }
        );
        return finishCampWrite(request,env,response);
      }

      if (path === "/camps/batch" && request.method === "POST") {
        await requireAccess(request, env, true);
        const body = await request.text();

        const response=await proxyJson(
          request,
          env,
          "/api/v1/camps/batch",
          {
            method:"POST",
            body
          }
        );
        return finishCampWrite(request,env,response);
      }

      const match = path.match(/^\/camps\/(\d+)$/);

      if (match && request.method === "PATCH") {
        await requireAccess(request, env, true);
        const body = await request.text();

        const response=await proxyJson(
          request,
          env,
          "/api/v1/camps/" + match[1],
          {
            method:"PATCH",
            body
          }
        );
        return finishCampWrite(request,env,response);
      }

      if (match && request.method === "DELETE") {
        await requireAccess(request, env, true);

        const response=await proxyJson(
          request,
          env,
          "/api/v1/camps/" + match[1],
          { method:"DELETE" }
        );
        return finishCampWrite(request,env,response);
      }

      return json(request, {
        ok:false,
        message:"Not Found"
      }, 404);

    } catch (error) {
      console.error("TO:NEST CAMPS WORKER ERROR", error);

      return json(
        request,
        {
          ok:false,
          message:error?.message || "서버 처리 중 오류가 발생했습니다."
        },
        Number(error?.status || 500)
      );
    }
  }
};

// A separate named binding for route-info. The default HTTP handler and the
// collector's camp directory cannot use the partner route write permission.
export class RoutePartnerApi extends WorkerEntrypoint {
  async fetch(request) {
    const {pathname,search}=new URL(request.url);
    const method=request.method;
    const allowed=(method==="GET" && ["/api/v1/subsubroutes","/api/v1/vendors/quick-search"].includes(pathname))
      || (method==="POST" && ["/api/v1/subsubroutes","/api/v1/route-master"].includes(pathname))
      || (method==="PATCH" && /^\/api\/v1\/subsubroutes\/[1-9]\d*$/.test(pathname));
    if(!allowed)return new Response(null,{status:404});
    // Do not forward any caller headers, origins, cookies or redirects.
    return maroFetch(this.env,pathname+search,{
      method,redirect:"error",signal:AbortSignal.timeout(30000),
      body:method==="GET"?undefined:await request.text()
    });
  }
}

// Accessible only by an explicit Cloudflare service binding, not an HTTP route.
export class RealtimeCampDirectory extends WorkerEntrypoint {
  async listCamps(camp = '') {
    const params = new URLSearchParams({limit:'1000'});
    if (camp) params.set('camp', String(camp).slice(0,120));
    const records=await mirrorFetch(this.env,"camps_mirror",{
      query:"?select=source_payload&order=source_updated_at.desc.nullslast,source_id.desc&limit=1000"
    });
    const rows=records.map(item=>item.source_payload);
    const filter=String(camp||"").trim().toLowerCase();
    return filter?rows.filter(r=>String(r.camp||"").trim().toLowerCase()===filter):rows;
  }
}

// Source: Maroowell masked ground estimate v3, 2026-09-25. No analysis DB writes.
const TERRAIN_SLOPE_FLAT_MAX_DEGREES=5,TERRAIN_SLOPE_GENTLE_MAX_DEGREES=15;
function tnTerrainFetchWithTimeout(url,options,ms){return fetch(url,{...options,signal:AbortSignal.timeout(ms)});}

async function decodeTerrariumRgbPng(buffer) {
  const u=new Uint8Array(buffer), dv=new DataView(buffer);
  if(u.length<24 || u[0]!==137 || u[1]!==80 || u[2]!==78 || u[3]!==71) throw httpError(502,'Invalid Terrarium PNG');
  let pos=8,width=0,height=0,bitDepth=0,colorType=0,interlace=0; const parts=[];
  while(pos+12<=u.length){
    const len=dv.getUint32(pos); pos+=4;
    const type=String.fromCharCode(u[pos],u[pos+1],u[pos+2],u[pos+3]); pos+=4;
    if(pos+len+4>u.length) throw httpError(502,'Corrupt Terrarium PNG');
    if(type==='IHDR'){width=dv.getUint32(pos);height=dv.getUint32(pos+4);bitDepth=u[pos+8];colorType=u[pos+9];interlace=u[pos+12];}
    else if(type==='IDAT') parts.push(u.slice(pos,pos+len));
    pos+=len+4; if(type==='IEND')break;
  }
  if(bitDepth!==8 || colorType!==2 || interlace!==0 || !width || !height) throw httpError(502,`Unsupported Terrarium PNG ${bitDepth}/${colorType}/${interlace}`);
  let total=0; for(const p of parts)total+=p.length; const z=new Uint8Array(total); let off=0; for(const p of parts){z.set(p,off);off+=p.length;}
  const ds=new DecompressionStream('deflate');
  const raw=new Uint8Array(await new Response(new Blob([z]).stream().pipeThrough(ds)).arrayBuffer());
  const bpp=3,stride=width*bpp, expected=height*(stride+1); if(raw.length<expected)throw httpError(502,'Short Terrarium PNG data');
  const rgb=new Uint8Array(width*height*3); let ip=0,op=0;
  const paeth=(a,b,c)=>{const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c};
  for(let y=0;y<height;y++){
    const filter=raw[ip++];
    for(let x=0;x<stride;x++){
      const v=raw[ip++], a=x>=bpp?rgb[op-bpp]:0, b=y?rgb[op-stride]:0, c=(y&&x>=bpp)?rgb[op-stride-bpp]:0;
      let q;
      if(filter===0)q=v; else if(filter===1)q=(v+a)&255; else if(filter===2)q=(v+b)&255; else if(filter===3)q=(v+Math.floor((a+b)/2))&255; else if(filter===4)q=(v+paeth(a,b,c))&255; else throw httpError(502,'Unsupported PNG filter '+filter);
      rgb[op++]=q;
    }
  }
  return {width,height,rgb};
}


// Mapzen Terrarium fallback. This is a surface-elevation estimate, not a surveyed DTM.
// Keep the same 5/15 degree classes as the primary terrain calculation.
const MW_TERRARIUM_SOURCE = "MAPZEN_TERRARIUM_GROUND_V3_20260925";
const MW_TERRARIUM_METHOD = "masked_low_quantile_ground_7x7_gradient_v3";

function mwTerrainQuantile(values, percentile) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * percentile;
  const lo = Math.floor(index), hi = Math.ceil(index);
  return sorted[lo] * (hi - index || 1) + (hi === lo ? 0 : sorted[hi] * (index - lo));
}

function mwTerrainRingContains(point, ring) {
  let inside = false;
  const [x, y] = point;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function mwTerrainContains(point, geometry) {
  const polygons = geometry?.type === "Polygon" ? [geometry.coordinates]
    : geometry?.type === "MultiPolygon" ? geometry.coordinates : [];
  if (!polygons.length) throw httpError(400, "Terrain geometry or sample coverage is insufficient.");
  return polygons.some(rings => mwTerrainRingContains(point, rings[0]) &&
    !rings.slice(1).some(hole => mwTerrainRingContains(point, hole)));
}

function mwTerrainMaskedStatistics(grid, dx, dy) {
  const rows = grid.length, cols = grid[0]?.length || 0;
  const cells = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (Number.isFinite(grid[r][c])) cells.push([r, c]);
  }
  if (cells.length < 15) throw httpError(422, "Terrain geometry or sample coverage is insufficient.");
  const stride = Math.max(1, Math.ceil(cells.length / 384));
  const slopes = [], ground = [];
  let candidates = 0;
  const value = (r, c) => r >= 0 && r < rows && c >= 0 && c < cols ? grid[r][c] : null;
  for (let i = 0; i < cells.length; i += stride) {
    candidates++;
    const [r, c] = cells[i], points = [], gx = [], gy = [];
    for (let a = -3; a <= 3; a++) {
      for (let b = -3; b <= 3; b++) {
        const h = value(r + a, c + b);
        if (Number.isFinite(h)) points.push([b * dx, a * dy, h]);
      }
      // One-sided pairs are also valid near a real polygon boundary. Requiring
      // symmetric neighbors wrongly discards narrow routes and small islands.
      for (let start = -3; start <= 1; start++) for (let end = start + 2; end <= 3; end++) {
        let validX = true, validY = true;
        for (let step = start; step <= end; step++) {
          validX &&= Number.isFinite(value(r + a, c + step));
          validY &&= Number.isFinite(value(r + step, c + a));
        }
        if (validX) gx.push((value(r + a, c + end) - value(r + a, c + start)) / ((end - start) * dx));
        if (validY) gy.push((value(r + end, c + a) - value(r + start, c + a)) / ((end - start) * dy));
      }
    }
    if (points.length < 15 || gx.length < 6 || gy.length < 6) continue;
    const gradientX = mwTerrainQuantile(gx, 0.5), gradientY = mwTerrainQuantile(gy, 0.5);
    slopes.push(Math.atan(Math.hypot(gradientX, gradientY)) * 180 / Math.PI);
    ground.push(mwTerrainQuantile(points.map(([x, y, h]) => h - gradientX * x - gradientY * y), 0.35));
  }
  if (slopes.length < 8 || slopes.length / candidates < 0.5) {
    throw httpError(422, "Terrain geometry or sample coverage is insufficient.");
  }
  const min = Math.min(...ground), max = Math.max(...ground);
  const mean = ground.reduce((a, b) => a + b, 0) / ground.length;
  const p10 = mwTerrainQuantile(ground, 0.1), p90 = mwTerrainQuantile(ground, 0.9);
  const flat = slopes.filter(x => x < TERRAIN_SLOPE_FLAT_MAX_DEGREES).length;
  const gentle = slopes.filter(x => x >= TERRAIN_SLOPE_FLAT_MAX_DEGREES && x < TERRAIN_SLOPE_GENTLE_MAX_DEGREES).length;
  return {
    minElevation: min, maxElevation: max, meanElevation: mean,
    stdevElevation: Math.sqrt(ground.reduce((sum, h) => sum + (h - mean) ** 2, 0) / ground.length),
    p10Elevation: p10, p90Elevation: p90, elevationRange: max - min, effectiveRange: p90 - p10,
    sampleCount: cells.length, noDataCount: 0, resolutionMeters: Math.max(dx, dy),
    meanSlopeDegrees: slopes.reduce((a, b) => a + b, 0) / slopes.length,
    maxSlopeDegrees: mwTerrainQuantile(slopes, 0.95),
    flatPercent: flat / slopes.length * 100, gentlePercent: gentle / slopes.length * 100,
    steepPercent: (slopes.length - flat - gentle) / slopes.length * 100,
    slopeSampleCount: slopes.length, slopeMethod: MW_TERRARIUM_METHOD, source: MW_TERRARIUM_SOURCE,
    estimated: true, sampleCoverage: slopes.length / candidates,
  };
}

async function requestAwsTerrariumTerrainStatistics(normalized) {
  const bbox = normalized?.bbox;
  if (!Array.isArray(bbox) || bbox.length !== 4) throw httpError(400, "Terrain geometry or sample coverage is insufficient.");
  // The primary Process API payload already contains the normalized Polygon or
  // MultiPolygon, including holes. Never silently substitute its bounding box.
  const geometry = normalized.geometry;
  if (!geometry || !["Polygon", "MultiPolygon"].includes(geometry.type)) {
    throw httpError(400, "Terrain geometry or sample coverage is insufficient.");
  }
  const [minLon, minLat, maxLon, maxLat] = bbox.map(Number);
  if (![minLon, minLat, maxLon, maxLat].every(Number.isFinite) || minLon >= maxLon || minLat >= maxLat) {
    throw httpError(400, "Terrain geometry or sample coverage is insufficient.");
  }
  const mid = (minLat + maxLat) / 2 * Math.PI / 180;
  const width = (maxLon - minLon) * 111320 * Math.cos(mid), height = (maxLat - minLat) * 111320;
  const cols = Math.max(1, Math.ceil(width / 30)), rows = Math.max(1, Math.ceil(height / 30));
  if (cols * rows > 200000) throw httpError(413, "Terrain geometry or sample coverage is insufficient.");
  const dx = width / cols, dy = height / rows, zoom = 14, n = 2 ** zoom;
  const points = [], keys = new Set();
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const lon = minLon + (maxLon - minLon) * (c + 0.5) / cols;
    const lat = maxLat - (maxLat - minLat) * (r + 0.5) / rows;
    if (!mwTerrainContains([lon, lat], geometry)) continue;
    const rad = lat * Math.PI / 180;
    const wx = (lon + 180) / 360 * n * 256;
    const wy = (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * n * 256;
    const tx = Math.floor(wx / 256), ty = Math.floor(wy / 256), key = `${tx}/${ty}`;
    keys.add(key);
    points.push({ r, c, key, px: Math.floor(wx - tx * 256), py: Math.floor(wy - ty * 256) });
  }
  if (keys.size > 36) throw httpError(413, "Terrain geometry or sample coverage is insufficient.");
  const tiles = new Map(), pending = [...keys];
  const consume = async () => {
    while (pending.length) {
      const key = pending.shift();
      const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${zoom}/${key}.png`;
      const response = await tnTerrainFetchWithTimeout(url, { cf: { cacheTtl: 86400, cacheEverything: true } }, 10000);
      if (!response.ok) throw httpError(502, `Terrain fallback tile HTTP ${response.status}`);
      tiles.set(key, await decodeTerrariumRgbPng(await response.arrayBuffer()));
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, consume));
  const grid = Array.from({ length: rows }, () => Array(cols).fill(null));
  let noDataCount = 0;
  for (const point of points) {
    const tile = tiles.get(point.key);
    const i = (point.py * tile.width + point.px) * 3;
    const h = tile.rgb[i] * 256 + tile.rgb[i + 1] + tile.rgb[i + 2] / 256 - 32768;
    if (Number.isFinite(h) && h > -500 && h < 9000) grid[point.r][point.c] = h;
    else noDataCount++;
  }
  const smoothedGrid = grid.map(row => row.slice());
  for (let r = 0; r < grid.length; r++) for (let c = 0; c < (grid[0]?.length || 0); c++) {
    if (!Number.isFinite(grid[r][c])) continue;
    const neighborhood = [];
    for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) {
      const h = grid[r + a]?.[c + b];
      if (Number.isFinite(h)) neighborhood.push(h);
    }
    if (neighborhood.length >= 8) smoothedGrid[r][c] = mwTerrainQuantile(neighborhood, 0.2);
  }
  return { ...mwTerrainMaskedStatistics(smoothedGrid, dx, dy), noDataCount };
}
async function calculateTonestTerrain(geometry){
 if(!geometry||!["Polygon","MultiPolygon"].includes(geometry.type))throw httpError(400,"Invalid polygon");
 const polygons=geometry.type==="Polygon"?[geometry.coordinates]:geometry.coordinates;
 if(!Array.isArray(polygons)||!polygons.length||polygons.length>200)throw httpError(400,"Invalid polygons");
 let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity,count=0;
 for(const rings of polygons){
  if(!Array.isArray(rings)||!rings.length)throw httpError(400,"Invalid rings");
  for(const ring of rings){
   if(!Array.isArray(ring)||ring.length<4)throw httpError(400,"Invalid ring");
   for(const pt of ring){
    if(!Array.isArray(pt)||pt.length<2)throw httpError(400,"Invalid point");
    const [x,y]=pt;
    if(!Number.isFinite(x)||!Number.isFinite(y)||x<124||x>132||y<32||y>40||++count>30000)throw httpError(400,"Invalid polygon coordinate");
    minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);
   }
  }
 }
 // Use the original ground V3 grid and tile limits, not a vertex-times-grid heuristic.
 return {...await requestAwsTerrariumTerrainStatistics({bbox:[minX,minY,maxX,maxY],geometry}),calculatedAt:new Date().toISOString()};
}

async function handleTonestZipcode(request,env,url,path){
 const {profile}=await requireAccess(request,env,false);
 if(profile.role!=="super_admin")throw httpError(403,"최고관리자 전용 기능입니다.");
 if(path==="/zipcode/terrain"&&request.method==="POST"){
  const body=await request.text();if(body.length>500000)throw httpError(413,"Geometry too large");let p;try{p=JSON.parse(body)}catch{throw httpError(400,"Invalid JSON")};
  return json(request,{ok:true,terrain:await calculateTonestTerrain(p.geometry)});
 }
 if(request.method!=="GET")return json(request,{ok:false,error:"Method Not Allowed"},405);
 const zip=url.searchParams.get("zipcode")||"";
 if(!/^\d{5}$/.test(zip))throw httpError(400,"우편번호 5자리 필요");
 if(path==="/zipcode/polygon")return proxyJson(request,env,"/api/v1/zipcode?zipcode="+zip,{method:"GET"});
 if(path==="/zipcode/stats"){
  const key=maroApiKey(env);if(!key)throw httpError(503,"API key not configured");
  const r=await fetch("https://rgqerimdxkthkcewqbbe.supabase.co/functions/v1/building-stats-read?zipcode="+zip,{headers:{"X-API-Key":key},redirect:"manual",signal:AbortSignal.timeout(15000)});
  if(r.status>=300&&r.status<400)throw httpError(502,"Unexpected redirect from MAROOWELL statistics API");
  return new Response(await r.text(),{status:r.status,headers:{...corsHeaders(request),"Content-Type":"application/json","Cache-Control":"no-store"}});
 }
 if(path==="/zipcode/buildings"){
  const offset=Number(url.searchParams.get("offset")||0),limit=Number(url.searchParams.get("limit")||200);
  if(!Number.isSafeInteger(offset)||offset<0||offset>8000||!Number.isSafeInteger(limit)||limit<1||limit>200)throw httpError(400,"Invalid paging");
  return proxyJson(request,env,"/api/v1/buildings?zipcode="+zip+"&offset="+offset+"&limit="+limit,{method:"GET"});
 }
 return json(request,{ok:false,error:"Not Found"},404);
}

async function handleTonestCleansingHistory(request,env,url,path){
 const {profile}=await requireAccess(request,env,false);
 if(profile.role!=="super_admin")throw httpError(403,"최고관리자 전용 기능입니다.");
 if(request.method!=="GET")return json(request,{ok:false,error:"Method Not Allowed"},405);
 const key=maroApiKey(env);if(!key)throw httpError(503,"Source API key not configured");
 const params=new URLSearchParams(),allowed=new Set(["week","camp","wave","route","vendor","biz","reason","q","limit","offset"]);
 for(const [k,v] of url.searchParams){
  if(path.endsWith("/meta")||!allowed.has(k)||params.has(k)||v.length>120)throw httpError(400,"Invalid query");
  params.set(k,v);
 }
 const endpoint="https://rgqerimdxkthkcewqbbe.supabase.co/functions/v1/cleansing-history-read"+(path.endsWith("/meta")?"/meta":"");
 const r=await fetch(endpoint+(params.size?"?"+params.toString():""),{method:"GET",headers:{"X-API-Key":key},redirect:"manual",signal:AbortSignal.timeout(20000)});
 if(r.status>=300&&r.status<400)throw httpError(502,"Unexpected source redirect");
 return new Response(await r.text(),{status:r.status,headers:{...corsHeaders(request),"Content-Type":"application/json","Cache-Control":"no-store"}});
}
