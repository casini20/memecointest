#!/usr/bin/env node
/* Agent Sandbox server: the bot runs here all the time, with or without a browser open.
   The dashboard (served by this program) shows it and controls it: pause, stop, trading rules.
   Needs Node 18+. No packages. Settings (environment variables):
     RUNNER_KEY  a long secret; the dashboard asks for it once
     PORT        default 8787 (SERVER_PORT, set by game-style panels such as Pterodactyl, also works)
     STATE_FILE  default runner-state.json next to this file (keep it on a disk that survives restarts)
     API_BASE    optional. Leave empty to use the built-in market data (feeds.js).
     JUPITER_API_KEY  optional. When set, the trader (trader.js, practice by default) runs here too.
   Settings can also go in a file named .env next to this file, one NAME=value per line. */
'use strict';
const http=require('http'),fs=require('fs'),crypto=require('crypto'),path_=require('path'),zlib=require('zlib');
const here=f=>path_.join(__dirname,f);
try{for(const line of fs.readFileSync(here('.env'),'utf8').split(/\r?\n/)){const m=line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);if(m&&!process.env[m[1]])process.env[m[1]]=m[2].replace(/^(["'])(.*)\1$/,'$2')}}catch(e){}
const API_BASE=(process.env.API_BASE||'').replace(/\/+$/,''),KEY=process.env.RUNNER_KEY||'',PORT=+(process.env.SERVER_PORT||process.env.PORT)||8787,FILE=process.env.STATE_FILE||here('runner-state.json'),PAGE=here('public/index.html');
if(API_BASE&&!/^https?:\/\//.test(API_BASE)){console.error('API_BASE must start with https:// (or remove it to use the built-in data).');process.exit(1)}
const feeds=API_BASE?null:require('./feeds.js');
if(KEY.length<16){console.error('Set RUNNER_KEY to a secret of at least 16 characters.');process.exit(1)}

/* stand-ins for the parts of the page the trading code touches */
const LIVE=true,V={off:[]},NOP={},g=()=>NOP,R=(a,b)=>a+Math.random()*(b-a),render=()=>{},fly=()=>{},save=()=>{};
let TOK={},T0=Date.now();
const NV={close:()=>{}};
let lastOk=0,lastError='';
const jf=async(path,ms=8000)=>{const route=path.split('?')[0];
 try{let status,body;
  if(feeds){const r=await feeds(path);status=r.status;body=JSON.stringify(r.body)}
  else{const r=await fetch(API_BASE+path,{signal:AbortSignal.timeout(ms)});status=r.status;body=await r.text()}
  let d;try{d=JSON.parse(body)}catch(e){}
  if(status>=400||!d||d.error)lastError=route+': '+((d&&d.error)||'answered '+status);else lastOk=Date.now();
  return new Response(body,{status})}
 catch(e){lastError=route+' unreachable';throw e}};
let S,cfg,Q=[],seenP=new Set(),lastPools=0,lastFresh=0;

/* ---- trading code, copied unchanged from the dashboard ---- */
const D={start:1000,minLiq:15000,maxTop10:35,minVol:2,minScore:55,tp:40,sl:15,trail:10,maxPos:4,sizePct:10,fee:1,hold:30,maxDev:8,minLp:50,maxInsPct:15,minDevAge:3,maxBuys:0,dayLoss:0};


const fm=n=>n>=1000?(n/1000).toFixed(n>=1e4?0:1)+'K':Math.round(n);
const $=(n,d=2)=>(n<0?'-':'')+'$'+Math.abs(n).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
const sg=n=>(n>=0?'+':'')+$(n);


const AGENTS=[
 {k:'S',name:'SCOUT',desc:'fresh pairs only',run:t=>({ok:t.age<=30,note:`pair age ${t.age} min`})},
 {k:'R',name:'RUG CHECK',desc:'authorities, LP lock, honeypot',run:t=>{const bad=!t.mint?'mint/freeze authority still active':t.honey?'RugCheck says it already rugged':t.buys>15&&t.sells===0?`${t.buys} buys but no sells (honeypot?)`:t.dng&&t.dng.length?'RugCheck danger: '+t.dng.join(', '):t.lp!=null&&t.lp<cfg.minLp?`only ${t.lp.toFixed(0)}% of LP locked or burned`:null;return{ok:!bad,note:bad||'authorities renounced'+(t.lp!=null?', LP '+t.lp.toFixed(0)+'% locked':'')}}},
 {k:'D',name:'DEV CHECK',desc:'dev bag, insiders, wallet age',run:t=>{const known=t.devAge!=null&&t.devAge<99,bad=t.devPct>cfg.maxDev?`dev holds ${t.devPct.toFixed(1)}% (max ${cfg.maxDev}%)`:t.insPct>cfg.maxInsPct?`insiders hold ${t.insPct.toFixed(0)}% of supply`:known&&t.devAge<cfg.minDevAge?`dev wallet only ${t.devAge}d old`:null;return{ok:!bad,note:bad||`dev ${t.devPct.toFixed(1)}%, insiders ${(t.insPct||0).toFixed(0)}%, wallet age ${known?t.devAge+'d':'unknown'}`}}},
 {k:'L',name:'LIQ HUNTER',desc:'enough liquidity to exit',run:t=>({ok:t.liq>=cfg.minLiq,note:`$${fm(t.liq)} liquidity`})},
 {k:'H',name:'HOLDERS',desc:'top-10 not too heavy',run:t=>({ok:t.top10<=cfg.maxTop10,note:`top 10 hold ${t.top10.toFixed(0)}%`})},
 {k:'V',name:'VOLUME FLOW',desc:'5m vs 1h average',run:t=>({ok:t.vol>=cfg.minVol,note:`5m volume x${t.vol.toFixed(1)}`})},
 {k:'A',name:'ANALYST',desc:'smart money + sentiment',run:t=>{const s=Math.min(100,Math.round(Math.min(t.smart,4)*10+Math.min(t.vol,6)*6+t.sent*20+(t.liq>30000?10:0)));t.score=s;return{ok:s>=cfg.minScore,note:`score ${s}, ${t.smart} smart wallets`}}},
 {k:'K',name:'RISK GATE',desc:'limits + cash check',run:t=>{const sz=equity()*cfg.sizePct/100;const stop=dayStop();return{ok:S.pos.length<cfg.maxPos&&S.cash>=sz&&!stop,note:S.pos.length>=cfg.maxPos?`${S.pos.length}/${cfg.maxPos} positions open`:S.cash<sz?'not enough cash':stop||`${S.pos.length}/${cfg.maxPos} positions`}}},
];
const N=AGENTS.length+1;
/* day counters for the optional daily limits (UTC days) */
function day(){const d=new Date(AT||Date.now()).toISOString().slice(0,10);if(!S.dy||S.dy.d!==d)S.dy={d,n:0,eq:equity()};return S.dy}
const dayStop=()=>{const y=day();return cfg.maxBuys>0&&y.n>=cfg.maxBuys?`${y.n}/${cfg.maxBuys} buys today`:cfg.dayLoss>0&&equity()<=y.eq*(1-cfg.dayLoss/100)?`daily loss limit ${cfg.dayLoss}% reached`:''};
/* equity over time: one point per 5 s, older points are thinned so the whole run stays small */
function mark(){day();const t=AT||Date.now(),e=equity(),h=S.hist||(S.hist=[]),l=h[h.length-1];
 S.pk=Math.max(S.pk||e,e);S.dd=Math.max(S.dd||0,(S.pk-e)/S.pk);
 if(l&&t<l[0])return;
 if(h.length>1&&t-h[h.length-2][0]<5000)h[h.length-1]=[t,e];else h.push([t,e]);
 if(h.length>720)S.hist=h.filter((p,i)=>i>360||i%2===0)}

function equity(){return S.cash+S.pos.reduce((a,p)=>a+p.sh*p.t.price*(1-cfg.fee/100),0)}
function fresh(start){return{hist:[[Date.now(),start]],pk:start,dd:0,cash:start,real:0,pos:[],closed:[],eq:[start],log:[],chips:[],st:AGENTS.map(()=>({p:0,f:0,s:'idle',n:'waiting'})),exits:0,fees:0,n:0,ent:0,filt:0,chip:'READY',vd:'waiting for the first token…',size:0}}

const clock=()=>{const s=LIVE?Math.floor((Date.now()-T0)/1000):S.n*45;return[Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(x=>String(x).padStart(2,'0')).join(':')};
const hm=()=>clock().slice(0,5);
let AT=0;
function close(p,why){
 const val=p.sh*p.t.price*(1-cfg.fee/100);S.fees+=p.sh*p.t.price*cfg.fee/100;S.cash+=val;
 const pnl=val-p.cost;S.closed.unshift({at:AT||Date.now(),id:p.t.id,sym:p.t.sym,pnl,pct:(val/p.cost-1)*100,why,dur:(AT||Date.now())-p.t0});S.exits++;S.real+=pnl;if(!AT)NV.close(S.closed[0],p);S.pos=S.pos.filter(x=>x!==p);
 S.log.unshift({t:hm(),ty:'EXIT',sym:p.t.sym,why,amt:sg(pnl),cl:pnl>=0?'up':'dn',fresh:1});S.chip='TRADE CLOSED · LOGGED '+p.t.sym}

async function refresh(){if(!LIVE||!S.pos.length)return;try{const r=await(await jf('/api/prices?a='+S.pos.map(p=>p.t.addr).join(','))).json();S.px=Date.now();S.pos.forEach(p=>{const v=r[p.t.addr]/p.t.p0;if(isFinite(v)&&v>0){p.t.price=v;(p.t.hist=p.t.hist||[1]).push(v);if(p.t.hist.length>240)p.t.hist.shift()}})}catch(e){}}
async function nextTok(){try{
 const add=j=>(j.pools||[]).slice().sort((a,b)=>a.created-b.created).forEach(p=>{if(!seenP.has(p.addr)){seenP.add(p.addr);if(Date.now()/1000-p.created<1800)Q.push(p)}});
 const jobs=[];
 if(Date.now()-lastFresh>5000){lastFresh=Date.now();jobs.push(jf('/api/fresh').then(r=>r.json()).then(add).catch(()=>{}))}
 if(Date.now()-lastPools>60000){lastPools=Date.now();jobs.push(jf('/api/pools').then(r=>r.json()).then(add).catch(()=>{}))}
 const w=Promise.all(jobs);if(!Q.length)await w;
 if(Q.length>40)Q.splice(0,Q.length-40);
 const p=Q.pop();if(!p)return null;if(S.pos.some(x=>x.t.addr===p.addr)||S.closed.some(x=>x.id===p.addr))return null;
 const[sf,pr]=await Promise.all([jf('/api/safety?mint='+p.addr).then(r=>r.ok?r.json():null),jf('/api/prices?a='+p.addr).then(r=>r.json())]);
 if(!sf||!pr[p.addr])return null;
 return{sym:String(p.sym).replace(/[^A-Za-z0-9_.$-]/g,'').slice(0,11),id:p.addr,addr:p.addr,price:1,px:pr[p.addr],age:Math.round((Date.now()/1000-p.created)/60),liq:p.liq,vol:p.vol,smart:Math.min(4,Math.floor(p.buyers/8)),sent:p.buys+p.sells?p.buys/(p.buys+p.sells):.5,devAge:sf.devAge==null?99:sf.devAge,mint:sf.mint,honey:sf.honey,devPct:sf.devPct,top10:sf.top10,risks:sf.risks||[],dng:sf.dng||[],lp:sf.lp,ins:sf.ins||0,insPct:sf.insPct||0,buys:p.buys,sells:p.sells}
}catch(e){return null}}

function exits(){
 [...S.pos].forEach(p=>{if(!LIVE){step(p.t);(p.t.hist=p.t.hist||[1]).push(p.t.price)}p.age++;const r=p.t.price/p.entry-1;p.peak=Math.max(p.peak,p.t.price);let w=null;
  if(p.t.price<p.entry*.25)w='rug, price down 75%+';else if(r*100>=cfg.tp)w='take profit hit';else if(r*100<=-cfg.sl)w=`stop ${cfg.sl}% hit`;
  else if(p.peak>p.entry*1.1&&p.t.price<=p.peak*(1-cfg.trail/100))w='trailing stop';else if(LIVE?Date.now()-p.t0>cfg.hold*60000:p.age>40)w='time limit';
  if(w)close(p,w)});
}
async function tk2(){
 if(!LIVE)exits();
 const t=LIVE?await nextTok():gen();if(!t){S.chip='SCANNING';S.vd=LIVE?`waiting for new pools · ${Q.length} queued · next check in ${Math.max(0,Math.ceil((5000-(Date.now()-lastFresh))/1000))}s`:'scanning for new pairs…';S.eq.push(equity());if(S.eq.length>200)S.eq.shift();mark();render();return}S.n++;t.id=t.id||t.sym+'#'+S.n;TOK[t.id]=t;let stop=-1;
 for(let i=0;i<AGENTS.length;i++){if(V.off.includes(AGENTS[i].k)){S.st[i].n='switched off';(t.chk=t.chk||[]).push([AGENTS[i].name,true,'switched off, not checked']);continue}const o=AGENTS[i].run(t);S.st[i].n=o.note;(t.chk=t.chk||[]).push([AGENTS[i].name,o.ok,o.note]);(S.st[i].h=S.st[i].h||[]).unshift({ok:o.ok,n:o.note,s:t.sym,id:t.id});if(S.st[i].h.length>10)S.st[i].h.pop();if(o.ok)S.st[i].p++;else{S.st[i].f++;stop=i;break}}
 S.st.forEach((x,i)=>x.s=stop<0||i<stop?'pass':i===stop?'veto':'idle');
 const ok=stop<0;
 if(ok){const sz=equity()*cfg.sizePct/100,fee=sz*cfg.fee/100;S.cash-=sz;S.fees+=fee;S.ent++;day().n++;S.size=sz;
  t.p0=t.px;S.pos.push({t,t0:AT||Date.now(),entry:1,sh:sz-fee,cost:sz,peak:1,age:0,slip:R(.6,2.4)});
  S.log.unshift({t:hm(),ty:'ENTER',sym:t.sym,why:`score ${t.score??'off'} · vol x${t.vol.toFixed(1)} · ${t.smart} smart wallets`,amt:`size ${cfg.sizePct}%`,cl:'mu',fresh:1});S.chip='ENTERED · LOGGED '+t.sym;
  S.vd=`${t.sym} passed ${AGENTS.filter(a=>!V.off.includes(a.k)).length} agents → bought ${$(sz)}`}
 else{S.filt++;S.vd=`${t.sym} stopped by ${AGENTS[stop].name}: ${S.st[stop].n}`;S.chip='FILTERED '+t.sym}
 S.chips.unshift({id:t.id,sym:t.sym,txt:ok?'entered':'stopped · '+AGENTS[stop].name.toLowerCase(),ok});S.chips=S.chips.slice(0,4);
 S.log=S.log.slice(0,40);S.eq.push(equity());if(S.eq.length>200)S.eq.shift();mark();
 if(!AT){render();fly(stop,t.sym)}
}

/* ---- the bot: always running unless paused or stopped, saved to disk so a restart continues it ---- */
const T=require('./trader.js');
let mode='running',ticking=null,pricing=null,trader=null,traderError='';const traderLog=[];
const RANGE={...T.RANGE,fee:[0,3]};
const trim=()=>{S.closed.length>500&&(S.closed.length=500);const keep={};S.pos.forEach(p=>{keep[p.t.id]=p.t});S.closed.slice(0,200).forEach(x=>{if(TOK[x.id])keep[x.id]=TOK[x.id]});TOK=keep;if(seenP.size>20000)seenP=new Set([...seenP].slice(-5000))};
const noPrivate=(k,v)=>k[0]==='_'?undefined:v;
function persist(){try{trim();fs.writeFileSync(FILE+'.tmp',JSON.stringify({mode,S,cfg,off:V.off,tok:TOK,seen:[...seenP]},noPrivate));fs.renameSync(FILE+'.tmp',FILE)}catch(e){console.error('could not save state:',e.message)}}
function restore(){cfg={...D};S=fresh(cfg.start);if(!fs.existsSync(FILE))return;
 try{const d=JSON.parse(fs.readFileSync(FILE,'utf8'));S={...fresh(d.cfg.start),...d.S};if(!d.S.hist)S.hist=[];cfg={...D,...d.cfg};V.off=d.off||[];TOK=d.tok||{};seenP=new Set(d.seen);S.pos.forEach(p=>{TOK[p.t.id]=p.t});
  /* state written by the older away-run version */
  mode=d.mode||(d.run&&d.run.active===false?'paused':'running');console.log('restored bot ·',mode)}
 catch(e){console.error('State file is damaged, not starting over it:',e.message);process.exit(1)}}
/* the trading rules go to the trader automatically */
const rulesFile=here('trader-settings.json');
const traderReal=()=>process.env.TRADER_MODE==='real',webReal=()=>process.env.ALLOW_WEB_CONTROL_REAL==='yes';
function shareRules(){const out=Object.fromEntries(Object.keys(T.RANGE).map(k=>[k,cfg[k]]));
 try{fs.writeFileSync(rulesFile+'.tmp',JSON.stringify(out,null,2));fs.renameSync(rulesFile+'.tmp',rulesFile)}catch(e){console.error('could not save trader rules:',e.message)}}
function scan(){if(ticking||mode!=='running')return;ticking=tk2().catch(e=>{lastError=e.message;console.error(e)}).finally(()=>{ticking=null})}
/* open positions keep following the exit rules while paused */
function prices(){if(pricing||!S.pos.length)return;pricing=(async()=>{const before=S.px;await refresh();if(S.px===before)return;if(mode==='stopped')[...S.pos].forEach(p=>close(p,'stopped by you'));else exits();S.eq[S.eq.length-1]=equity();mark()})().catch(e=>{lastError=e.message;console.error(e)}).finally(()=>{pricing=null})}
function traderState(){if(!process.env.JUPITER_API_KEY)return null;const base={mode:traderReal()?'real':'practice',error:traderError,locked:traderReal()&&!webReal(),log:traderLog.slice(-8)};
 if(!trader)return base;const x=trader.state();
 return{...base,waiting:trader.blocked(),pos:x.pos.map(p=>({sym:p.sym,mint:p.mint,pct:(p.value/p.spent-1)*100})),pending:x.pending?x.pending.type+' '+x.pending.sym:'',closed:x.closed.length,wins:x.closed.filter(c=>c.pnl>0).length,total:x.total/1e9,today:x.dayPnl/1e9,rules:trader.rules()}}
function snapshot(){trim();return{mode,now:Date.now(),lastOk,lastError,cfg,off:V.off,trader:traderState(),s:{...S,closed:S.closed.slice(0,200)},tok:TOK}}
const num=x=>typeof x==='number'&&isFinite(x);
function setRules(b){if(!b.cfg||typeof b.cfg!=='object')throw{code:400,msg:'No settings received.'};const next={...cfg};
 for(const[k,[min,max]]of Object.entries(RANGE)){const v=b.cfg[k];if(v===undefined)continue;if(!num(v)||v<min||v>max)throw{code:400,msg:`${k} must be from ${min} to ${max}.`};next[k]=v}
 cfg=next;if(Array.isArray(b.off))V.off=b.off.filter(k=>k!=='K'&&AGENTS.some(a=>a.k===k));
 if(!(traderReal()&&!webReal()))shareRules();persist()}
function setMode(m){if(!['running','paused','stopped'].includes(m))throw{code:400,msg:'Unknown mode.'};
 if(m==='running'&&traderReal()&&!webReal()&&mode!=='running')throw{code:403,msg:'Real trading can be paused or stopped from the web, but not resumed. See REAL_TRADING.md.'};
 mode=m;persist();console.log('bot is now',m)}
function resetBot(start){if(!num(start)||start<1||start>1e9)throw{code:400,msg:'Enter a starting balance.'};cfg.start=start;S=fresh(start);TOK={};Q=[];seenP=new Set();lastPools=lastFresh=0;T0=Date.now();persist()}
async function startTrader(){if(!process.env.JUPITER_API_KEY)return console.log('trader off (no JUPITER_API_KEY)');
 const log=m=>{const line=new Date().toISOString().slice(11,19)+' '+m;traderLog.push(line);if(traderLog.length>40)traderLog.shift();console.log('trader:',m)};
 try{const c=T.settings(process.env);trader=await T.launch(c,T.services(c,fetch),{log,control:n=>n==='STOP'?mode!=='running':n==='SELLALL'&&mode==='stopped'});traderError=''}
 catch(e){traderError=e.message;console.error('trader did not start:',e.message);setTimeout(startTrader,60000)}}
const same=(a,b)=>{const h=x=>crypto.createHash('sha256').update(x).digest();return crypto.timingSafeEqual(h(a),h(b))};
const send=(res,code,obj,req)=>{let b=obj?JSON.stringify(obj,noPrivate):'';const head={'Content-Type':'application/json','Cache-Control':'no-store'};
 if(req&&/\bgzip\b/.test(req.headers['accept-encoding']||'')){b=zlib.gzipSync(b);head['Content-Encoding']='gzip'}res.writeHead(code,head);res.end(b)};
const body=req=>new Promise((ok,no)=>{let s='',n=0;req.on('data',c=>{n+=c.length;if(n>1e5){no({code:413,msg:'Too much data.'});req.destroy()}else s+=c});req.on('end',()=>{try{ok(JSON.parse(s||'{}'))}catch(e){no({code:400,msg:'Invalid request.'})}});req.on('error',no)});
const server=http.createServer(async(req,res)=>{try{
 const path=req.url.split('?')[0];
 if(path==='/'&&req.method==='GET'){if(!fs.existsSync(PAGE))return send(res,200,{runner:'ok'});res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});return res.end(fs.readFileSync(PAGE))}
 if(path==='/server'&&req.method==='GET')return send(res,200,{server:true});
 /* the dashboard's data requests (public, read only) */
 if(path.startsWith('/api/')&&req.method==='GET'){let status,type='application/json',b;
  try{if(feeds){const r=await feeds(req.url);status=r.status;b=JSON.stringify(r.body)}else{const r=await fetch(API_BASE+req.url,{signal:AbortSignal.timeout(10000)});status=r.status;type=r.headers.get('content-type')||type;b=Buffer.from(await r.arrayBuffer())}}catch(e){return send(res,502,{error:'Market data did not answer.'})}
  res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store'});return res.end(b)}
 if(!same(req.headers.authorization||'','Bearer '+KEY))return send(res,401,{error:'Wrong key.'});
 if(path==='/state'&&req.method==='GET')return send(res,200,snapshot(),req);
 if(req.method==='POST'){const b=await body(req);
  if(path==='/settings'){setRules(b);return send(res,200,{ok:true})}
  if(path==='/mode'){setMode(b.mode);return send(res,200,{ok:true,mode})}
  if(path==='/reset'){await Promise.all([ticking,pricing]);resetBot(b.start);return send(res,200,{ok:true})}}
 send(res,404,{error:'Not found.'})}
 catch(e){if(!e.code)console.error(e);send(res,e.code||500,{error:e.msg||'Server error.'})}});
restore();
/* keep rules saved on the server; on the very first start keep an existing trader file */
if(fs.existsSync(rulesFile)&&!fs.existsSync(FILE)){try{Object.assign(cfg,T.readRules(__dirname,D))}catch(e){console.error(e.message)}}
if(!traderReal()||webReal())shareRules();
persist();
setInterval(scan,1500);setInterval(prices,2000);setInterval(persist,5000);
for(const sig of['SIGINT','SIGTERM'])process.on(sig,()=>{persist();process.exit(0)});
server.listen(PORT,'0.0.0.0',()=>{console.log('server listening on port',PORT,'· data from',API_BASE||'GeckoTerminal, DexScreener and RugCheck');startTrader()});
