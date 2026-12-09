// TO:NEST corporate seal is supplied only through a private server secret.
/** TO:NEST settlement v2.0.0 -- complete Cloudflare Module Worker.
 * No browser-supplied totals are accepted. Sources are read and results calculated here.
 * Required secrets: SUPABASE_SERVICE_ROLE_KEY; public vars: SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY.
 */
export const ENGINE = 'tn-payout-2.8.0';
const K = {delivery:'\ubc30\uc1a1',manual:'\uc218\uae30\ubc18\uc601',retro:'\ubc18\ud488(\uc804\uc6d4\uc18c\uae09)',
 fresh:'\uc7ac\uc0ac\uc6a9\ud3ec\uc7a5\uc7ac \ud68c\uc218 \uc778\uc13c\ud2f0\ube0c',loss:'\ubd84\uc2e4\ud30c\uc190',
 uncontracted:'\ubbf8\uacc4\uc57d \ub77c\uc6b0\ud2b8',holiday:'\ucd94\uc11d \ud504\ub85c\ubaa8\uc158',
 company:'\uc601\uc5c5\uc810 \uc218\uc218\ub8cc',individual:'\uac1c\ubcc4',fixed:'\uace0\uc815',backup:'\ubc31\uc5c5',night:'\uc2ec\uc57c',day:'\uc8fc\uac04'};
const U=1000000n;
export function money(value){
 if(value===null||value===undefined||value==='')return 0n;
 const s=String(value).replace(/[,\s\u20a9\uc6d0]/g,'');
 if(!/^-?\d+(?:\.\d{1,6})?$/.test(s))throw new Error('INVALID_NUMBER:'+String(value).slice(0,40));
 const neg=s[0]==='-', [a,b='']=(neg?s.slice(1):s).split('.');
 return (BigInt(a)*U+BigInt(b.padEnd(6,'0')))*(neg?-1n:1n);
}
function n(v){return Number(v)/1e6;}
function num(v){return Number(v||0);}
function count(v){const x=Number(v||0);if(!Number.isSafeInteger(x)||Math.abs(x)>1e8)throw new Error('INVALID_QUANTITY');return x;}
function floorDiv(a,b){return a>=0n?a/b:-((-a+b-1n)/b);}
function roundDiv(a,b,even=false){const sign=a<0n?-1n:1n,x=a<0n?-a:a,q=x/b,r=x%b;return sign*(q+(r*2n>b||(r*2n===b&&(!even||q%2n===1n))?1n:0n));}
export function bankerVatUnit(v){return roundDiv(money(v)*11n,10n*U,true)*U;}
const min0=x=>x<0n?0n:x;
const wholeWon=v=>roundDiv(v,U)*U;
function wonPart(v,i,k){return part(roundDiv(v,U),i,k)*U;}
export const isBaPlate=v=>/배\d{4}$/.test(String(v??'').replace(/[\s-]/g,''));
// Deterministic micro-unit remainder distribution; totals are conserved for signed values.
function part(v,i,k){const sign=v<0n?-1n:1n,x=v*sign,b=BigInt(k);return sign*(x/b+(BigInt(i)<x%b?1n:0n));}
const qadd=(a,b)=>n(money(a)+money(b));
// Immutable calculation snapshots: enrich only exact matching source rows for older reports.
function lossMetadata(row,index=0,total=1){
 const qty=row.loss_damage_count==null?null:n(part(BigInt(count(row.loss_damage_count))*U,index,total));
 return {type:row.loss_damage_type??'',detail:row.loss_damage_detail??'',product:row.product_name??'',count:qty};
}
export function enrichSavedLossDetails(payload,rows){
 const byKey=new Map();
 for(const r of rows||[]){if(!r.row_key)continue;const a=byKey.get(r.row_key)||[];a.push(r);byKey.set(r.row_key,a);}
 for(const line of payload?.details||[]){
  if(!line.is_loss||line.loss_metadata)continue;
  const matches=byKey.get(line.row_key)||[],row=matches.find(r=>String(r.row_id)===String(line.row_id))||(matches.length===1?matches[0]:null);
  if(row)line.loss_metadata=lossMetadata(row,Math.max(0,Number(line.split_index||1)-1),Number(line.split_count||1));
 }
 return payload;
}
export const normId=v=>String(v||'').split('/')[0].replace(/\s+/g,'').toLowerCase().replace(/@df$/,'');
const camp=v=>String(v||'').replace(/[\s_]/g,'').toUpperCase();
const wave=v=>['\uc57c\uac04','\uc2ec\uc57c','2W'].includes(String(v||''))?K.night:String(v||'');
function requiredMonth(value){if(!/^20\d{2}-(0[1-9]|1[0-2])$/.test(value||''))throw new HttpError(400,'INVALID_MONTH');return value;}
export function period(month){requiredMonth(month);const [y,m]=month.split('-').map(Number);const start=new Date(Date.UTC(y,m-2,26));return{from:start.toISOString().slice(0,10),to:`${month}-25`};}
function canonical(v){if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';if(v&&typeof v==='object')return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';return JSON.stringify(v);}
async function digest(v){const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(v)));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');}

// Same row amount, commission, insurance, and team bonus rules as public/dragon_car_pay.
// The original transaction rows and tonest_info are the only inputs.
// Full vendor revenue is preserved. 'allocated' means already divided.
function dragonPayRow(row){
 const numeric=v=>{const n=Number(String(v??'').replace(/[₩원,%\s]/g,'').replace(/,/g,''));return Number.isFinite(n)?n:0;};
 const won=v=>Math.round(Number(v)||0),half=row.split_mode==='half',share=v=>half?won(v/2):v;
 const rawParcel=numeric(row.parcel),rawReturn=numeric(row.return_count),q=numeric(row.price)*(rawParcel+rawReturn);
 const rawBase=won(q>0?q:numeric(row.amount)),rawFresh=won(numeric(row.freshbag_amount));
 const rawLoss=(row.subtractions||[]).reduce((a,s)=>a+won(numeric(s.amount)),0);
 const base=share(rawBase),freshbag=share(rawFresh),loss=share(rawLoss);
 return {parcel:half?rawParcel/2:rawParcel,return_count:half?rawReturn/2:rawReturn,raw_parcel:rawParcel,raw_return:rawReturn,base,freshbag,loss,amount:base+freshbag-loss,source_receipt:rawBase+rawFresh-rawLoss,split_mode:row.split_mode||'none',split_count:half||row.split_mode==='allocated'?2:1};
}
export function calculateDragon(rows,drivers){
 const clean=v=>String(v??'').trim(),compact=v=>clean(v).replace(/\s+/g,'');
 const numeric=v=>{const n=Number(String(v??'').replace(/[₩원,%\s]/g,'').replace(/,/g,''));return Number.isFinite(n)?n:0;};
 const won=v=>Math.round(Number(v)||0);
 const zero=new Set(),leader=null; // No source-company personal exceptions.
 const parseRate=v=>{const raw=clean(v);if(!raw)return 0.08;if(/^0+(\.0+)?%?$/.test(raw))return 0;let n=numeric(raw);if(raw.includes('%')||n>1)n/=100;return Math.max(0,n);};
 const taxIssued=v=>typeof v==='boolean'?v:typeof v==='number'?v!==0:['발행','발행완료','완료','o','y','yes','true','1','issued'].includes(compact(v).toLowerCase())||(!compact(v).includes('미발행')&&compact(v).includes('발행')&&!['미발행','무','x','n','no','false','0','notissued','미완료'].includes(compact(v).toLowerCase()));
 const byName=new Map();
 for(const d of drivers){const key=compact(d.person_name),list=byName.get(key)||[];list.push(d);byName.set(key,list);}
 const groups=new Map();
 for(const row of rows){
  const name=clean(row.driver_name??row.delivery_driver)||'미지정 기사';
  const p=dragonPayRow(row);
  if(!groups.has(name))groups.set(name,{name,receipt:0,source_receipt:0,issued:0,rows:0,base:0,freshbag:0,loss:0,losses:[]});
  const g=groups.get(name);g.base+=p.base;g.freshbag+=p.freshbag;g.loss+=p.loss;
  g.losses.push(...(row.subtractions||[]).map(s=>({...s,date:row.date,camp:row.camp,amount:row.split_mode==='half'?Number(s.amount||0)/2:s.amount})));
  g.receipt+=p.amount;g.source_receipt+=p.source_receipt;g.issued+=taxIssued(row.tax_invoice)?p.amount:0;g.rows++;
 }
 const result=[];
 for(const g of groups.values()){
  const matches=byName.get(compact(g.name))||[],d=matches.length===1?matches[0]:null;
  const rate=zero.has(compact(g.name))?0:parseRate(d?.dragon_car_commission);
  const flag=compact(d?.employment_accident_insurance).toLowerCase();
  const insuranceOn=!flag||!['x','n','no','false','0','미가입','없음','제외','미적용'].includes(flag);
  const supply=won(g.issued/1.1),commission=won(g.base*rate),insurance=insuranceOn?won(supply*0.0168):0;
  result.push({...g,driver_id:d?String(d.pk_id):null,match_count:matches.length,rate,commission,insurance,team_bonus:0,gross:g.receipt-commission,paid:g.receipt-commission-insurance});
 }
 const bonus=won(result.filter(g=>compact(g.name)!==leader).reduce((a,g)=>a+Math.max(0,g.commission-g.insurance),0)*0.5);
 for(const g of result)if(compact(g.name)===leader){g.team_bonus=bonus;g.gross+=bonus;g.paid+=bonus;}
 return result;
}


export function dragonStatements(input){
 const rows=input.dragon_reference||[],drivers=input.drivers||[],compact=v=>String(v??'').replace(/\s+/g,'');
 return calculateDragon(rows,drivers).filter(g=>g.driver_id).map(g=>{
  const items=rows.filter(r=>String(r.driver_name??r.delivery_driver??'').trim()===g.name).map(r=>{
   const p=dragonPayRow(r);
   return {...p,row_id:r.id,source_id:r.source_id||'',date:r.date,camp:r.camp,wave:r.wave,route:r.route,price:r.price,quantity:p.parcel+p.return_count,tax_invoice:r.tax_invoice===true};
  }).sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  const issued=g.issued+g.team_bonus,supply=Math.round(issued/1.1);
  return {...g,items,issued,supply,vat:issued-supply,unissued:g.receipt-g.issued,total:g.receipt+g.team_bonus};
 });
}
export function calculate(input){
 requiredMonth(input.month);
 const p=period(input.month), cfg=input.settings||{}, drivers=input.drivers||[], rows=input.rows||[];
 if(rows.length>50000)throw new Error('SOURCE_ROW_LIMIT_EXCEEDED');
 const errors=[],warnings=[],issueKeys=new Set(), details=[],groups=new Map();
 const add=(code,driver_id=null,detail='',blocking=true)=>{
  const key=[code,driver_id,detail].join('|');if(issueKeys.has(key))return;issueKeys.add(key);
  (blocking?errors:warnings).push({code,driver_id,detail:String(detail).slice(0,500)});
 };
 if(!rows.length)add('NO_SOURCE_ROWS');
 const byPk=new Map(drivers.map(d=>[String(d.pk_id),d]));
 const primary=new Map(),aliases=new Map();
 const put=(map,id,d)=>{if(!id)return;const a=map.get(id)||[];if(!a.includes(String(d.pk_id)))a.push(String(d.pk_id));map.set(id,a);};
 for(const d of drivers){put(primary,normId(d.coupang_id),d);for(const a of d.alias_ids||[])put(aliases,normId(a),d);}
 function getGroup(id){
  if(groups.has(id))return groups.get(id);
  const d=byPk.get(id);
  if(!d)throw new Error('DRIVER_NOT_FOUND');
  const g={id,master:d,name:d.person_name||d.coupang_id, camp:d.camp_code||'',wave:d.wave||'',ids:new Set(),days:new Set(),external:null,
   rawDelivery:0,rawReturn:0,delivery:0,returns:0,uncontractedQty:0,manualParcel:0,
   rawSupply:0n,rawLoss:0n,deliveryPay:0n,returnPay:0n,freshPay:0n,uncontractedPay:0n,promo:0n,management:0n,
   loss:0n,license:0n,insurance:0n,employerInsurance:0n,externalPaid:0n,externalInsurance:0n,extraPay:0n};
  groups.set(id,g);return g;
 }
 const rules=(input.assignments||[]).map(r=>({...r,source_id:normId(r.source_id),delivery_date:r.delivery_date??r.date_from??null}));
 const ruleKey=(id,date)=>id+'|'+(date||'');
 const byDay=new Map();
 for(const r of rules){const key=ruleKey(r.source_id,r.delivery_date),a=byDay.get(key)||[];a.push(r);byDay.set(key,a);}
 const heroes=new Map(rules.filter(r=>r.target_kind==='heroes').map(r=>[String(r.id),{id:String(r.id),source_id:r.source_id,date:r.delivery_date,company:r.vendor_company,bank:r.vendor_bank,account:r.vendor_account,payable:n(money(r.vendor_amount)),rows:0,delivery:0,return:0,camps:[],routes:[]}]));
 const heroSums=new Map(), seenSplit=new Set();
 function resolveRule(hits,id,date){
  if(!hits.length)return undefined;
  const targets=new Set(hits.map(r=>r.target_kind==='company'?'company':r.target_kind==='heroes'?'heroes:'+r.id:r.target_kind==='split'?'split:'+r.id:String(r.target_driver_id)));
  if(targets.size!==1){add('ASSIGNMENT_CONFLICT',null,id+' / '+(date||'월 전체'));return null;}
  const target=[...targets][0];
  if(!target.startsWith('heroes:')&&!target.startsWith('split:')&&target!=='company'&&!byPk.has(target)){add('ASSIGNMENT_DRIVER_MISSING',target,id);return null;}
  return {target,rule_id:hits[0].id||null,rule:hits[0]};
 }
 function baseOwner(id){
  if(id===normId(K.company))return {target:'company',rule_id:null};
  const monthly=resolveRule(byDay.get(ruleKey(id,null))||[],id,null);
  if(monthly!==undefined)return monthly;
  const candidates=primary.get(id)||aliases.get(id)||[];
  if(candidates.length===1)return{target:candidates[0],rule_id:null};
  add(candidates.length?'AMBIGUOUS_OWNER':'UNMATCHED_OWNER',null,id||'(empty ID)');return null;
 }
 function owner(row){
  const id=normId(row.id),day=row.delivery_date;
  if(id===normId(K.company))return baseOwner(id);
  const daily=day?resolveRule(byDay.get(ruleKey(id,day))||[],id,day):undefined;
  if(daily===null)return null;
  if(daily?.rule?.target_kind==='split'){
   const base=baseOwner(id), extra=(daily.rule.split_driver_ids||[]).map(String);
   if(!base||!byPk.has(base.target)||extra.length<1||extra.length>19||new Set(extra).size!==extra.length||extra.includes(base.target)||extra.some(x=>!byPk.has(x))){
    add('SPLIT_INVALID_PARTICIPANTS',null,id+' / '+day);return null;
   }
   seenSplit.add(String(daily.rule_id));
   return {...base,rule_id:daily.rule_id,targets:[base.target,...extra.sort((a,b)=>a.localeCompare(b,'en',{numeric:true}))]};
  }
  return daily??baseOwner(id);
 }
 function rate(row,g){
  const d=g.master,fixed=String(d.fixed_unit_price??'').trim(),fee=String(d.fixed_commission_amount??'').trim();
  if(fixed!==K.individual){
   if(!fixed&&!fee){add('MASTER_RATE_REQUIRED',g.id,'고정 단가 / 고정 수수료');return null;}
   let unit,commission;
   try{unit=money(fixed);commission=money(fee);}catch{add('MASTER_RATE_INVALID',g.id,'고정 단가 / 고정 수수료');return null;}
   if(unit<0n||commission<0n){add('NEGATIVE_SETTING',g.id,'고정 단가 / 고정 수수료');return null;}
   return unit>0n?unit:bankerVatUnit(row.price)-commission;
  }
  const role=String(d.position_title||'');const kind=role.includes('\ubc31\uc5c52')?'\ubc31\uc5c52':role.includes(K.backup)?K.backup:K.fixed;
  const routes=(input.routes||[]).filter(r=>camp(r.camp)===camp(row.camp)&&wave(r.wave)===wave(row.wave)&&r.route===row.route);
  if(routes.length!==1){add('RATE_NOT_FOUND',g.id,`${row.camp}/${row.route}/${kind}`);return null;}
  if(kind!==K.fixed&&kind!==K.backup){add('RATE_ROLE_NOT_FOUND',g.id,kind);return null;}
  const periods=(input.rate_periods||[]).filter(r=>row.delivery_date&&r.effective_from<=row.delivery_date&&(!r.effective_to||r.effective_to>=row.delivery_date));
  const periodsMatched=(input.period_rates||[]).filter(r=>String(r.route_seq)===String(routes[0].seq)&&periods.some(t=>t.period_code===r.period_code));
  if(periodsMatched.length>1){add('RATE_PERIOD_CONFLICT',g.id,row.route);return null;}
  const source=periodsMatched[0]||routes[0];
  if(!periodsMatched.length)add('UNDATED_ROUTE_RATE',g.id,row.route,false);
  const value=kind===K.fixed?source.fixed_price:source.backup_price;
  if(value===null||value===undefined){add('RATE_NOT_FOUND',g.id,row.route);return null;}
  return money(value);
 }
 let rawSupply=0n,rawLoss=0n,companySupply=0n,companyLoss=0n,unassignedSupply=0n,totalParcel=0,totalReturn=0;
 for(const row of rows){
  const isLoss=row.classify===K.loss||String(row.source_sheet||'').includes('분실'),amount=money(row.total_price),fresh=money(row.freshbag_return);
  const parcel=count(row.parcel),ret=count(row.return),loss=isLoss?(row.deduction_price!=null?money(row.deduction_price):-amount):0n;
  if(isLoss)rawLoss+=loss;else{rawSupply+=amount+fresh;totalParcel+=parcel;totalReturn+=ret;}
  const o=owner(row),normal=!!row.delivery_date&&row.delivery_date>=p.from&&row.delivery_date<=p.to;
  const baseLine={row_key:row.row_key||String(row.row_id),row_id:row.row_id,source_id:row.id,driver_id:o?.target||null,
   rule_id:o?.rule_id||null,date:row.delivery_date,camp:row.camp,wave:row.wave,route:row.route,classify:row.classify,
   parcel,return:ret,raw_amount:n(isLoss?-loss:amount+fresh),pay_delivery:0,pay_return:0,unit:0,amount:0,scope:normal?'period':'outside',is_loss:isLoss};
  if(isLoss)baseLine.loss_metadata=lossMetadata(row);
  if(!o){details.push(baseLine);unassignedSupply+=isLoss?-loss:amount+fresh;continue;}
  if(o.target==='company'){if(isLoss)companyLoss+=loss;else companySupply+=amount+fresh;baseLine.scope='company';details.push(baseLine);continue;}
  if(o.target.startsWith('heroes:')){
   const id=String(o.rule_id),v=heroes.get(id);v.rows++;v.delivery+=isLoss?0:parcel;v.return+=isLoss?0:ret;
   heroSums.set(id,(heroSums.get(id)||0n)+(isLoss?-loss:amount+fresh));
   if(row.camp&&!v.camps.includes(row.camp))v.camps.push(row.camp);
   if(row.route&&!v.routes.includes(row.route))v.routes.push(row.route);
   baseLine.scope='heroes';details.push(baseLine);continue;
  }
  const targets=o.targets||[o.target],k=targets.length,base=getGroup(o.target);
  const de=[K.delivery,K.manual].includes(row.classify),re=[K.delivery,K.manual,K.retro].includes(row.classify);
  let unit=null;
  if(!isLoss&&(de||re)){const r=rate(row,base);unit=r===null?null:r+bankerVatUnit(row.freshbag_incentive);if(unit!==null&&unit<0n)add('NEGATIVE_UNIT_PRICE',base.id,String(row.route)+'/'+n(unit));}
  const deliveryPay=!isLoss&&de&&unit!==null?BigInt(parcel)*unit:0n,returnPay=!isLoss&&re&&unit!==null?BigInt(ret)*unit:0n;
  const uncontracted=!isLoss&&row.classify===K.uncontracted?amount*11n/10n:0n, freshPay=!isLoss?fresh:0n;
  const promotion=!isLoss&&String(row.classify||'').includes(K.holiday)?amount*11n/10n:0n;
  let other=0n;
  if(!isLoss&&![K.delivery,K.manual,K.retro,K.fresh,K.uncontracted].includes(row.classify)&&!String(row.classify||'').includes(K.holiday)&&(amount!==0n||parcel||ret)){
   const policy=(cfg.category_policy||{})[row.classify];
   if(policy==='pay_raw')other=amount*11n/10n;
   else if(policy==='company_only')add('CATEGORY_COMPANY_RETAINED',base.id,row.classify,false);
   else add('UNSUPPORTED_CATEGORY',base.id,row.classify);
  }
  for(let i=0;i<k;i++){
   const share=v=>part(v,i,k),payShare=v=>wonPart(v,i,k),qp=v=>n(share(BigInt(v)*U));
   if(targets[i]==='company'){
    if(isLoss)companyLoss+=share(loss);else companySupply+=share(amount+fresh);
    const line={...baseLine,driver_id:'company',parcel:qp(parcel),return:qp(ret),raw_amount:n(share(isLoss?-loss:amount+fresh)),split_count:k,split_index:i+1,split_original_driver_id:'company',scope:'company'};
    if(isLoss)line.loss_metadata=lossMetadata(row,i,k);
    details.push(line);continue;
   }
   const g=getGroup(targets[i]);
   const dp=qp(parcel),rp=qp(ret),line={...baseLine,driver_id:g.id,parcel:dp,return:rp,raw_amount:n(share(isLoss?-loss:amount+fresh))};
   if(k>1){line.split_count=k;line.split_index=i+1;line.split_original_driver_id=o.company_split?'company':o.target;line.scope='split';}
   details.push(line);g.ids.add(normId(row.id));
   if(isLoss){line.loss_metadata=lossMetadata(row,i,k);g.loss+=payShare(loss);g.rawLoss+=share(loss);line.amount=-n(payShare(loss));continue;}
   g.rawDelivery=qadd(g.rawDelivery,dp);g.rawReturn=qadd(g.rawReturn,rp);g.rawSupply+=share(amount+fresh);
   if(normal&&row.classify===K.delivery)g.days.add(row.delivery_date);
   if(de){g.delivery=qadd(g.delivery,dp);line.pay_delivery=dp;}
   if(re){g.returns=qadd(g.returns,rp);line.pay_return=rp;}
   if(unit!==null)line.unit=n(unit);
   g.deliveryPay+=payShare(deliveryPay);g.returnPay+=payShare(returnPay);
   if(row.classify===K.manual)g.manualParcel=qadd(g.manualParcel,dp);
   if(row.classify===K.uncontracted)g.uncontractedQty=qadd(g.uncontractedQty,n(money(dp)+money(rp)));
   g.uncontractedPay+=payShare(uncontracted);g.freshPay+=payShare(freshPay);line.freshbag_amount=n(payShare(freshPay));g.promo+=payShare(promotion);g.extraPay+=payShare(other);
   line.amount=n(payShare(deliveryPay)+payShare(returnPay)+payShare(uncontracted)+payShare(freshPay)+payShare(promotion)+payShare(other));
  }
 }
 for(const r of rules)if(r.target_kind==='split'&&!seenSplit.has(String(r.id)))add('SPLIT_SOURCE_NOT_FOUND',null,r.source_id+' / '+(r.delivery_date||'-'));
 // Import the existing dragon-car payout calculation, including the team bonus.
 for(const ext of calculateDragon(input.dragon_reference||[],drivers)){
  if(!ext.driver_id){add('EXTERNAL_OWNER_UNRESOLVED',null,ext.name);continue;}
  const g=getGroup(ext.driver_id);g.external=ext;g.externalPaid=money(ext.paid);g.externalInsurance=money(ext.insurance);
 }
 const allowanceEligible=d=>!d.is_resigned&&(!d.hire_date||d.hire_date<=p.to)&&(!d.resignation_scheduled_date||d.resignation_scheduled_date>=p.from);
 if(rows.length)for(const d of drivers){if(allowanceEligible(d)&&(money(d.team_leader_fixed_allowance)>0n||money(d.team_leader_unit_allowance)>0n))getGroup(String(d.pk_id));}
 for(const g of groups.values()){
  const d=g.master;
  g.teamFixed=allowanceEligible(d)&&rows.length?money(d.team_leader_fixed_allowance):0n;
  g.teamQty=allowanceEligible(d)&&money(d.team_leader_unit_allowance)>0n?details.filter(x=>x.driver_id&&x.driver_id!=='company'&&x.driver_id!==g.id&&camp(x.camp)===camp(g.camp)).reduce((a,x)=>qadd(qadd(a,x.pay_delivery),x.pay_return),0):0;
  g.teamFixed=wholeWon(g.teamFixed);g.teamUnit=wholeWon(money(g.teamQty)*money(d.team_leader_unit_allowance)/U);
  g.management=g.teamFixed+g.teamUnit;
  if(!['O','X'].includes(g.master.employment_accident_insurance||''))add('INSURANCE_FLAG_REQUIRED',g.id,g.name);
 }
 const result=[];
 for(const g of groups.values()){
  const d=g.master;
  const gross=g.deliveryPay+g.returnPay+g.freshPay+g.uncontractedPay+g.promo+g.management+g.extraPay;
  const flag=d.employment_accident_insurance;
  let employment=0n,accident=0n;
  if(flag==='O'&&(g.ids.size>0||g.management>0n)){
   const baseNumerator=min0(gross+g.externalPaid)*654n*10n,baseDenominator=1000n*11n;
   const empMin=1330000n*U*baseDenominator, threshold=800000n*U*baseDenominator;
   const empTotal=baseNumerator<threshold?0n:floorDiv((baseNumerator>empMin?baseNumerator:empMin)*8n,baseDenominator*1000n*U)*U;
   const accTotal=floorDiv(baseNumerator*88n,baseDenominator*10000n*U)*U;
   const otherEmp=floorDiv(g.externalInsurance*10n,21n*U)*U;
   employment=min0(empTotal-otherEmp);accident=min0(accTotal-(g.externalInsurance-otherEmp));
  }
  g.insurance=employment+accident;g.employerInsurance=g.insurance;
  g.license=money(g.ids.size&&isBaPlate(d.vehicle_plate_number)?1000:0);
  const net=gross-g.insurance-g.loss-g.license,bank=roundDiv(net,U)*U;
  const invoice=gross-g.loss-g.license,supply=roundDiv(invoice,11n*U/10n)*U;
  const externalReceipt=money(g.external?.source_receipt??g.external?.receipt??0);
  if(gross<0n||net<0n)add('NEGATIVE_PAYOUT',g.id,`${n(net)}`);
  result.push({driver_id:g.id,name:g.name,camp:g.camp,wave:g.wave,primary_id:normId(d.coupang_id),source_ids:[...g.ids].sort(),work_days:g.days.size,
   raw_delivery:g.rawDelivery,raw_return:g.rawReturn,delivery:g.delivery,return:g.returns,uncontracted_quantity:g.uncontractedQty,
   raw_supply:n(g.rawSupply-g.rawLoss),raw_gross:n((g.rawSupply-g.rawLoss)*11n/10n),
   delivery_amount:n(g.deliveryPay),return_amount:n(g.returnPay),freshbag_amount:n(g.freshPay),uncontracted_amount:n(g.uncontractedPay),
   promotion:n(g.promo),management:n(g.management),team_leader_fixed:n(g.teamFixed),team_leader_unit:n(g.teamUnit),team_leader_quantity:g.teamQty,other_category:n(g.extraPay),adjustment:0,
   gross:n(gross),employment_insurance:n(employment),accident_insurance:n(accident),insurance:n(g.insurance),employer_insurance:n(g.employerInsurance),
   loss:n(g.loss),license_fee:n(g.license),invoice_total:n(invoice),invoice_supply:n(supply),invoice_vat:n(invoice-supply),
   net:n(net),bank_transfer:n(bank),rounding_adjustment:n(bank-net),
   external_receipt:n(externalReceipt),external_payroll:g.external?.gross??0,
   external_paid:n(g.externalPaid),external_insurance:n(g.externalInsurance),external_employer:n(g.externalInsurance),external_db_receipt:n(externalReceipt),external_commission:g.external?.commission??0,external_team_bonus:g.external?.team_bonus??0,
   reference_net:null,reference_difference:null,
   settings_snapshot:{source:'tonest_info',fixed_unit_price:d.fixed_unit_price??null,fixed_commission_amount:d.fixed_commission_amount??null,employment_accident_insurance:d.employment_accident_insurance??null,dragon_car_commission:d.dragon_car_commission??null,team_leader_fixed_allowance:d.team_leader_fixed_allowance??0,team_leader_unit_allowance:d.team_leader_unit_allowance??0,position_title:d.position_title??null,camp:d.camp_code??null,wave:d.wave??null},master_snapshot:{pk_id:d.pk_id,person_name:d.person_name,contact_phone:d.contact_phone,vehicle_plate_number:d.vehicle_plate_number,transport_qualification_number:d.transport_qualification_number,
     payroll_bank_name:d.payroll_bank_name,payroll_account_number:d.payroll_account_number,business_name:d.business_name,business_registration_number:d.business_registration_number},
   margin:n((g.rawSupply-g.rawLoss)*11n/10n-gross-g.employerInsurance+g.loss+g.license)});
 }
 if(!cfg.insurance_rules_reviewed)add('INSURANCE_RULES_REVIEW_REQUIRED');
 if(!cfg.company_costs_reviewed)add('FIXED_COSTS_REVIEW_REQUIRED');
 if(unassignedSupply!==0n)add('UNASSIGNED_AMOUNT',null,String(n(unassignedSupply)));
 // Every explicitly retained company amount remains visible in the saved source detail.
 const sum=k=>result.reduce((a,r)=>a+money(r[k]),0n), costs=(input.costs||[]).map(c=>({id:c.id??null,description:String(c.description||''),amount:n(money(c.amount))}));
 if(costs.some(c=>c.amount<0||!c.description.trim()))add('INVALID_FIXED_COST');
 const vendorRows=[...heroes.values()].map(v=>{const supply=heroSums.get(v.id)||0n;if(!v.rows)add('HEROES_SOURCE_NOT_FOUND',null,v.source_id+' / '+v.date);return {...v,raw_supply:n(supply),raw_gross:n(supply*11n/10n),margin:n(supply*11n/10n-money(v.payable))};});
 const heroesPaid=vendorRows.filter(v=>v.rows>0).reduce((a,v)=>a+money(v.payable),0n);
 const fixed=costs.reduce((a,c)=>a+money(c.amount),0n), receipts=(rawSupply-rawLoss)*11n/10n;
 result.sort((a,b)=>a.camp.localeCompare(b.camp,'ko')||a.name.localeCompare(b.name,'ko'));
 return{engine_version:ENGINE,month:input.month,period:p,input_revision:input.input_revision,previous_run_id:input.previous_run_id??null,
  drivers:result,dragon_statements:dragonStatements(input),details,heroes:vendorRows,numbering:input.numbering||[],costs,errors,warnings,settings_snapshot:cfg,
  totals:{raw_rows:rows.length,raw_delivery:totalParcel,raw_return:totalReturn,raw_supply:n(rawSupply-rawLoss),source_loss:n(rawLoss),raw_gross:n(receipts),
   company_supply:n(companySupply-companyLoss),unassigned_supply:n(unassignedSupply),gross:n(sum('gross')),net:n(sum('net')),bank_transfer:n(sum('bank_transfer')),
   insurance:n(sum('insurance')),employer_insurance:n(sum('employer_insurance')),fixed_cost:n(fixed),heroes_paid:n(heroesPaid),external_receipt:n(sum('external_receipt')),
   external_paid:n(sum('external_paid')),external_insurance:n(sum('external_insurance')),external_employer:n(sum('external_employer')),
   operating_result:n(receipts+sum('external_receipt')-sum('net')-sum('insurance')-sum('employer_insurance')-sum('external_paid')-sum('external_insurance')-sum('external_employer')-fixed-heroesPaid)},
  source_fingerprint:input.source_fingerprint};
}

class HttpError extends Error{constructor(status,message){super(message);this.status=status;}}
function cors(request,env){
 const origin=request.headers.get('Origin'),allowed=new Set(['https://tonest-corp.com','https://www.tonest-corp.com',...(env.ALLOWED_ORIGINS||'').split(',').map(x=>x.trim()).filter(Boolean)]);
 if(origin&&!allowed.has(origin))throw new HttpError(403,'ORIGIN_NOT_ALLOWED');
 return {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store, private','Pragma':'no-cache','Vary':'Origin','X-Content-Type-Options':'nosniff',
 ...(origin?{'Access-Control-Allow-Origin':origin}:{}),'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Authorization, Content-Type, apikey, x-client-info','Access-Control-Max-Age':'600'};
}
async function rpc(env,name,body,token,service=false){
 const base=String(env.SUPABASE_URL||'').replace(/\/$/,''),pub=env.SUPABASE_PUBLISHABLE_KEY||env.SUPABASE_ANON_KEY;
 if(base!=='https://vgwyhdqofjzqfajtolaj.supabase.co'||!pub)throw new HttpError(503,'BACKEND_ENV_MISSING');
 if(service&&!env.SUPABASE_SERVICE_ROLE_KEY)throw new HttpError(503,'SERVICE_SECRET_MISSING');
 const key=service?env.SUPABASE_SERVICE_ROLE_KEY:pub;
 const res=await fetch(`${base}/rest/v1/rpc/${name}`,{method:'POST',headers:{apikey:key,Authorization:`Bearer ${service?key:token}`,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(25000)});
 const text=await res.text();let data;try{data=JSON.parse(text);}catch{throw new HttpError(502,'INVALID_DATABASE_RESPONSE');}
 if(!res.ok){const message=data?.message||'DATABASE_ERROR';const status=data?.code==='42501'?403:data?.code==='40001'||/LOCKED|CONFLICT|RECALCUL|SOURCE_CHANGED/.test(message)?409:res.status===401?401:400;throw new HttpError(status,message);}
 return data;
}
async function bodyJson(req){if(Number(req.headers.get('Content-Length')||0)>400000)throw new HttpError(413,'PAYLOAD_TOO_LARGE');const text=await req.text();if(text.length>400000)throw new HttpError(413,'PAYLOAD_TOO_LARGE');try{return JSON.parse(text);}catch{throw new HttpError(400,'INVALID_JSON');}}
const COMMANDS=new Set(['init','assignment_save','assignment_delete','month_settings','cost_master_save','cost_master_delete','costs_apply','costs_save','quantity_confirm','quantity_reopen','confirm','reopen']);
export default {async fetch(request,env){
 let headers={'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
 try{
  headers=cors(request,env);
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
  const token=/^Bearer ([^\s]+)$/.exec(request.headers.get('Authorization')||'')?.[1];if(!token)throw new HttpError(401,'LOGIN_REQUIRED');
  const actor=await rpc(env,'tn_payout_access',{},token);if(!actor?.allowed||!actor.user_id||!actor.session_id)throw new HttpError(403,'PAYOUT_ACCESS_DENIED');
  const url=new URL(request.url),path=url.pathname.replace(/^\/(?:functions\/v1\/)?tonest-payout(?=\/|$)/,'').replace(/\/$/,'')||'/';let out;
  if(path==='/access'&&request.method==='GET')out={allowed:true,email:actor.email,engine:ENGINE};
  else if(path==='/statement-seal'&&request.method==='GET'){
   const sealPng=env.TN_PAYOUT_SEAL_BASE64;if(!sealPng)throw new HttpError(503,'SEAL_UNAVAILABLE');out={mime:'image/png',base64:sealPng};
  }
  else if(path==='/month'&&request.method==='GET'){
   const p_month=requiredMonth(url.searchParams.get('month'))+'-01';
   out=await rpc(env,'tn_payout_read',{p_month},token);
   const saved=out?.run?.payload;
   if(out?.run){
    const input=await rpc(env,'tn_payout_inputs',{p_month},token);
    out.source_changed=input.source_fingerprint!==out.run.source_fingerprint;
    out.engine_changed=out.meta?.status!=='confirmed'&&out.run.engine_version!==ENGINE;
    if(saved){enrichSavedLossDetails(saved,input.rows);if(!saved.dragon_statements&&!out.source_changed)saved.dragon_statements=dragonStatements(input);}
   }
  }
  else if(path==='/preview'&&request.method==='GET'){
   // Read-only computation for months where the source DB exists but no run is saved.
   // This deliberately does NOT call tn_payout_commit or modify any DB row.
   const month=requiredMonth(url.searchParams.get('month'));
   const saved=await rpc(env,'tn_payout_read',{p_month:month+'-01'},token);
   if(saved.run)throw new HttpError(409,'SAVED_RUN_EXISTS');
   if(!saved.meta)throw new HttpError(409,'MONTH_NOT_INITIALIZED');
   const inputs=await rpc(env,'tn_payout_inputs',{p_month:month+'-01'},token);
   if(inputs.input_revision!==saved.meta.input_revision)throw new HttpError(409,'REVISION_CONFLICT');
   const payload=calculate(inputs);
   // No payroll figures in error responses; in successful responses only the 2 allowed users can read this.
   out={preview:true,persisted:false,month,source_rows:inputs.rows?.length||0,
    input_revision:inputs.input_revision,source_fingerprint:inputs.source_fingerprint,payload};
  }
  else if(path==='/master'&&request.method==='GET'){
   const month=requiredMonth(url.searchParams.get('month')||new Date().toISOString().slice(0,7));
   const data=await rpc(env,'tn_payout_read',{p_month:month+'-01'},token);out={rows:data.drivers};
  }else if(path==='/command'&&request.method==='POST'){
   const b=await bodyJson(request);if(!COMMANDS.has(b.action))throw new HttpError(400,'UNKNOWN_ACTION');
   if(['confirm','quantity_confirm'].includes(b.action)){const prior=await rpc(env,'tn_payout_read',{p_month:requiredMonth(b.month)+'-01'},token);if(prior.run?.engine_version!==ENGINE)throw new HttpError(409,'RECALCULATION_REQUIRED');}
   out=await rpc(env,'tn_payout_command',{p_month:requiredMonth(b.month)+'-01',p_expected_revision:b.expected_revision??null,p_action:b.action,p_data:b.data||{}},token);
  }else if(path==='/calculate'&&request.method==='POST'){
   const b=await bodyJson(request),month=requiredMonth(b.month);
   if(!Number.isInteger(b.expected_revision))throw new HttpError(400,'EXPECTED_REVISION_REQUIRED');
   const data=await rpc(env,'tn_payout_inputs',{p_month:month+'-01'},token);
   if(data.input_revision!==b.expected_revision||(data.previous_run_id||null)!==(b.expected_run_id||null))throw new HttpError(409,'REVISION_CONFLICT');
   const payload=calculate(data);payload.calculation_sha256=await digest(payload);
   out=await rpc(env,'tn_payout_commit',{p_month:month+'-01',p_expected_revision:data.input_revision,p_expected_run_id:data.previous_run_id||null,
    p_actor:actor.user_id,p_session_id:actor.session_id,p_source_fingerprint:data.source_fingerprint,p_engine_version:ENGINE,p_payload:payload},token,true);
  }else if(path==='/check'&&request.method==='POST'){
   const b=await bodyJson(request),month=requiredMonth(b.month),saved=await rpc(env,'tn_payout_read',{p_month:month+'-01'},token);
   if(!saved.run)out={changed:null,reason:'NO_SAVED_RUN'};
   else{const data=await rpc(env,'tn_payout_inputs',{p_month:month+'-01'},token);out={changed:data.source_fingerprint!==saved.run.source_fingerprint||(saved.meta?.status!=='confirmed'&&saved.run.engine_version!==ENGINE),source_fingerprint:data.source_fingerprint,run_id:saved.run.id};}
  }else throw new HttpError(404,'NOT_FOUND');
  return new Response(JSON.stringify(out),{status:200,headers});
 }catch(e){const status=e instanceof HttpError?e.status:e?.name==='TimeoutError'?504:500;return new Response(JSON.stringify({ok:false,error:status===500?'CALCULATION_FAILED':e.message,detail:status===500?String(e.message||'').slice(0,180):undefined}),{status,headers});}
}};
