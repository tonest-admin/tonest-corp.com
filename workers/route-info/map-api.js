// Only the named service binding has the scoped Maroowell API key.
const UUID=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const waves=["vendor_1w_id","vendor_2w_id"];
const writable=new Set(["camp","code","delivery_location_name","delivery_location_address","polygon_wgs84",...waves]);
const readable=["id","full_code",...writable,"vendor_name_1w","vendor_name_2w","vendor_1w_name","vendor_2w_name",
  "vendor_business_number_1w","vendor_business_number_2w"];
const validId=v=>Number.isSafeInteger(v)&&v>0;
const isUuid=v=>typeof v==="string"&&UUID.test(v);
const text=v=>typeof v==="string"?v.trim():"";
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};

export function tenantVendorId(env){
  if(!isUuid(env.TONEST_VENDOR_ID))fail(503,"투네스트 벤더 연결 설정을 확인해 주세요.");
  return env.TONEST_VENDOR_ID.toLowerCase();
}
async function partner(env,path,method="GET",body){
  if(!env.MAP_API)fail(503,"마닷 라우트 API가 연결되지 않았습니다.");
  const response=await env.MAP_API.fetch(new Request("https://partner.internal/api/v1/"+path,{
    method,redirect:"error",body:body?JSON.stringify(body):undefined
  }));
  const data=await response.json().catch(()=>null);
  if(!response.ok){
    const status=response.status;
    if(status===401||status===403)fail(502,"마닷 연동 권한을 확인해 주세요.");
    if(status===404)fail(404,"마닷에서 해당 라우트를 찾을 수 없습니다.");
    if(status===409)fail(409,"라우트 또는 벤더 연결이 변경됐습니다. 다시 조회해 주세요.");
    if(status===400||status===422)fail(status,"마닷에서 라우트 또는 벤더 정보를 확인할 수 없습니다.");
    fail(502,"마닷 라우트 API 요청에 실패했습니다.");
  }
  if(!data)fail(502,"마닷 응답을 확인할 수 없습니다.");
  return data;
}
function mapRow(row){
  if(!validId(row?.id)||!waves.every(k=>row[k]===null||isUuid(row[k])))
    fail(502,"마닷에서 주·야간 벤더 ID를 확인할 수 없습니다. 다시 조회해 주세요.");
  // Neither the route owner nor private notes belong to the assignment editor.
  return Object.fromEntries(readable.filter(k=>Object.hasOwn(row,k)).map(k=>[k,row[k]]));
}
export async function routeRows(env,camp,code="",mode="prefix"){
  if(!text(camp)||camp.length>120||typeof code!=="string"||code.length>80||!["exact","prefix"].includes(mode))
    fail(400,"캠프와 라우트를 확인해 주세요.");
  const params=new URLSearchParams({camp:text(camp),code:text(code),mode});
  const {rows}=await partner(env,"subsubroutes?"+params);
  if(!Array.isArray(rows))fail(502,"마닷 라우트 목록 확인에 실패했습니다.");
  return rows.map(mapRow);
}
export async function searchVendors(env,q){
  q=text(q);
  if(!q||q.length>80)fail(400,"업체명 또는 사업자번호를 입력해 주세요.");
  const {rows}=await partner(env,"vendors/quick-search?"+new URLSearchParams({q,limit:"20"}));
  if(!Array.isArray(rows))fail(502,"마닷 벤더 목록 확인에 실패했습니다.");
  return rows.filter(v=>isUuid(v?.id)).map(({id,name,nickname,business_number})=>({id,name,nickname,business_number}));
}

export async function saveMapRoute(env,id,fields,master=false){
  if((id!==null&&!validId(id))||!fields||typeof fields!=="object"||Array.isArray(fields)
    ||Object.keys(fields).some(k=>!writable.has(k)))fail(400,"라우트 입력 항목을 확인하고 새로고침해 주세요.");
  const body={...fields};
  if(!Object.keys(body).length)fail(400,"변경할 내용이 없습니다.");
  for(const k of ["camp","code"]){
    if(id!==null&&!master&&!Object.hasOwn(body,k))continue;
    body[k]=text(body[k]);
    if(!body[k])fail(400,"캠프와 라우트 코드는 필수입니다.");
  }
  for(const k of ["delivery_location_name","delivery_location_address"]){
    if(body[k]!=null&&typeof body[k]!=="string")fail(400,"입차지 정보를 확인해 주세요.");
  }
  const polygon=body.polygon_wgs84;
  if(polygon!=null&&(!Array.isArray(polygon)||!polygon.length||!polygon.every(ring=>
    Array.isArray(ring)&&ring.length>=3&&ring.every(p=>Array.isArray(p)&&
      Number.isFinite(p[0])&&Math.abs(p[0])<=180&&Number.isFinite(p[1])&&Math.abs(p[1])<=90)
    &&new Set(ring.map(p=>p[0]+","+p[1])).size>=3)))fail(400,"폴리곤 좌표를 확인해 주세요.");
  for(const k of waves){
    // Omission preserves the other wave even when a different editor changed it.
    if(!Object.hasOwn(body,k)||body[k]===null)continue;
    if(!isUuid(body[k]))fail(400,"목록에서 벤더를 선택해 주세요.");
    body[k]=body[k].toLowerCase();
  }
  if(master)body.id=id;
  const path=master?"route-master":id===null?"subsubroutes":"subsubroutes/"+id;
  const data=await partner(env,path,master||id===null?"POST":"PATCH",body);
  const row=mapRow(master?data.result:data.row);
  if((id!==null&&row.id!==id)||(body.camp&&row.camp!==body.camp)||(body.code&&(row.full_code||row.code)!==body.code)||
    waves.some(k=>Object.hasOwn(body,k)&&body[k]!==row[k]))
    fail(502,"저장 응답이 선택한 라우트 또는 벤더와 다릅니다. 다시 조회해 주세요.");
  return row;
}

// The separate, explicit TO:NEST sync always assigns our own verified PK.
// Never infer a wave from a missing value, or a vendor from a partial name.
export async function linkTenantRoute(env,record,id){
  const wave=record.wave==="WAVE1"?"vendor_1w_id":record.wave==="WAVE2"?"vendor_2w_id":null;
  if(!wave||record.is_active===false)fail(400,"활성 라우트의 주간 또는 야간을 지정한 뒤 동기화해 주세요.");
  return saveMapRoute(env,id,{
    camp:record.camp,code:record.route_code,[wave]:tenantVendorId(env),
    ...(id!==null||record.delivery_location_name?{delivery_location_name:record.delivery_location_name||null}:{}),
    ...(id!==null||record.delivery_location_address?{delivery_location_address:record.delivery_location_address||null}:{})
  },id!==null);
}
