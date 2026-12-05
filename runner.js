#!/usr/bin/env node
/* Agent Sandbox server: runs the bot (trader.js) all the time, with or without a browser open, and serves the
   dashboard that shows and controls it: practice or real money, pause, stop, reset, trading rules. Needs Node 18+. No packages (TUNNEL=ngrok uses one, see package.json).
   Settings (environment variables, or a file named .env next to this file, one NAME=value per line):
     RUNNER_KEY       a long secret; the dashboard asks for it once
     JUPITER_API_KEY  the bot needs it to get prices (practice) and to trade (real). Other settings: REAL_TRADING.md
     PORT             default 8787 (SERVER_PORT, set by game-style panels such as Pterodactyl, also works)
     TUNNEL           optional https address for the dashboard: ngrok (fixed, needs NGROK_AUTHTOKEN and NGROK_DOMAIN)
                      or cloudflare (changes at every start). See tunnel.js
     JOURNAL_TZ       time zone of the journal's days, default UTC (example: Europe/Amsterdam)
     SUPABASE_URL     optional, with SUPABASE_KEY: also save every closed trade in Supabase (see store.js)
     STATE_FILE       default runner-state.json next to this file (pause/stop and rules)
     PUSH_CONTACT     optional mailto: or https: address for the phone notifications' push services (see push.js) */
'use strict';
const http=require('http'),fs=require('fs'),crypto=require('crypto'),path_=require('path'),zlib=require('zlib');
const here=f=>path_.join(__dirname,f);
const T=require('./trader.js'),feeds=require('./feeds.js'),strategy=require('./strategy.js');
T.loadEnv(__dirname);
const push=require('./push.js').create(__dirname);
const KEY=process.env.RUNNER_KEY||'',PORT=+(process.env.SERVER_PORT||process.env.PORT)||8787,FILE=process.env.STATE_FILE||here('runner-state.json'),PAGE=here('public/index.html');
if(KEY.length<16){console.error('Set RUNNER_KEY to a secret of at least 16 characters.');process.exit(1)}

const{D,AGENTS}=strategy();
/* Sandboxes: each is its own bot with its own wallet (prop money or the real Phantom wallet), trading rules, lessons and results.
   They all trade at the same time. The first one keeps the old file names, so earlier results stay. Only one sandbox can use real money. */
const SID=/^(practice|p[0-9a-f]{6})$/,MAXS=6;
const num=x=>typeof x==='number'&&isFinite(x);
const switchable=k=>k!=='K'&&AGENTS.some(a=>a.k===k);
const cleanName=x=>String(x==null?'':x).replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,20);
const propStart=()=>{const v=Number(process.env.PRACTICE_SOL);return v>=0.01&&v<=1000?v:1};
const MODES=['running','paused','stopped'];
let sbs=[{id:'practice',name:'Sandbox 1',real:process.env.TRADER_MODE==='real',start:propStart(),cfg:{...D},off:[],mode:'running'}];
const rt=new Map(); /* running parts of each sandbox: trader, error, retry, starting, switching, log */
const R=id=>{let r=rt.get(id);if(!r){r={trader:null,error:'',retry:null,starting:null,switching:false,log:[]};rt.set(id,r)}return r};
const sbOf=id=>sbs.find(x=>x.id===id);
const getSb=id=>{const x=id===undefined||id===null||id===''?sbs[0]:sbOf(String(id));if(!x)throw{code:404,msg:'That sandbox does not exist.'};return x};
const slotOf=x=>x.real?'real':x.id;
const rulesName=id=>id==='practice'?'trader-settings.json':`trader-settings-${id}.json`,learnedName=id=>id==='practice'?'trader-learned.json':`trader-learned-${id}.json`;
const cleanCfg=(c,base)=>{const o={...base};for(const k in T.RANGE){const v=(c||{})[k];if(num(v)&&v>=T.RANGE[k][0]&&v<=T.RANGE[k][1])o[k]=v}return o};
function persist(){try{fs.writeFileSync(FILE+'.tmp',JSON.stringify({v:4,sandboxes:sbs}));fs.renameSync(FILE+'.tmp',FILE)}catch(e){console.error('could not save settings:',e.message)}}
function restore(){if(!fs.existsSync(FILE))return;
 try{const d=JSON.parse(fs.readFileSync(FILE,'utf8'));
  if(Array.isArray(d.sandboxes)){
   const ok=d.sandboxes.filter(x=>x&&SID.test(x.id)&&cleanName(x.name)).slice(0,MAXS).map(x=>({id:x.id,name:cleanName(x.name),real:x.real===true,start:num(x.start)&&x.start>=0.01&&x.start<=1000?x.start:propStart(),cfg:cleanCfg(x.cfg,D),off:(Array.isArray(x.off)?x.off:[]).filter(switchable),mode:MODES.includes(x.mode)?x.mode:'running'}));
   if(ok.length&&new Set(ok.map(x=>x.id)).size===ok.length){let seen=false;for(const x of ok){if(x.real&&seen)x.real=false;if(x.real)seen=true}sbs=ok}}
  else{ /* settings from before there were several sandboxes: the old wallets become sandboxes, only the one that was in use keeps running */
   let cfg={...D};for(const k in T.RANGE){const v=(d.cfg||{})[k];if(num(v)&&v>=T.RANGE[k][0]&&v<=T.RANGE[k][1])cfg[k]=v}
   const off=(d.off||[]).filter(switchable);
   if(d.v!==2&&d.v!==3){for(const k of['minLiq','minLp'])cfg[k]=Math.max(cfg[k],D[k]);for(const k of['maxTop10','maxDev','maxInsPct','sizePct'])cfg[k]=Math.min(cfg[k],D[k]);console.log('saved rules tightened to the new safety defaults')}
   const mode=MODES.includes(d.mode)?d.mode:d.run&&d.run.active===false?'paused':'running';
   const ws=Array.isArray(d.wallets)?d.wallets.filter(w=>w&&SID.test(w.id)&&num(w.start)&&w.start>=0.01&&w.start<=1000&&cleanName(w.name)).slice(0,MAXS):[];
   if(!ws.length)ws.push({id:'practice',name:'Sandbox 1',start:propStart()});
   const act=d.active==='real'?'real':ws.some(w=>w.id===d.active)?d.active:(ws[0].id);
   sbs=ws.map((w,i)=>({id:w.id,name:ws.length===1?'Sandbox 1':cleanName(w.name),real:act==='real'&&i===0,start:w.start,cfg:{...cfg},off:[...off],mode:act==='real'||w.id===act?mode:'paused'}));}
  console.log('restored',sbs.length,'sandbox'+(sbs.length>1?'es':''))}
 catch(e){console.error('State file is damaged, not starting over it:',e.message);process.exit(1)}}
/* the trading rules go to each bot automatically */
function shareRules(x){const out={...Object.fromEntries(Object.keys(T.RANGE).map(k=>[k,x.cfg[k]])),off:x.off},f=here(rulesName(x.id));
 try{fs.writeFileSync(f+'.tmp',JSON.stringify(out,null,2));fs.renameSync(f+'.tmp',f)}catch(e){console.error('could not save trading rules:',e.message)}}
const stateOf=x=>{const t=R(x.id).trader;return t?t.state():null};
const propFile=(id,kind)=>here(`trader-${kind}-${id}.json`);
function bal(x){try{const t=R(x.id).trader,s=!x.real&&t?t.state():JSON.parse(fs.readFileSync(propFile(x.id,'state'),'utf8'));return Math.round((s.start+s.total)/1e5)/1e4}catch(e){return x.start}}
function tabs(){return sbs.map(x=>({id:x.id,name:x.name,real:x.real,mode:x.mode,bal:x.real?null:bal(x),err:!!R(x.id).error}))}
function snapshot(x){const r=R(x.id),t=r.trader,d=t&&t.dashboard(),st=t&&t.state();
 return{mode:x.mode,now:Date.now(),cfg:x.cfg,off:x.real?[]:x.off,sb:{id:x.id,name:x.name,real:x.real,start:x.start},sbs:tabs(),max:MAXS,
  wal:{type:x.real?'real':'prop',name:x.real?'Real money':'Prop money'},
  bot:{mode:x.real?'real':'practice',error:r.error,wallet:x.real&&st?st.wallet:'',log:r.log.slice(-12),waiting:t?t.blocked():'',pending:st&&st.pending?st.pending.type+' '+st.pending.sym:''},
  s:d?d.s:null,tok:d?d.tok:{}}}
function setRules(x,b){if(!b.cfg||typeof b.cfg!=='object')throw{code:400,msg:'No settings received.'};
 const next={...x.cfg};
 for(const[k,[min,max]]of Object.entries(T.RANGE)){const v=b.cfg[k];if(v===undefined)continue;if(!num(v)||v<min||v>max)throw{code:400,msg:`${k} must be from ${min} to ${max}.`};next[k]=v}
 x.cfg=next;if(Array.isArray(b.off))x.off=b.off.filter(switchable);
 shareRules(x);persist()}
function setMode(x,m){if(!MODES.includes(m))throw{code:400,msg:'Unknown mode.'};x.mode=m;persist();console.log(x.name,'is now',m)}
async function resetBot(x,start){const r=R(x.id);if(x.real)throw{code:403,msg:'Real trading cannot be reset.'};
 if(!num(start)||start<0.01||start>1000)throw{code:400,msg:'Enter a starting balance from 0.01 to 1000 SOL.'};
 if(!r.trader||r.switching)throw{code:409,msg:'This sandbox is not running yet.'};await r.trader.reset(Math.round(start*1e9));x.start=start;persist();console.log(x.name,'reset to',start,'SOL')}
function forgetLessons(x){const t=R(x.id).trader;if(!t)throw{code:409,msg:'This sandbox is not running yet.'};t.forget()}
const heldReal=x=>{const t=R(x.id).trader,s=t&&t.state();if(t)return!!(s&&(s.pos.length||s.pending));try{const j=JSON.parse(fs.readFileSync(here('trader-state-real.json'),'utf8'));return!!(j.pos.length||j.pending)}catch(e){return e.code!=='ENOENT'}};
const busyMsg={code:409,msg:'Real positions are still open. Press Stop, wait until they are sold, then switch.'};
/* the switch between prop and real money for one sandbox. check only reports whether real money is ready. */
async function setWallet(x,to,check){if(!['prop','real'].includes(to))throw{code:400,msg:'Unknown choice.'};const r=R(x.id);
 if(r.switching)throw{code:409,msg:'Already switching.'};r.switching=true;try{
  let info={};
  if(to==='real'){const other=sbs.find(y=>y.real&&y.id!==x.id);if(other)throw{code:409,msg:`"${other.name}" already uses the real wallet. Only one sandbox can trade real money for now. Switch that one to prop money first.`};
   try{const c=T.settings({...process.env,TRADER_MODE:'real'}),api=T.services(c,fetch);T.need(c,['jupKey']);await T.checkAccess(c,api);info={wallet:c.wallet,balance:(await api.balance())/1e9}}
   catch(e){throw{code:409,msg:'Real money is not ready: '+e.message}}}
  if(check||(to==='real')===x.real)return info;
  if(x.real&&heldReal(x))throw busyMsg;
  clearTimeout(r.retry);if(r.starting)await r.starting;clearTimeout(r.retry);
  if(r.trader){await r.trader.close();r.trader=null;if(x.real&&heldReal(x)){await startTrader(x);throw busyMsg}}
  x.real=to==='real';x.mode='running';r.log.length=0;persist();console.log(x.name,'switched to',x.real?'REAL MONEY':'prop money');
  await startTrader(x);return info}finally{r.switching=false}}
let realInfo={at:0,v:null};
async function realWallet(){if(Date.now()-realInfo.at<15000&&realInfo.v)return realInfo.v;
 const r={type:'real',address:'',bal:null,ready:false,note:''};
 try{const c=T.settings({...process.env,TRADER_MODE:'real'});r.address=c.wallet||'';r.ready=!!c.wallet;if(!r.ready)r.note='No bot wallet yet. Add PHANTOM_PRIVATE_KEY to .env on your server (see REAL_TRADING.md).';
  if(r.ready){try{r.bal=(await Promise.race([T.services(c,fetch).balance(),new Promise((_,no)=>setTimeout(()=>no(new Error('timeout')),4000))]))/1e9}catch(e){r.note='Balance unavailable right now.'}}}
 catch(e){r.note='Real money is not set up: '+e.message}
 realInfo={at:Date.now(),v:r};return r}
async function walletInfo(x){const o=sbs.find(y=>y.real&&y.id!==x.id);return{sb:x.id,type:x.real?'real':'prop',prop:{start:x.start,bal:x.real?x.start:bal(x)},real:await realWallet(),realTaken:o?o.name:''}}
async function sandboxAction(b){
 if(b.action==='add'){const name=cleanName(b.name),start=Number(b.start);
  if(!name)throw{code:400,msg:'Give the sandbox a name.'};if(!(start>=0.01&&start<=1000))throw{code:400,msg:'Enter a starting balance from 0.01 to 1000 SOL.'};
  if(sbs.length>=MAXS)throw{code:400,msg:`You can have up to ${MAXS} sandboxes. Remove one first.`};
  let id;do{id='p'+crypto.randomBytes(3).toString('hex')}while(sbOf(id));
  const from=b.copy?sbOf(String(b.copy)):null;
  const x={id,name,real:false,start:Math.round(start*1e4)/1e4,cfg:from?{...from.cfg}:{...D},off:from?[...from.off]:[],mode:'running'};
  sbs.push(x);shareRules(x);persist();console.log('sandbox added:',name,start,'SOL');startTrader(x);return{ok:true,id}}
 const x=getSb(b.sb);
 if(b.action==='rename'){const name=cleanName(b.name);if(!name)throw{code:400,msg:'Give the sandbox a name.'};x.name=name;persist();return{ok:true}}
 if(b.action==='remove'){if(sbs.length<2)throw{code:409,msg:'Keep at least one sandbox.'};if(x.real)throw{code:409,msg:'This sandbox uses real money. Switch it to prop money first.'};
  const r=R(x.id);if(r.switching)throw{code:409,msg:'Busy, try again in a moment.'};
  clearTimeout(r.retry);if(r.starting)await r.starting;clearTimeout(r.retry);if(r.trader){await r.trader.close();r.trader=null}
  sbs=sbs.filter(y=>y!==x);rt.delete(x.id);persist();
  for(const f of[propFile(x.id,'state'),propFile(x.id,'view'),here(`trader-${x.id}.lock`),here(rulesName(x.id)),here(learnedName(x.id))])for(const g of[f,f+'.tmp'])try{fs.unlinkSync(g)}catch(e){}
  console.log('sandbox removed:',x.name);return{ok:true}}
 throw{code:400,msg:'Unknown action.'}}
let startGap=Promise.resolve();
function startTrader(x){const r=R(x.id);return r.starting=r.starting||launchTrader(x).finally(()=>{r.starting=null})}
async function launchTrader(x){const r=R(x.id);
 /* the bots start a few seconds apart so they do not all ask the price service at once */
 const turn=startGap;startGap=turn.then(()=>new Promise(ok=>setTimeout(ok,2500)));await turn;if(!sbOf(x.id))return;
 const log=m=>{const line=new Date().toISOString().slice(11,19)+' '+m;r.log.push(line);if(r.log.length>40)r.log.shift();console.log(x.name+':',m)};
 try{const c=T.settings({...process.env,TRADER_MODE:x.real?'real':'practice',TRADER_SLOT:slotOf(x),PRACTICE_SOL:String(x.start),TRADER_RULES:rulesName(x.id),TRADER_LEARNED:learnedName(x.id)});
  r.trader=await T.launch(c,T.services(c,fetch),{log,control:n=>n==='STOP'?x.mode!=='running':n==='SELLALL'&&x.mode==='stopped',onTrade:e=>push.notify(tradeMsg(x,e))});r.error=''}
 catch(e){r.error=e.message;console.error(x.name+' did not start:',e.message);r.retry=setTimeout(()=>{if(sbOf(x.id))startTrader(x)},60000)}}
/* the phone notification for one buy, sell or migration */
const fmt=(l,sign)=>{const v=l/1e9;return(sign&&v>=0?'+':'')+v.toFixed(Math.abs(v)<0.01?5:4)+' SOL'};
function tradeMsg(x,e){const who=x.name+(e.real?' · REAL':' · practice'),tag=x.id+'-'+e.mint+'-'+e.type;
 if(e.type==='buy')return{title:`Bought ${e.sym}`,body:`${fmt(e.cost)} · ${who}`,tag,real:e.real};
 if(e.type==='migrate')return{title:`${e.sym} is migrating`,body:`Moving to its own pool, so the price is paused. Holding until it trades again · ${who}`,tag,real:e.real};
 const pct=e.cost?(e.got/e.cost-1)*100:0;
 return{title:`Sold ${e.sym}  ${pct>=0?'+':''}${pct.toFixed(1)}%`,body:`${fmt(e.pnl,true)} (${e.why}) · today ${fmt(e.day,true)} · ${who}`,tag,real:e.real}}
/* the files that make the dashboard an installable app with notifications; public, like the page */
const FILES={'/sw.js':'text/javascript; charset=utf-8','/manifest.webmanifest':'application/manifest+json','/icon-192.png':'image/png','/icon-512.png':'image/png','/apple-touch-icon.png':'image/png'};
async function pushAction(b){const sub=b.sub&&typeof b.sub==='object'?b.sub:null,ep=sub?String(sub.endpoint||''):'';
 if(b.action==='status')return{key:push.publicKey,on:!!ep&&push.has(ep),realOnly:push.realOnly(ep),devices:push.count()};
 if(b.action==='on'){push.add(sub,b.realOnly===true);const r=await push.send({title:'Notifications are on',body:'You will get a message when '+(b.realOnly===true?'the real-money bot':'a bot')+' buys or sells.',tag:'welcome'},ep);
  if(!r.sent)throw{code:502,msg:'Saved, but the test message did not arrive: '+(r.error||'unknown problem')};return{ok:true}}
 if(b.action==='off'){push.remove(ep);return{ok:true}}
 if(b.action==='test'){if(!push.has(ep))throw{code:409,msg:'Notifications are not on for this device.'};const r=await push.send({title:'Test from Agent Sandbox',body:'Notifications work on this device.',tag:'test'},ep);
  if(!r.sent)throw{code:502,msg:'The test message did not arrive: '+(r.error||'unknown problem')};return{ok:true}}
 throw{code:400,msg:'Unknown action.'}}
const same=(a,b)=>{const h=x=>crypto.createHash('sha256').update(x).digest();return crypto.timingSafeEqual(h(a),h(b))};
const send=(res,code,obj,req)=>{let b=obj?JSON.stringify(obj):'';const head={'Content-Type':'application/json','Cache-Control':'no-store'};
 if(req&&/\bgzip\b/.test(req.headers['accept-encoding']||'')){b=zlib.gzipSync(b);head['Content-Encoding']='gzip'}res.writeHead(code,head);res.end(b)};
const body=req=>new Promise((ok,no)=>{let s='',n=0;req.on('data',c=>{n+=c.length;if(n>1e5){no({code:413,msg:'Too much data.'});req.destroy()}else s+=c});req.on('end',()=>{try{ok(JSON.parse(s||'{}'))}catch(e){no({code:400,msg:'Invalid request.'})}});req.on('error',no)});
let page=null;
const server=http.createServer(async(req,res)=>{try{
 const path=req.url.split('?')[0];
 if(path==='/'&&req.method==='GET'){if(!fs.existsSync(PAGE))return send(res,200,{runner:'ok'});const m=fs.statSync(PAGE).mtimeMs;if(!page||page.m!==m)page={m,raw:fs.readFileSync(PAGE),gz:null};const head={'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'};let out=page.raw;
  if(/\bgzip\b/.test(req.headers['accept-encoding']||'')){out=page.gz=page.gz||zlib.gzipSync(page.raw);head['Content-Encoding']='gzip'}res.writeHead(200,head);return res.end(out)}
 if(path==='/server'&&req.method==='GET')return send(res,200,{server:true,push:true});
 if(FILES[path]&&req.method==='GET'){const f=here('public'+path);if(!fs.existsSync(f))return send(res,404,{error:'Not found.'});
  res.writeHead(200,{'Content-Type':FILES[path],'Cache-Control':path==='/sw.js'?'no-cache':'public, max-age=86400'});return res.end(fs.readFileSync(f))}
 /* the dashboard's data requests (public, read only) */
 if(path.startsWith('/api/')&&req.method==='GET'){const r=await feeds(req.url);return send(res,r.status,r.body)}
 if(!same(req.headers.authorization||'','Bearer '+KEY))return send(res,401,{error:'Wrong key.'});
 const q=new URLSearchParams(req.url.split('?')[1]||'');
 if(path==='/state'&&req.method==='GET')return send(res,200,snapshot(getSb(q.get('sb'))),req);
 if(path==='/wallets'&&req.method==='GET')return send(res,200,await walletInfo(getSb(q.get('sb'))));
 /* the journal of one sandbox: day totals, and the trades of one day */
 if(path.startsWith('/journal')&&req.method==='GET'){const t=R(getSb(q.get('sb')).id).trader;if(!t)throw{code:409,msg:'This sandbox is not running yet.'};
  if(path==='/journal')return send(res,200,t.journal(),req);
  if(path==='/journal/day'){try{return send(res,200,await t.dayTrades(q.get('date')),req)}catch(e){throw{code:400,msg:e.message}}}}
 if(req.method==='POST'){const b=await body(req);
  if(path==='/settings'){setRules(getSb(b.sb),b);return send(res,200,{ok:true})}
  if(path==='/mode'){const x=getSb(b.sb);setMode(x,b.mode);return send(res,200,{ok:true,mode:x.mode})}
  if(path==='/wallets'){return send(res,200,{ok:true,...await setWallet(getSb(b.sb),b.to,b.check===true)})}
  if(path==='/sandboxes'){return send(res,200,await sandboxAction(b))}
  if(path==='/push'){return send(res,200,await pushAction(b))}
  if(path==='/forget'){forgetLessons(getSb(b.sb));return send(res,200,{ok:true})}
  if(path==='/reset'){await resetBot(getSb(b.sb),b.start);return send(res,200,{ok:true})}}
 send(res,404,{error:'Not found.'})}
 catch(e){if(!e.code)console.error(e);send(res,e.code||500,{error:e.msg||'Server error.'})}});
restore();
/* on the very first start keep an existing rules file for the first sandbox */
if(fs.existsSync(here(rulesName('practice')))&&!fs.existsSync(FILE)){try{const{off:o,...rules}=T.readRules(__dirname,D);Object.assign(sbs[0].cfg,rules);sbs[0].off=o}catch(e){console.error(e.message)}}
for(const x of sbs)shareRules(x);
persist();
for(const sig of['SIGINT','SIGTERM'])process.on(sig,()=>{persist();for(const r of rt.values())if(r.trader)r.trader.saveView(true);process.exit(0)});
server.listen(PORT,'0.0.0.0',()=>{console.log('server listening on port',PORT);for(const x of sbs)startTrader(x);
 const tunnel=(process.env.TUNNEL||'').trim().toLowerCase();
 if(tunnel==='cloudflare')require('./tunnel.js').start(PORT);else if(tunnel==='ngrok')require('./tunnel.js').startNgrok(PORT)});
