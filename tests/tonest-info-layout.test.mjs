import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';

const html=fs.readFileSync('public/tonest_info','utf8');
const css=html.match(/<style[^>]*>([\s\S]*?)<\/style>/)[1];

test('explicit grid tracks survive an empty hidden-column bar',()=>{
 assert.match(css,/grid-template-rows:var\(--topbarH\) var\(--toolbarH\) auto minmax\(0,1fr\) var\(--statusH\)/);
 assert.match(css,/grid-template-areas:"topbar" "toolbar" "hidden" "sheet" "status"/);
 for(const [cls,area] of [['topbar','topbar'],['toolbar','toolbar'],['hiddenColumnBar','hidden'],['sheetWrap','sheet'],['statusbar','status']])assert(css.includes('.app > .'+cls+'{grid-area:'+area+';}'));
 assert.match(css,/\.hiddenColumnBar\.empty\{display:none\}/);
 assert.match(css,/\.sheetWrap\{[^}]*min-height:0;[^}]*overflow:auto;[^}]*overscroll-behavior:contain;/);
 assert.match(css,/height:100dvh/);
});

test('browser layout with zero, one and many rows, hidden columns off/on',{skip:!process.env.CHROME_BIN},()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'tn-info-layout-'));
 try{
  // Actual production stylesheet and outer markup; only synthetic rows, no API or personnel data.
  const app=html.slice(html.indexOf('<body>')+6,html.indexOf('<div id="documentsModal"'));
  const script=`const sheet=document.querySelector('.sheetWrap'),status=document.querySelector('.statusbar'),hidden=document.getElementById('hiddenColumnBar'),table=document.getElementById('infoTable'),body=document.getElementById('sheetBody');
  table.style.width='3200px';document.getElementById('tableHead').innerHTML='<tr><th>Header</th></tr>';
  const out=[];
  for(const show of [false,true])for(const count of [0,1,80]){
    hidden.className='hiddenColumnBar'+(show?'':' empty');hidden.textContent=show?'Hidden column':'';
    body.innerHTML=Array.from({length:count},()=>'<tr><td><div class="cellView">Test row</div></td></tr>').join('');
    const a=sheet.getBoundingClientRect(),b=status.getBoundingClientRect();
    out.push({count,show,viewport:innerHeight,sheetHeight:a.height,sheetBottom:a.bottom,statusTop:b.top,statusBottom:b.bottom,scrollX:sheet.scrollWidth>sheet.clientWidth,scrollY:sheet.scrollHeight>sheet.clientHeight});
  }
  const pre=document.createElement('pre');pre.id='result';pre.textContent=JSON.stringify(out);document.body.append(pre);`;
  const fixture=path.join(tmp,'fixture.html');fs.writeFileSync(fixture,'<!doctype html><meta charset="utf-8"><style>'+css+'</style><body>'+app+'<script>'+script+'</script></body>');
  for(const size of ['1400,900','800,700']){
   const dumped=execFileSync(process.env.CHROME_BIN,['--headless=new','--disable-gpu','--no-sandbox','--no-first-run','--no-default-browser-check','--user-data-dir='+path.join(tmp,'profile-'+size),'--window-size='+size,'--dump-dom',pathToFileURL(fixture).href],{encoding:'utf8',timeout:30000,stdio:['ignore','pipe','ignore']});
   const found=dumped.match(/<pre id="result">([^<]+)<\/pre>/);assert(found,'browser measurements missing');
   const cases=JSON.parse(found[1]);assert.equal(cases.length,6);
   for(const c of cases){assert(Math.abs(c.statusBottom-c.viewport)<=1,JSON.stringify(c));assert(Math.abs(c.sheetBottom-c.statusTop)<=1,JSON.stringify(c));assert(c.sheetHeight>100,JSON.stringify(c));assert(c.scrollX,JSON.stringify(c));assert.equal(c.scrollY,c.count===80,JSON.stringify(c));}
   console.log(size,JSON.stringify(cases));
  }
 }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
