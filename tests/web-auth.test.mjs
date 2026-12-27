import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {registerHooks} from 'node:module';
import vm from 'node:vm';

registerHooks({
  resolve(name,ctx,next) {
    return name === 'cloudflare:workers'
      ? {shortCircuit:true,url:'data:text/javascript,export class DurableObject { constructor(ctx,env){this.ctx=ctx;this.env=env} }'}
      : next(name,ctx);
  }
});
const {default:worker,TonestWebStore}=await import('../login-worker.js');
const origin='https://tonest-corp.com';
const sb='https://vgwyhdqofjzqfajtolaj.supabase.co';
const creds={email:'a@example.test',password:'synthetic example only'};
const access='mock-access-only-never-visible',refresh='fake-refresh-token-never-visible';
const user={id:'10000000-0000-4000-a000-000000000001',email:creds.email};
const response=(value,status=200)=>Response.json(value,{status});

function fixture(t){
  const profile={user_id:user.id,role:'super_admin',status:'active',app_only:false,display_name:'tester'};
  const objects=new Map(),calls=[];
  const env={
    SUPABASE_URL:sb,SUPABASE_PUBLISHABLE_KEY:'sb_publishable_'+'x'.repeat(40),
    ASSETS:{fetch:async req=>{
      const asset=new URL(req.url).pathname;
      if(!/^\/[a-z_.-]+$/i.test(asset))return new Response(null,{status:404});
      return new Response(fs.readFileSync(new URL('../public'+asset,import.meta.url)));
    }},
    WEB_SESSIONS:{getByName(name){
      if(!objects.has(name)){
        const data=new Map();
        const storage={async get(k){return structuredClone(data.get(k))},async put(k,v){data.set(k,structuredClone(v))},
          async delete(k){return data.delete(k)},async setAlarm(){},async deleteAll(){data.clear()}};
        objects.set(name,{data,stub:new TonestWebStore({storage},env)});
      }
      return objects.get(name).stub;
    }}
  };
  const control={fail:false,wrongPassword:false,invalid:false,ttl:3600};
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original});
  globalThis.fetch=async(input,init)=>{
    const r=new Request(input,init),u=new URL(r.url);calls.push(r);
    if(u.origin===sb && u.pathname==='/auth/v1/token'){
      if(control.wrongPassword)return response({error:'do not relay'},400);
      if(u.searchParams.get('grant_type')==='refresh_token')await new Promise(resolve=>setTimeout(resolve,10));
      return response({user,access_token:access,refresh_token:refresh,expires_in:control.ttl});
    }
    if(u.pathname==='/auth/v1/user')return control.invalid||r.headers.get('authorization')!=='Bearer '+access?response({},401):response(user);
    if(u.pathname==='/rest/v1/profiles')return control.fail?response({},500):response([profile]);
    if(u.pathname==='/auth/v1/logout')return new Response(null,{status:204});
    return response({ok:true});
  };
  const request=(path,opts={})=>{
    const method=opts.method||(opts.body?'POST':'GET');
    const headers={'sec-fetch-site':'same-origin','cf-connecting-ip':'192.0.2.8',...(method==='GET'?{}:{origin,'content-type':'application/json'}),...opts.headers};
    if(opts.cookie)headers.cookie=opts.cookie;
    if(opts.csrf)headers['x-tn-csrf']=opts.csrf;
    return worker.fetch(new Request(origin+path,{method,headers,body:opts.body?JSON.stringify(opts.body):undefined}),env,{waitUntil:p=>p.catch(()=>{})});
  };
  async function login(){
    const r=await request('/api/session/login',{body:creds});
    const body=await r.json();
    assert.equal(r.status,200,JSON.stringify(body));
    assert.equal(body.user.id,user.id);
    assert.doesNotMatch(JSON.stringify(body),/mock-access|fake-refresh|access_token|refresh_token|synthetic/);
    const header=r.headers.get('set-cookie');
    assert.match(header,/^__Host-tn_session=[A-Za-z0-9_-]{43};/);
    for(const flag of ['Secure','HttpOnly','Path=/','SameSite=Strict','Max-Age=43200'])assert.ok(header.includes(flag));
    assert.doesNotMatch(header,/Domain=/i);
    assert.ok(body.csrf_token);
    return {cookie:header.split(';')[0],csrf:body.csrf_token};
  }
  return {env,profile,request,login,calls,objects,control};
}

test('ordinary login has no browser token flow; homepage and business HTML require a session',async t=>{
  const {request}=fixture(t);
  const root=await request('/');
  assert.match(root.headers.get('strict-transport-security')||'',/max-age=31536000/);
  const html=await root.text();
  assert.doesNotMatch(html,/signInWithPassword|createClient|supabase-js/);
  assert.match(html,/\/api\/session\/login/);
  assert.equal((await request('/home')).status,302);
});

const pages=['home','realtime','tonest_schedule','route_info','coupang_camp','coupang_camp_map',
  'coupang_route_map','tonest_info','admin_access','tonest_account_upload','tonest_payout','zipcode_search','cleansing_history'];

test('strict per-response nonce, private cache, same-origin signup, public app and policy',async t=>{
  const {request,calls}=fixture(t);
  const seen=new Set();
  for(const name of ['/','/index.html','/signup','/']){
    const res=await request(name);
    const policy=res.headers.get('content-security-policy');
    const nonce=policy.match(/'nonce-([\w-]{43})'/)[1];
    assert(!seen.has(nonce));seen.add(nonce);
    assert.match(policy,/frame-ancestors 'none'/);
    assert.doesNotMatch(policy,/unsafe-inline|unsafe-eval/);
    assert.equal(res.headers.get('x-frame-options'),'DENY');
    assert.match(res.headers.get('cache-control'),/no-store/);
    const html=await res.text();
    assert.ok(html.includes('<script nonce="'+nonce+'">')&&html.includes('<style nonce="'+nonce+'">'));
    assert(!html.includes('__TN_NONCE__'));
  }
  for(const name of ['/app','/privacy','/auth-config','/app_version.json','/health'])
    assert.equal((await request(name)).status,200);
  assert.equal((await request('/signup',{body:creds,headers:{origin:'https://other.test'}})).status,403);
  assert.equal(calls.length,0);
});

test('all 13 browser pages guard GET and HEAD; authenticated templates require the server adapter',async t=>{
  const {login,request}=fixture(t);
  const auth=await login();
  for(const page of pages){
    const path='/'+page;
    for(const method of ['GET','HEAD']){
      const res=await request(path+'?q=a',{method});
      assert.equal(res.status,302);
      assert.equal(new URL(res.headers.get('location')).searchParams.get('next'),path+'?q=a');
    }
    const res=await request(path,auth);
    assert.equal(res.status,200,path);
    const html=await res.text();
    assert.match(html,/window\.TonestWeb\.createClient\(/);
    assert.doesNotMatch(html,/window\.supabase\.createClient\(/);
    assert(html.indexOf('/tn-web-session.js')>html.indexOf('@supabase/supabase-js@'));
    assert(html.indexOf('/tn-web-session.js')<html.indexOf('window.TonestWeb.createClient('));
    assert.match(res.headers.get('cache-control'),/no-store/);
    assert.doesNotMatch(html,/mock-access|fake-refresh/);
  }
  for(const path of ['/home.html','/unknown','/%68ome','/new-page'])assert.equal((await request(path)).status,404);
});

test('login only accepts same-origin JSON, rejects invalid credentials, limits retries and hides upstream errors',async t=>{
  const {control,request,calls}=fixture(t);
  for(const headers of [{origin:'https://other.test'},{'sec-fetch-site':'cross-site'},{origin:'null'},{'content-type':'text/plain'}]){
    const res=await request('/api/session/login',{body:creds,headers});
    assert.ok(res.status>=400);assert(!res.headers.has('set-cookie'));
  }
  assert.equal((await request('/api/session/login',{body:{...creds,padding:'a'.repeat(4500)}})).status,401);
  assert.equal(calls.length,0);
  control.wrongPassword=true;
  for(let i=0;i<10;i++){
    const res=await request('/api/session/login',{body:creds});
    assert.equal(res.status,401);
    assert.doesNotMatch(await res.text(),/relay/);
  }
  const blocked=await request('/api/session/login',{body:creds});
  assert.equal(blocked.status,429);assert.ok(+blocked.headers.get('retry-after')>0);
  assert.equal(calls.length,10);
});

test('driver, app-only, pending and suspended users have no browser session',async t=>{
  const {request,profile,calls}=fixture(t);
  for(const flags of [{role:'driver'},{app_only:true},{status:'pending'},{status:'suspended'},{role:'unknown'},{app_only:null}]){
    Object.assign(profile,{role:'admin',app_only:false,status:'active'},flags);
    const res=await request('/api/session/login',{body:creds});
    assert.equal(res.status,403);
    assert(!res.headers.has('set-cookie'));
    assert.match(calls.at(-1).url,/\/logout\?scope=local$/);
  }
});

test('permissions are rechecked before returning data, even after session issue',async t=>{
  const {request,profile,control,login}=fixture(t);
  const auth=await login();
  profile.role='team_leader';
  assert.equal((await request('/home',auth)).status,200);
  for(const p of ['/tonest_info','/admin_access','/tonest_payout','/tonest_account_upload','/zipcode_search','/cleansing_history','/api/web/admin/admin/me','/api/web/db/functions/v1/tonest-payout/access']){
    assert.equal((await request(p,auth)).status,403);
  }
  control.fail=true;
  assert.equal((await request('/home',auth)).status,503);
  control.fail=false;
  profile.app_only=true;
  assert.equal((await request('/api/web/routes/schedule-api/schedule/save',{...auth,body:{}})).status,403);
  profile.app_only=false;
  assert.equal((await request('/api/session/me',auth)).status,401);
  const again=await login();
  profile.status='suspended';
  assert.equal((await request('/home',again)).status,302);
  assert.equal((await request('/api/session/me',again)).status,401);
});

test('CSRF, same-origin requests, role paths, server credential replacement, local logout and invalidation',async t=>{
  const {request,calls,login}=fixture(t);
  const auth=await login();
  const write='/api/web/routes/schedule-api/schedule/save';
  for(const extra of [{csrf:''},{csrf:'incorrect'},{headers:{origin:'https://www.tonest-corp.com'}}]){
    assert.equal((await request(write,{...auth,...extra,body:{}})).status,403);
    assert.equal((await request('/api/session/logout',{...auth,...extra,body:{}})).status,403);
  }
  assert.equal((await request(write,{body:{}})).status,401);
  assert(!calls.some(c=>c.url.endsWith('/save')));
  for(const path of ['/api/web/db/auth/v1/user','/api/web/db/rest/v1/unlisted','/api/web/routes/schedule-api/schedule/save','/api/web/other/me']){
    assert.equal((await request(path,auth)).status,404);
  }
  const res=await request(write,{...auth,body:{rows:[]},headers:{authorization:'Bearer not-trusted',apikey:'not-trusted'}});
  assert.equal(res.status,200);
  const saved=calls.at(-1);
  assert.equal(saved.url,'https://route-info.tonest-admin.workers.dev/schedule-api/schedule/save');
  assert.equal(saved.headers.get('authorization'),'Bearer '+access);
  assert(!saved.headers.has('apikey')&&!saved.headers.has('cookie')&&!saved.headers.has('x-tn-csrf'));
  assert.deepEqual(await saved.json(),{rows:[]});
  const me=await request('/api/session/me',auth);
  assert.equal(me.status,200);
  assert.doesNotMatch(await me.text(),/mock-access|fake-refresh|access_token|refresh_token/);
  const out=await request('/api/session/logout',{...auth,body:{}});
  assert.match(out.headers.get('set-cookie'),/Max-Age=0/);
  assert.match(calls.at(-1).url,/\/logout\?scope=local$/);
  assert.equal((await request('/api/session/me',auth)).status,401);
});

test('parallel refresh is single-use, does not extend absolute expiry and cannot resurrect logout',async t=>{
  const {login,control,request,calls,objects}=fixture(t);
  control.ttl=20;
  const auth=await login();
  const ctx=[...objects.values()].find(c=>c.data.has('session'));
  const stop=ctx.data.get('session').until;
  control.ttl=300;
  const result=await Promise.all(Array.from({length:6},()=>request('/api/session/me',auth)));
  assert(result.every(r=>r.ok));
  assert.equal(calls.filter(r=>r.url.includes('grant_type=refresh_token')).length,1);
  assert.equal(ctx.data.get('session').until,stop);
  ctx.data.get('session').expiresAt=Date.now();
  const checking=request('/api/session/me',auth);
  await new Promise(r=>setTimeout(r,2));
  await request('/api/session/logout',{...auth,body:{}});
  await checking;
  assert(!ctx.data.has('session'));
  const fresh=await login();
  const live=[...objects.values()].find(c=>c.data.has('session'));
  live.data.get('session').until=Date.now()-1;
  assert.equal((await request('/api/session/me',fresh)).status,401);
});

const agents=['Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Mobile Safari/537.36 TonestAndroid/1.0.0',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'];
for(const [i,agent] of agents.entries())test((i?'iOS':'Android')+' keeps its own login and native role checks without minting a browser session',async t=>{
  const {profile,request,calls,objects}=fixture(t);
  Object.assign(profile,{role:'driver',app_only:true});
  const headers={'user-agent':agent,authorization:'Bearer '+access};
  const ticket=path=>request('/api/native/page',{body:{path},headers});
  const loader=await request('/route_info',{headers});
  const intro=await loader.text();
  assert.match(intro,/TonestBridge/);
  assert.doesNotMatch(intro,/window\.supabase\.createClient|signOut|removeItem\(/);
  assert.equal((await ticket('/tonest_schedule')).status,403);
  assert.equal((await ticket('/tonest_payout')).status,401);
  const result=await ticket('/route_info');
  const cookie=result.headers.get('set-cookie').split(';')[0];
  assert.match(cookie,/^__Host-tn_page=/);
  const res=await request('/route_info',{headers,cookie});
  assert.match(await res.text(),/window\.supabase\.createClient/);
  assert.doesNotMatch(await (await request('/route_info',{headers,cookie})).text(),/window\.supabase\.createClient/);
  assert.equal((await request('/api/session/me',{headers,cookie})).status,401);
  assert(![...objects.values()].some(c=>c.data.has('session')));
  assert(!calls.some(c=>c.url.includes('logout')||c.url.includes('grant_type')));
  profile.status='suspended';
  assert.equal((await ticket('/route_info')).status,403);
});

test('blank user agent, invalid native token and missing CSRF cannot establish browser or app access',async t=>{
  const {request,control}=fixture(t);
  const body={path:'/home'};
  assert.equal((await request('/api/native/page',{body,headers:{authorization:'Bearer '+access}})).status,403);
  control.invalid=true;
  assert.equal((await request('/api/native/page',{body,headers:{'user-agent':agents[0],authorization:'Bearer '+access}})).status,401);
  assert.equal((await request('/api/session/me')).status,401);
});

test('web adapter discards the legacy credential and requires a server session for API, DB and storage requests',async t=>{
  const {request,login}=fixture(t);
  const auth=await login();
  const seen=[],removed=[];
  const storage={removeItem:key=>removed.push(key)};
  let clientOptions;
  const window={
    addEventListener(){},sessionStorage:storage,localStorage:storage,
    supabase:{createClient(url,key,opts){
      clientOptions=opts;
      return {from(){},rpc(){},storage:{}};
    }},
    async fetch(input,init={}){
      const url=new URL(input instanceof Request?input.url:input,origin);
      const headers=new Headers(init.headers||{});
      seen.push({url,headers,init});
      return request(url.pathname+url.search,{method:init.method||'GET',cookie:auth.cookie,
        headers:Object.fromEntries(headers),body:init.body?JSON.parse(init.body):null});
    }
  };
  const script=fs.readFileSync('public/tn-web-session.js','utf8');
  vm.runInNewContext(script,{window,Headers,Request,URL,document:{addEventListener(){}},location:new URL('/home',origin)});
  const sdk=window.TonestWeb.createClient(sb,'public-key',{auth:{persistSession:true}});
  assert.equal(clientOptions.auth.persistSession,false);
  assert.equal(clientOptions.auth.autoRefreshToken,false);
  assert.equal(clientOptions.auth.detectSessionInUrl,false);
  assert(removed.every(key=>key==='sb-vgwyhdqofjzqfajtolaj-auth-token'));
  const session=(await sdk.auth.getSession()).data.session;
  assert.equal(session.refresh_token,null);
  assert.equal(session.access_token,'COOKIE_SESSION');
  for(const url of [sb+'/rest/v1/profiles',sb+'/functions/v1/tonest-payout/access',
    'https://route-info.tonest-admin.workers.dev/schedule-api/config',
    'https://coupang-camps.tonest-admin.workers.dev/camps',
    'https://meta-direct-poc.tonest-admin.workers.dev/collector/status',
    'https://route.tonest-admin.workers.dev/routes','https://tonest-info.tonest-admin.workers.dev/api/info',
    origin+'/admin/users?limit=10']){
    const r=await window.fetch(url,{headers:{authorization:'Bearer COOKIE_SESSION',apikey:'public'},credentials:'omit'});
    const entry=seen.at(-1);
    assert.equal(r.status,200,url);
    assert.equal(entry.url.origin,origin);
    assert.match(entry.url.pathname,/^\/api\/web\//);
    assert.equal(entry.headers.get('x-tn-csrf'),auth.csrf);
    assert(!entry.headers.has('authorization')&&!entry.headers.has('apikey'));
    assert.equal(entry.init.credentials,'same-origin');
    assert.equal(entry.init.redirect,'error');
  }
  assert.equal(await window.TonestWeb.user().then(x=>x.role),'super_admin');
  await sdk.auth.signOut();
  assert.equal((await request('/api/session/me',auth)).status,401);
});

test('service routes preserve upload bodies and block redirects, credentials, and upstream cookie headers',async t=>{
  const {login,env}=fixture(t);
  const auth=await login();
  let sent;
  env.ROUTE_API={async fetch(r){sent=r;return Response.json({ok:true},{headers:{'set-cookie':'other=redacted','x-internal':'hidden'}})}};
  const post=async()=>{
    const form=new FormData();
    form.append("file",new Blob(["x"]),"test.xlsx");
    const req=new Request(origin+'/api/web/routes/schedule-api/schedule/meta/upload-excel',{
      method:'POST',headers:{origin,cookie:auth.cookie,'x-tn-csrf':auth.csrf},body:form});
    return worker.fetch(req,env);
  };
  const res=await post();
  assert.equal(res.status,200);
  assert(!res.headers.has('set-cookie')&&!res.headers.has('x-internal'));
  assert.equal((await sent.formData()).get('file').name,'test.xlsx');
  assert.equal(sent.redirect,'manual');
  assert.equal(sent.headers.get('origin'),origin);
  assert(!sent.headers.has('cookie'));
  env.ROUTE_API={async fetch(){return Response.redirect('https://example.test/',307)}};
  assert.equal((await post()).status,502);
});

test('successful re-login replaces the old cookie and invalidates its CSRF token',async t=>{
  const {login,request}=fixture(t);
  const first=await login();
  const next=await request('/api/session/login',{cookie:first.cookie,body:creds});
  const cookie=next.headers.get('set-cookie').split(';')[0];
  assert.notEqual(cookie,first.cookie);
  assert.equal((await request('/api/session/me',first)).status,401);
  assert.equal((await request('/api/session/me',{cookie})).status,200);
  assert.equal((await request('/api/web/routes/me',{cookie,csrf:first.csrf})).status,403);
});

test('route maps require a session and CSRF and permit only the scoped vendor API',async t=>{
  const {request,calls,login,profile}=fixture(t);
  profile.role='team_leader';
  const session=await login();
  const root='/api/web/routes/map';
  assert.equal((await request(root+'/vendors?q=example')).status,401);
  for(const [path,method] of [['/vendors?q=example','GET'],['/routes?camp=test','GET'],['/routes','POST'],['/routes/42','PATCH']]){
    const options={...session,method,body:method==='GET'?undefined:{vendor_2w_id:null}};
    assert.equal((await request(root+path,{...options,csrf:''})).status,403);
    assert.equal((await request(root+path,options)).status,200);
    assert.equal(calls.at(-1).url,'https://route-info.tonest-admin.workers.dev/map'+path);
  }
  for(const [path,method] of [[root+'/vendors','POST'],[root+'/routes/42','DELETE'],
     [root+'/routes/0','PATCH'],['/api/web/map/routes/42','PATCH'],['/api/web/map/routes','POST']]){
    assert.equal((await request(path,{...session,method,body:{}})).status,404);
  }
});
