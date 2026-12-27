import { identify, randomId, storeFor } from "./identity.js";
import { TICKET, cookie, cookieId, denied, limitedJson, reply, sameSite } from "./session.js";

// Keep the shipped Android NavigationPolicy and iOS NavigationPolicy unchanged.
// Web and embedded entry points have separate grants. UA only selects a loader.
export const WEB=new Map([
  ["/home",30],["/realtime",30],["/tonest_schedule",30],["/route_info",30],
  ["/coupang_camp",30],["/coupang_camp_map",30],["/coupang_route_map",30],
  ["/tonest_info",60],["/admin_access",90],["/tonest_account_upload",90],
  ["/tonest_payout",90],["/zipcode_search",90],["/cleansing_history",90]
]);
const NATIVE=new Map([
  ["/home",90],["/tonest_schedule",30],["/realtime",30],["/tonest_info",60],
  ["/route_info",0],["/coupang_camp",30],["/coupang_camp_map",30],
  ["/coupang_route_map",30],["/admin_access",90]
]);
const SDK='<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>';
const WEB_SDK='<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0" integrity="sha384-xPlYsSCG/gQjLwknZeAPdZpraBh7KIZ+GVbdBo3yzz8sCINvO7Kj215CUGYANena" crossorigin="anonymous"></script>';
function embedded(req) {
  const ua=req.headers.get("user-agent")||"";
  return /TonestAndroid\//i.test(ua) ||
    (/AppleWebKit/i.test(ua)&&/(iPhone|iPad|iPod|Macintosh)/i.test(ua)&&!/Safari|CriOS|FxiOS|EdgiOS/i.test(ua));
}

export async function nativeTicket(req,env){
  if(req.method!=="POST"||!sameSite(req)||!embedded(req))return denied(403);
  const input=await limitedJson(req);
  const token=/^Bearer ([\w.-]{16,8192})$/i.exec(req.headers.get("authorization")||"")?.[1];
  if(!token||!NATIVE.has(input?.path))return denied(401);
  const native=await identify(env,token,true);
  if(native.status!==200)return denied(native.status);
  if(native.level<NATIVE.get(input.path))return denied(403);
  const id=randomId();
  const stub=await storeFor(env,"page",id);
  await stub.givePage(input.path);
  return reply(200,{ok:true},{"set-cookie":cookie(TICKET,id,30)});
}

function webviewLoader(path){
  // The existing native bridges seed sessionStorage at document start.
  // A reload after verification leaves the WebView's injected listeners intact.
  const html=`<!doctype html><html lang="ko"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>투네스트</title></head><body><p id="notice">로그인 확인 중…</p>
    <script nonce="__TN_NONCE__">
    (async()=>{
      const path=${JSON.stringify(path)};
      if(!(window.TonestBridge?.postMessage||window.webkit?.messageHandlers?.TonestBridge?.postMessage)){
        location.replace("/?next="+encodeURIComponent(path+location.search));return;
      }
      try{
        const key="tn_view_opening";
        if(Date.now()-Number(sessionStorage.getItem(key)||0)<5000)throw Error();
        const raw=sessionStorage.getItem("sb-vgwyhdqofjzqfajtolaj-auth-token");
        const token=JSON.parse(raw||"null")?.access_token;
        if(!token)throw Error();
        const r=await fetch("/api/native/page",{method:"POST",cache:"no-store",credentials:"same-origin",
          redirect:"error",headers:{"content-type":"application/json",authorization:"Bearer "+token},
          body:JSON.stringify({path})});
        if(!r.ok)throw Error();
        sessionStorage.setItem(key,String(Date.now()));
        location.reload();
      }catch{
        document.getElementById("notice").textContent="앱에서 로그인 상태와 권한을 확인한 뒤 다시 열어 주세요.";
      }
    })();
    </script></body></html>`;
  return htmlResponse(html,true);
}
export async function nativePage(req,env,path){
  if(!NATIVE.has(path)||!embedded(req)||req.method!=="GET")return null;
  const ticket=cookieId(req,TICKET);
  if(ticket){
    const stub=await storeFor(env,"page",ticket);
    if(await stub.takePage(path)){
      const res=await serveHtml(req,env,path,"native");
      res.headers.append("set-cookie",cookie(TICKET,"",0));
      return res;
    }
  }
  if(cookieId(req))return null;
  return webviewLoader(path);
}

function htmlResponse(html,locked=false){
  const headers=new Headers({"Content-Type":"text/html; charset=utf-8",
    "Cache-Control":"private, no-store","Pragma":"no-cache"});
  if(locked){
    const nonce=randomId();
    html=html.replaceAll('nonce="__TN_NONCE__"','nonce="'+nonce+'"');
    headers.set("Content-Security-Policy",[
      "default-src 'none'","base-uri 'none'","object-src 'none'","frame-ancestors 'none'",
      "form-action 'self'","script-src 'nonce-"+nonce+"'","script-src-attr 'none'",
      "style-src 'nonce-"+nonce+"'","img-src 'self' data:","font-src 'self'",
      "connect-src 'self'","upgrade-insecure-requests"
    ].join("; "));
    headers.set("X-Frame-Options","DENY");
    headers.set("Referrer-Policy","no-referrer");
  }
  return new Response(html,{headers});
}

export async function serveHtml(req,env,path,mode){
  // Fetch the exact allowlisted asset without forwarding cookies, conditional
  // headers or query input. Only known templates receive a CSP nonce.
  const asset=await env.ASSETS.fetch(new Request(new URL(path,req.url)));
  if(asset.status!==200)return denied(503);
  let html=await asset.text();
  if(mode==="web"){
    if(!html.includes(SDK)||!html.includes("window.supabase.createClient("))return denied(503);
    // Fail closed if the adapter cannot load. No legacy SDK fallback on web.
    html=html.replace(SDK,WEB_SDK+'<script src="/tn-web-session.js?v=1"></script>')
      .replaceAll("window.supabase.createClient(","window.TonestWeb.createClient(");
  }else if(mode==="native"){
    html=html.replace(SDK,'<script>sessionStorage.removeItem("tn_view_opening")</script>'+SDK);
  }
  return htmlResponse(html,mode==="auth");
}

export function harden(res,req){
  const headers=new Headers(res.headers);
  headers.set("Strict-Transport-Security","max-age=31536000");
  headers.set("X-Content-Type-Options","nosniff");
  headers.set("Permissions-Policy","camera=(), microphone=(), payment=(), usb=()");
  if(!headers.has("Referrer-Policy"))headers.set("Referrer-Policy","strict-origin-when-cross-origin");
  if(!headers.has("X-Frame-Options"))headers.set("X-Frame-Options","SAMEORIGIN");
  if(!headers.has("Content-Security-Policy")){
    // The existing collector OTP form posts its sealed state to the collector.
    const form=new URL(req.url).pathname.replace(/\/+$/,"")==="/realtime"
      ? " 'self' https://meta-direct-poc.tonest-admin.workers.dev" : " 'self'";
    headers.set("Content-Security-Policy","frame-ancestors 'self'; base-uri 'none'; object-src 'none'; form-action"+form+"; upgrade-insecure-requests");
  }
  return new Response(req.method==="HEAD"?null:res.body,{status:res.status,headers});
}
