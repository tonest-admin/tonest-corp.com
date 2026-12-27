import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const workerPath=new URL('../workers/coupang-camps/entry.js',import.meta.url);
const source=fs.readFileSync(fs.existsSync(workerPath)?workerPath:new URL('./entry.js',import.meta.url),'utf8');
const env={SUPABASE_URL:'https://db.example',SUPABASE_SERVICE_ROLE:'mock-server',SUPABASE_PUBLISHABLE_KEY:'mock-public'};
function harness({active=true,missing=false}={}) {
  const calls=[];
  const sandbox={WorkerEntrypoint:class{},Request,Response,Headers,URL,URLSearchParams,console:{error(){}},
    async fetch(input,options) {
      const url=new URL(input);
      assert.equal(url.origin,env.SUPABASE_URL);
      calls.push(url.pathname);
      if(url.pathname==='/auth/v1/user')return Response.json({id:'mock-user'});
      assert.equal(options.headers.get('authorization'),'Bearer mock-server');
      if(url.pathname==='/rest/v1/profiles')return Response.json([{status:active?'active':'pending',role:'driver'}]);
      if(url.pathname==='/rest/v1/camps_mirror')return Response.json([{source_payload:{camp:'web',address:'kept'}}]);
      assert.equal(url.pathname,'/rest/v1/rpc/tn_numbering_camp_payloads');
      assert.equal(url.searchParams.get('limit'),'1000');
      if(missing)return Response.json({message:'projection not available'},{status:503});
      return Response.json([{source_payload:{camp:'first',code:'A'}},{source_payload:{camp:'second',code:'B',numbering_url:'https://forms.gle/current'}}]);
    }};
  vm.runInNewContext(source.replace(/^import .+;\s*$/m,'').replace('export default {','globalThis.worker = {').replaceAll('export class ','class '),sandbox);
  const get=(extra={},query='limit=1000')=>sandbox.worker.fetch(new Request('https://test.example/camps?'+query,
    {headers:{Authorization:'Bearer mock-driver',...extra}}),env,{});
  return {calls,get};
}
test('Native /camps reads the projected data, filters, web keeps the complete mirror',async()=>{
  const {calls,get}=harness();
  const native=await get({},'camp=second&limit=1');
  assert.equal(native.status,200);
  assert.deepEqual((await native.json()).rows,[{camp:'second',code:'B',numbering_url:'https://forms.gle/current'}]);
  assert.equal(native.headers.get('Cache-Control'),'no-store');
  const web=await get({Origin:'https://tonest-corp.com'});
  assert.deepEqual((await web.json()).rows,[{camp:'web',address:'kept'}]);
  assert.deepEqual(calls,['/auth/v1/user','/rest/v1/profiles','/rest/v1/rpc/tn_numbering_camp_payloads','/auth/v1/user','/rest/v1/profiles','/rest/v1/camps_mirror']);
});
test('Every projection retains original authentication and role checks',async()=>{
  const {calls,get}=harness({active:false});
  assert.equal((await get({Authorization:''})).status,401);
  assert.equal((await get()).status,403);
  assert.equal((await get({Origin:'https://tonest-corp.com'})).status,403);
  assert.ok(!calls.some(path=>path.includes('camps_mirror')||path.includes('/rpc/')));
});
test('A read failure never silently reuses an obsolete URL',async()=>{
  const {calls,get}=harness({missing:true});
  assert.equal((await get()).status,500);
  assert.ok(!calls.includes('/rest/v1/camps_mirror'));
});
