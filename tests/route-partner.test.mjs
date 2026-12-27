import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source=readFileSync(new URL("../workers/coupang-camps/entry.js",import.meta.url),"utf8");
const calls=[];
const sandbox={URL,URLSearchParams,Request,Response,Headers,AbortSignal,
  WorkerEntrypoint:class {},fetch:async (url,options)=>{
    calls.push({url,options});return Response.json({rows:[]});
  }};
vm.runInNewContext(source.replace(/^import .+;\s*$/m,"")
  .replace("export default {","globalThis.worker = {").replaceAll("export class ","class ")+
  "\nglobalThis.partner=new RoutePartnerApi();",sandbox);
const api=sandbox.partner;
api.env={MAROOWELL_API_BASE:"https://partner.test",MAROOWELL_API_KEY:"server-only"};

test("only the partner binding can call the scoped Maroowell endpoints",async()=>{
  for(const [method,path] of [
    ["GET","subsubroutes?camp=A"],["GET","vendors/quick-search?q=one"],
    ["POST","subsubroutes"],["PATCH","subsubroutes/42"],["POST","route-master"]
  ]){
    const u="/api/v1/"+path;
    const r=await api.fetch(new Request("https://local"+u,{method,
      headers:{Authorization:"Bearer user",cookie:"private"},body:method==="GET"?undefined:"{}"}));
    assert.equal(r.status,200);
    const {url,options}=calls.at(-1);
    assert.equal(url,"https://partner.test"+u);
    assert.equal(options.method,method);
    assert.equal(options.headers.get("Authorization"),"Bearer server-only");
    assert.equal(options.headers.has("Cookie"),false);
    assert.equal(options.redirect,"error");
    assert.equal((await sandbox.worker.fetch(new Request("https://camps.test"+u,{method}),api.env)).status,404);
  }
});
test("the binding rejects deletes, vendor mutations and unrelated resources",async()=>{
  const count=calls.length;
  for(const [method,path] of [["DELETE","subsubroutes/42"],["POST","vendors"],["GET","vendors"],
    ["POST","vendors/quick-search"],["PATCH","subsubroutes/foo"],["GET","camps"],["GET","route-master"]]){
    assert.equal((await api.fetch(new Request("https://internal/api/v1/"+path,{method}))).status,404);
  }
  assert.equal(calls.length,count);
});
