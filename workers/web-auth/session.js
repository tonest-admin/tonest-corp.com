import { identify, logoutLocal, randomId, storeFor, upstream, tokens, LIFETIME } from "./identity.js";

export const SESSION="__Host-tn_session";
export const TICKET="__Host-tn_page";
export function cookie(name,id,ttl){
  return name+"="+id+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age="+ttl;
}
export function cookieId(req,name=SESSION){
  const raw=req.headers.get("cookie")||"";
  if(raw.length>16384)return "";
  const matches=raw.split(";").map(v=>v.trim()).filter(v=>v.startsWith(name+"="));
  if(matches.length!==1)return "";
  const id=matches[0].slice(name.length+1);
  return /^[\w-]{43}$/.test(id)?id:"";
}
export function reply(status,value,headers={}){
  return Response.json(value,{status,headers:{"cache-control":"private, no-store",...headers}});
}
export function denied(status=401,error){
  return reply(status,{ok:false,error:error||(status===503?"service_unavailable":"access_denied")});
}
export function sameSite(req){
  const host=new URL(req.url).origin;
  const origin=req.headers.get("origin");
  const site=req.headers.get("sec-fetch-site");
  return (!site||site==="same-origin") &&
    (origin===host||(origin===null&&["GET","HEAD"].includes(req.method)));
}
export async function limitedJson(req,max=4096){
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get("content-type")||"")||
    Number(req.headers.get("content-length"))>max||!req.body)return null;
  const reader=req.body.getReader();
  const decoder=new TextDecoder();
  let bytes=0,body="";
  try{
    for(;;){
      const part=await reader.read();
      if(part.done)break;
      bytes+=part.value.byteLength;
      if(bytes>max){await reader.cancel();return null}
      body+=decoder.decode(part.value,{stream:true});
    }
    const value=JSON.parse(body+decoder.decode());
    return value&&typeof value==="object"&&!Array.isArray(value)?value:null;
  }catch{return null}
}

export async function throttle(req,env,kind){
  const ip=req.headers.get("cf-connecting-ip")||"unknown";
  const bucket=await storeFor(env,kind,ip);
  const retry=await bucket.attempt();
  if(retry)return {error:reply(429,{ok:false,error:"rate_limited",message:"요청이 많습니다. 잠시 후 다시 시도해 주세요."},
    {"retry-after":String(retry)})};
  return {bucket};
}

function closed(){
  return reply(200,{ok:true},{"set-cookie":cookie(SESSION,"",0)});
}
async function destroy(env,stub,row){
  await stub.revoke();
  if(row)await logoutLocal(env,row.accessToken);
}
async function login(req,env){
  const input=await limitedJson(req);
  const email=typeof input?.email==="string"?input.email.trim().toLowerCase():"";
  const password=input?.password;
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254||
     typeof password!=="string"||!password.length||password.length>256)
    return denied(401,"invalid_credentials");
  const {bucket,error}=await throttle(req,env,"login");
  if(error)return error;
  const result=await upstream(env,"/auth/v1/token?grant_type=password",null,{email,password});
  if(result.status===429)return denied(429,"rate_limited");
  if(!result.ok)return [400,401,403,422].includes(result.status)?denied(401,"invalid_credentials"):denied(503);
  const token=tokens(result.data);
  const checked=await identify(env,token.accessToken);
  if(checked.status!==200||checked.user.id!==token.userId){
    await logoutLocal(env,token.accessToken);
    return denied(checked.status===503?503:403,checked.error);
  }
  const oldId=cookieId(req);
  if(oldId){
    const old=await storeFor(env,"web",oldId);
    const row=await old.read();
    if(row)await destroy(env,old,row);
  }
  const id=randomId(),csrf=randomId();
  const stub=await storeFor(env,"web",id);
  await bucket.resetAttempts();
  const until=await stub.issue({...token,csrf});
  return reply(200,{ok:true,user:checked.user,csrf_token:csrf,expires_at:until},
    {"set-cookie":cookie(SESSION,id,LIFETIME)});
}

export async function authorize(req,env){
  const id=cookieId(req);
  if(!id)return {status:401};
  const stub=await storeFor(env,"web",id);
  const row=await stub.fresh();
  if(!row)return {status:401};
  const checked=await identify(env,row.accessToken);
  if(checked.status===503)return checked;
  if(checked.status!==200||checked.user.id!==row.userId){
    await destroy(env,stub,row);
    return {status:checked.status===401?401:403,error:checked.error};
  }
  return {...checked,row};
}

export async function sessions(req,env,path){
  if(!sameSite(req))return denied(403);
  if(path==="/api/session/login"&&req.method==="POST")return login(req,env);
  if(path==="/api/session/logout"&&req.method==="POST"){
    const id=cookieId(req);
    if(!id)return closed();
    const stub=await storeFor(env,"web",id);
    const row=await stub.read();
    if(!row)return closed();
    if(!row.csrf||req.headers.get("x-tn-csrf")!==row.csrf)return denied(403,"csrf_failed");
    await destroy(env,stub,row);
    return closed();
  }
  const refresh=path==="/api/session/refresh"&&req.method==="POST";
  if(!refresh&&!(path==="/api/session/me"&&req.method==="GET"))return denied(404);
  const current=await authorize(req,env);
  if(current.status!==200)return denied(current.status,current.error);
  if(refresh&&req.headers.get("x-tn-csrf")!==current.row.csrf)return denied(403,"csrf_failed");
  return reply(200,{ok:true,user:current.user,csrf_token:current.row.csrf,expires_at:current.row.until});
}
