import { DurableObject } from "cloudflare:workers";
import { LIFETIME, tokens, upstream } from "./identity.js";

// Each random session, throttle bucket and one-time native page ticket is its own
// private Durable Object. RPC is exposed only through the binding in this Worker.
export class TonestWebStore extends DurableObject {
  async ready() {
    await this.ctx.storage.get("health");
    return true;
  }
  async issue(record) {
    const until=Date.now()+LIFETIME*1000;
    if(await this.ctx.storage.get("session"))throw new Error("existing_session");
    await this.ctx.storage.setAlarm(until);
    await this.ctx.storage.put("session",{...record,until});
    return until;
  }
  async read() {
    const value=await this.ctx.storage.get("session");
    if(!value)return null;
    if(value.until<=Date.now()){await this.revoke();return null}
    return value;
  }
  async fresh() {
    const row=await this.read();
    if(!row||row.expiresAt>Date.now()+60000)return row;
    // Parallel requests must not consume a rotating refresh token more than once.
    if(!this.refreshing)this.refreshing=this.#rotate(row).finally(()=>{this.refreshing=null});
    return this.refreshing;
  }
  async #rotate(row) {
    const result=await upstream(this.env,"/auth/v1/token?grant_type=refresh_token",null,
      {refresh_token:row.refreshToken});
    if([400,401,403].includes(result.status)){await this.revoke();return null}
    if(!result.ok)throw new Error("refresh_unavailable");
    const next=tokens(result.data);
    if(next.userId!==row.userId){await this.revoke();return null}
    // An in-flight refresh must not recreate a logged-out session.
    const current=await this.read();
    if(!current||current.refreshToken!==row.refreshToken)return null;
    const updated={...current,...next};
    await this.ctx.storage.put("session",updated);
    return updated;
  }
  async revoke(){await this.ctx.storage.delete("session")}
  async attempt(){
    const now=Date.now();
    let rate=await this.ctx.storage.get("rate");
    if(!rate||now>=rate.until)rate={count:0,until:now+15*60000};
    if(rate.count>=10)return Math.ceil((rate.until-now)/1000);
    rate.count++;
    await this.ctx.storage.put("rate",rate);
    await this.ctx.storage.setAlarm(rate.until);
    return 0;
  }
  async resetAttempts(){await this.ctx.storage.delete("rate")}
  // No native access/refresh tokens are stored. The ticket only opens the
  // requested static HTML once, never a web API or a browser session.
  async givePage(path){
    const until=Date.now()+30000;
    await this.ctx.storage.setAlarm(until);
    await this.ctx.storage.put("page",{path,until});
  }
  async takePage(path){
    const ticket=await this.ctx.storage.get("page");
    if(!ticket||ticket.path!==path||ticket.until<=Date.now())return false;
    return await this.ctx.storage.delete("page");
  }
  async alarm(){
    for(const key of ["session","page","rate"]){
      const record=await this.ctx.storage.get(key);
      if(!record)continue;
      if(record.until<=Date.now())await this.ctx.storage.delete(key);
      else await this.ctx.storage.setAlarm(record.until);
    }
  }
}
