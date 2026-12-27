// Used only on server-authorized browser pages. The native pages retain their
// original SDK, sessionStorage bridge, refresh rotation and fetch implementation.
(() => {
  "use strict";
  const project="https://vgwyhdqofjzqfajtolaj.supabase.co";
  const services=new Map([
    [project,"db"],
    ["https://coupang-camps.tonest-admin.workers.dev","camps"],
    ["https://route-info.tonest-admin.workers.dev","routes"],
    ["https://route.tonest-admin.workers.dev","map"],
    ["https://tonest-info.tonest-admin.workers.dev","people"],
    ["https://meta-direct-poc.tonest-admin.workers.dev","live"]
  ]);
  const original=window.fetch.bind(window);
  const listeners=new Set();
  let identity=null,checking=null,closed=false;
  if(!window.TonestBridge&&!window.webkit?.messageHandlers?.TonestBridge){
    for (const storage of ["sessionStorage","localStorage"]) {
      try { window[storage].removeItem("sb-vgwyhdqofjzqfajtolaj-auth-token"); } catch {}
    }
  }
  const base={credentials:"same-origin",redirect:"error",cache:"no-store"};
  function end(redirect){
    if(closed)return;
    closed=true;
    identity=null;
    for(const listener of listeners)listener("SIGNED_OUT",null);
    if(redirect)location.replace("/?next="+encodeURIComponent(location.pathname+location.search));
  }
  async function check(){
    const res=await original("/api/session/me",base);
    if(res.status===401||res.status===403){end(true);return null}
    if(!res.ok)throw Error("로그인 상태를 확인할 수 없습니다.");
    const data=await res.json();
    if(!data?.user?.id||!data.csrf_token)throw Error("로그인 정보가 올바르지 않습니다.");
    if(closed)return null;
    if(identity&&(identity.user.id!==data.user.id||identity.csrf_token!==data.csrf_token)){
      end(true);
      return null;
    }
    identity=data;
    return data;
  }
  function current(force=false){
    if(closed)return Promise.resolve(null);
    if(checking)return checking;
    if(identity&&!force&&identity.expires_at>Date.now())return Promise.resolve(identity);
    checking=check().finally(()=>{checking=null});
    return checking;
  }
  const user=async()=> (await current())?.user||null;
  async function gateway(input,init){
    const request=input instanceof Request?input:null;
    const url=new URL(request?request.url:input,location.href);
    const service=url.origin===location.origin&&url.pathname.startsWith("/admin/")
      ?"admin":services.get(url.origin);
    if(!service)return original(input,init);
    const active=await current();
    if(!active)throw Error("로그인이 필요합니다.");
    const headers=new Headers(init?.headers??request?.headers);
    headers.delete("authorization");
    headers.delete("apikey");
    headers.set("x-tn-csrf",active.csrf_token);
    const target=location.origin+"/api/web/"+service+url.pathname+url.search;
    const res=await original(request?new Request(target,request):target,{...init,...base,headers});
    if(res.status===401||res.status===403)await current(true);
    return res;
  }
  window.fetch=gateway;

  // Existing UI checks for a truthy access_token. This constant is not a
  // credential. The gateway discards all caller Authorization headers.
  function session(data){
    if(!data)return null;
    return {user:data.user,access_token:"COOKIE_SESSION",refresh_token:null,
      expires_at:Math.floor(data.expires_at/1000)};
  }
  async function signOut(){
    const active=await current();
    if(active){
      const res=await original("/api/session/logout",{...base,method:"POST",
        headers:{"x-tn-csrf":active.csrf_token,"content-type":"application/json"},body:"{}"});
      if(!res.ok){
        alert("서버에서 로그아웃을 확인하지 못했습니다. 연결을 확인하고 다시 로그아웃해 주세요.");
        throw Error("로그아웃 실패");
      }
    }
    end(false);
    try{const channel=new BroadcastChannel("tn_web_logout");channel.postMessage("logout");channel.close()}catch{}
    return {error:null};
  }
  const auth={
    async getSession(){return {data:{session:session(await current())},error:null}},
    async refreshSession(){return {data:{session:session(await current(true))},error:null}},
    async getUser(){return {data:{user:await user()},error:null}},
    signOut,
    onAuthStateChange(listener){
      listeners.add(listener);
      return {data:{subscription:{unsubscribe(){listeners.delete(listener)}}}};
    }
  };
  function createClient(url,key){
    if(new URL(url).origin!==project)throw Error("로그인 설정을 확인해 주세요.");
    const sdk=window.supabase.createClient(project,key,{
      accessToken:async()=>"COOKIE_SESSION",
      auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
      global:{fetch:gateway}
    });
    return {auth,from:sdk.from.bind(sdk),rpc:sdk.rpc.bind(sdk),storage:sdk.storage};
  }
  window.TonestWeb=Object.freeze({createClient,user});
  try{
    const channel=new BroadcastChannel("tn_web_logout");
    channel.onmessage=()=>{current(true).catch(()=>end(true))};
  }catch{}
  window.addEventListener("pageshow",event=>{if(event.persisted)location.reload()});
  document.addEventListener("visibilitychange",()=>{
    if(!document.hidden&&identity)current(true).catch(()=>{});
  });
})();
