import { PROJECT,config } from "./identity.js";
import { authorize, denied, sameSite } from "./session.js";

// Explicit web contracts. The browser can neither choose an upstream URL nor
// supply credentials. Upstreams retain their own role checks and Supabase RLS.
const targets = new Map([
  ["db",[PROJECT]],
  ["admin",["https://tonest-corp.com"]],
  ["camps",["https://coupang-camps.tonest-admin.workers.dev","CAMP_API"]],
  ["routes",["https://route-info.tonest-admin.workers.dev","ROUTE_API"]],
  ["map",["https://route.tonest-admin.workers.dev"]],
  ["people",["https://tonest-info.tonest-admin.workers.dev"]],
  ["live",["https://meta-direct-poc.tonest-admin.workers.dev","LIVE_API"]]
]);

// Minimum role: team leader 30, admin 60, super admin 90.
const rules = [
  ["GET",30,/^db\/rest\/v1\/(profiles|tonest_schedule|tonest_info|meta_realtime_(batch|current|fresh_current|final))$/],
  ["POST",30,/^db\/rest\/v1\/rpc\/tn_meta_collector_state$/],
  ["GET",60,/^db\/rest\/v1\/tonest_document_types$/],
  ["GET POST PATCH DELETE",60,/^db\/rest\/v1\/tonest_info_documents$/],
  ["POST",60,/^db\/storage\/v1\/object\/(sign\/)?tonest-info-documents\/[\w.-]+\/[\w.-]+\/[\w.-]+$/],
  ["DELETE",60,/^db\/storage\/v1\/object\/tonest-info-documents$/],
  ["POST",90,/^db\/rest\/v1\/rpc\/tn_account_upload_revision$/],
  ["GET",90,/^db\/functions\/v1\/tonest-payout\/(access|preview|month|statement-seal)$/],
  ["POST",90,/^db\/functions\/v1\/tonest-payout\/(command|calculate|check)$/],
  ["GET",90,/^admin\/admin\/(me|users)$/],
  ["POST",90,/^admin\/admin\/user\/(apply|confirm-email)$/],
  ["GET",60,/^people\/api\/info$/],
  ["POST",60,/^people\/api\/info\/save-all$/],
  ["GET",30,/^camps\/(me|camps)$/],
  ["POST",30,/^camps\/camps\/batch$/],
  ["POST",90,/^camps\/camps\/reconcile$/],
  ["GET",90,/^camps\/(cleansing-history(\/meta)?|zipcode\/(polygon|buildings|stats))$/],
  ["POST",90,/^camps\/zipcode\/terrain$/],
  ["GET",30,/^(map|routes)\/(me|routes)$/],
  ["GET",30,/^routes\/camps$/],
  ["POST",30,/^routes\/routes$/],
  ["PATCH DELETE",30,/^routes\/routes\/-?\d+$/],
  ["DELETE",30,/^map\/routes\/[1-9]\d*$/],
  ["GET",30,/^routes\/map\/(routes|vendors)$/],
  ["POST",30,/^routes\/map\/routes$/],
  ["PATCH",30,/^routes\/map\/routes\/[1-9]\d*$/],
  ["POST",30,/^routes\/(from-map|routes\/-?\d+\/sync)$/],
  ["GET",30,/^routes\/schedule-api\/(me|config|schedule\/(week|attendance|info-accounts|update-status|meta\/(current|workflow)))$/],
  ["POST",30,/^routes\/schedule-api\/schedule\/(save|update-status|meta\/(sync-confirm|upload-excel|continue))$/],
  ["GET",30,/^live\/collector\/status$/],
  ["POST",30,/^live\/(collector\/(check|control|run)|login-send-code|test-db)$/]
];

export async function gateway(req,env,url){
  if(!sameSite(req))return denied(403);
  const route=url.pathname.slice("/api/web/".length);
  const rule=rules.find(([methods,,pattern])=>methods.split(" ").includes(req.method)&&pattern.test(route));
  if(!rule)return denied(404,"unavailable_route");
  const auth=await authorize(req,env);
  if(auth.status!==200)return denied(auth.status,auth.error);
  if(auth.level<rule[1])return denied(403);
  // Bind reads too: a stale tab may not act as the next signed-in user.
  if(req.headers.get("x-tn-csrf")!==auth.row.csrf)return denied(403,"csrf_failed");

  const index=route.indexOf("/");
  const service=route.slice(0,index);
  const [base,binding]=targets.get(service);
  const dest=new URL(base+route.slice(index)+url.search);
  if(dest.origin!==base)return denied(400);

  const headers=new Headers({authorization:"Bearer "+auth.row.accessToken});
  for(const name of ["content-type","range","range-unit","prefer","x-upsert"]){
    if(req.headers.has(name))headers.set(name,req.headers.get(name));
  }
  const accept=req.headers.get("accept");
  if(accept?.startsWith("application/vnd.pgrst.object+json"))headers.set("accept","application/vnd.pgrst.object+json");
  else headers.set("accept","application/json");
  if(service==="db")headers.set("apikey",config(env).key);
  else headers.set("origin","https://tonest-corp.com");
  const upload=route.endsWith("/upload-excel")||route.startsWith("db/storage/");
  const size=Number(req.headers.get("content-length"));
  if(size>(upload?32:24)*1024*1024)return denied(413);
  if(req.body){
    const type=headers.get("content-type")||"";
    if(!/^application\/json(?:;|$)/i.test(type)&&
        !(upload&&/^multipart\/form-data;/i.test(type)))return denied(415);
  }
  const out=new Request(dest,{method:req.method,headers,body:req.body,duplex:"half",redirect:"manual",
    signal:AbortSignal.timeout(95000),cache:"no-store"});
  const res=binding&&env[binding]?await env[binding].fetch(out):await fetch(out);
  if(res.status>=300&&res.status<400)return denied(502,"redirect_denied");
  // Never propagate Set-Cookie, Location, internal headers or active content.
  const responseHeaders=new Headers({
    "content-type":route==="live/login-send-code"?"text/plain; charset=utf-8":"application/json; charset=utf-8",
    "cache-control":"private, no-store","x-content-type-options":"nosniff"
  });
  for(const name of ["content-range","range-unit","retry-after","preference-applied"]){
    if(res.headers.has(name))responseHeaders.set(name,res.headers.get(name));
  }
  return new Response(res.body,{status:res.status,headers:responseHeaders});
}
