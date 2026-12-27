// Browser sessions use the same public key and RLS permissions as native clients.
// Never accept a user ID, role or destination host from the browser as authority.
export const PROJECT = "https://vgwyhdqofjzqfajtolaj.supabase.co";
export const ROLES = new Map([["driver",0],["team_leader",30],["admin",60],["super_admin",90]]);
export const LIFETIME = 12 * 60 * 60;
export function config(env) {
  const url = String(env.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = String(env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || "").trim();
  if (url !== PROJECT || !/^sb_publishable_[\w.-]+$/.test(key)) throw new Error("invalid_auth_configuration");
  return {url,key};
}

export function randomId() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll("+","-").replaceAll("/","_").replace(/=+$/, "");
}
export async function storeFor(env,kind,value) {
  const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(kind+":"+value));
  const key=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join("");
  return env.WEB_SESSIONS.getByName(kind+"-"+key);
}
export async function upstream(env,path,token,body) {
  const {url,key}=config(env);
  const headers={apikey:key,accept:"application/json"};
  if(token)headers.authorization="Bearer "+token;
  if(body)headers["content-type"]="application/json";
  const result=await fetch(url+path,{
    method:body?"POST":"GET",headers,body:body?JSON.stringify(body):undefined,
    redirect:"manual",signal:AbortSignal.timeout(10000),cache:"no-store"
  });
  return {status:result.status,ok:result.ok,data:await result.json().catch(()=>null)};
}

export function tokens(result) {
  const {access_token,refresh_token,expires_in,user}=result||{};
  if(typeof access_token!=="string"||access_token.length<16||
     typeof refresh_token!=="string"||refresh_token.length<8||
     !Number.isSafeInteger(expires_in)||expires_in<1||typeof user?.id!=="string")
    throw new Error("invalid_auth_response");
  return {accessToken:access_token,refreshToken:refresh_token,
    expiresAt:Date.now()+expires_in*1000,userId:user.id};
}

// Validate current access even when the cookie predates a suspension or change of role.
export async function identify(env,token,native=false) {
  const account=await upstream(env,"/auth/v1/user",token);
  if([401,403].includes(account.status))return {status:401};
  const id=account.data?.id;
  if(!account.ok||typeof id!=="string"||!id)return {status:503};
  const rows=await upstream(env,"/rest/v1/profiles?select=user_id,email,display_name,role,status"+
    (native?"":",app_only")+"&user_id=eq."+encodeURIComponent(id)+"&limit=1",token);
  if(!rows.ok||!Array.isArray(rows.data))return {status:503};
  const profile=rows.data[0];
  if(!profile||profile.user_id!==id||profile.status!=="active"||!ROLES.has(profile.role))
    return {status:403,error:"inactive_account"};
  if(!native&&(profile.role==="driver"||profile.app_only!==false))
    return {status:403,error:"app_only"};
  return {status:200,user:{id,email:account.data.email||profile.email||"",
    display_name:profile.display_name||"",role:profile.role},level:ROLES.get(profile.role)};
}

export async function logoutLocal(env,token) {
  // Never use the default global logout: that would revoke the phone's refresh token too.
  try {await upstream(env,"/auth/v1/logout?scope=local",token,{})}catch{}
}
