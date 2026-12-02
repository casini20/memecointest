#!/usr/bin/env node
/* Agent Sandbox server: runs the bot (trader.js) all the time, with or without a browser open, and serves the
   dashboard that shows and controls it: practice or real money, pause, stop, reset, trading rules. Needs Node 18+. No packages.
   Settings (environment variables, or a file named .env next to this file, one NAME=value per line):
     RUNNER_KEY       a long secret; the dashboard asks for it once
     JUPITER_API_KEY  the bot needs it to get prices (practice) and to trade (real). Other settings: REAL_TRADING.md
     PORT             default 8787 (SERVER_PORT, set by game-style panels such as Pterodactyl, also works)
     TUNNEL           optional: cloudflare gives the dashboard an https address (see tunnel.js)
     STATE_FILE       default runner-state.json next to this file (pause/stop and rules) */
'use strict';
const http=require('http'),fs=require('fs'),crypto=require('crypto'),path_=require('path'),zlib=require('zlib');
const here=f=>path_.join(__dirname,f);
const T=require('./trader.js'),feeds=require('./feeds.js'),strategy=require('./strategy.js');
T.loadEnv(__dirname);
const KEY=process.env.RUNNER_KEY||'',PORT=+(process.env.SERVER_PORT||process.env.PORT)||8787,FILE=process.env.STATE_FILE||here('runner-state.json'),PAGE=here('public/index.html');
if(KEY.length<16){console.error('Set RUNNER_KEY to a secret of at least 16 characters.');process.exit(1)}

const{D,AGENTS}=strategy();
/* the dashboard's settings: whether the bot runs, the trading rules and switched-off agents */
let mode='running',money=process.env.TRADER_MODE==='real'?'real':'practice',cfg={...D},off=[],trader=null,traderError='',retry=null,switching=false;const traderLog=[];
/* wallets: the real one (the bot's own Phantom key, id "real") and any number of prop (practice) wallets, each with its own saved account.
   The first prop wallet keeps the old file names, so earlier practice results stay. One wallet is active at a time. */
const WID=/^(practice|p[0-9a-f]{6})$/,MAXW=12;
let wallets=[{id:'practice',name:'Prop wallet',start:propStart()}],active=money==='real'?'real':'practice',lastProp='practice';
function propStart(){const v=Number(process.env.PRACTICE_SOL);return v>=0.01&&v<=1000?v:1}
const slotOf=id=>id==='real'?'real':id,cleanName=x=>String(x==null?'':x).replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,20);
function persist(){try{fs.writeFileSync(FILE+'.tmp',JSON.stringify({v:2,mode,money,cfg,off,wallets,active,lastProp}));fs.renameSync(FILE+'.tmp',FILE)}catch(e){console.error('could not save settings:',e.message)}}
function restore(){if(!fs.existsSync(FILE))return;
 try{const d=JSON.parse(fs.readFileSync(FILE,'utf8'));for(const k in T.RANGE){const v=(d.cfg||{})[k];if(num(v)&&v>=T.RANGE[k][0]&&v<=T.RANGE[k][1])cfg[k]=v}off=(d.off||[]).filter(switchable);if(['practice','real'].includes(d.money))money=d.money;active=money==='real'?'real':'practice';
  if(Array.isArray(d.wallets)){const ok=d.wallets.filter(w=>w&&WID.test(w.id)&&num(w.start)&&w.start>=0.01&&w.start<=1000&&cleanName(w.name)).slice(0,MAXW).map(w=>({id:w.id,name:cleanName(w.name),start:w.start}));
   if(ok.length&&new Set(ok.map(w=>w.id)).size===ok.length){wallets=ok;active=d.active==='real'||ok.some(w=>w.id===d.active)?d.active:money==='real'?'real':ok[0].id;money=active==='real'?'real':'practice'}}
  lastProp=wallets.some(w=>w.id===d.lastProp)?d.lastProp:wallets.some(w=>w.id===active)?active:wallets[0].id;
  /* once, after the update with stricter rug protection: older saved rules are raised to at least the new defaults */
  if(d.v!==2&&d.v!==3){for(const k of['minLiq','minLp'])cfg[k]=Math.max(cfg[k],D[k]);for(const k of['maxTop10','maxDev','maxInsPct','sizePct'])cfg[k]=Math.min(cfg[k],D[k]);console.log('saved rules tightened to the new safety defaults')}
  /* state written by the older away-run version */
  mode=['running','paused','stopped'].includes(d.mode)?d.mode:d.run&&d.run.active===false?'paused':'running';console.log('restored settings ·',mode)}
 catch(e){console.error('State file is damaged, not starting over it:',e.message);process.exit(1)}}
const num=x=>typeof x==='number'&&isFinite(x);
const switchable=k=>k!=='K'&&AGENTS.some(a=>a.k===k);
/* the trading rules go to the bot automatically */
const rulesFile=here('trader-settings.json');
const traderReal=()=>money==='real';
function shareRules(){const out={...Object.fromEntries(Object.keys(T.RANGE).map(k=>[k,cfg[k]])),off};
 try{fs.writeFileSync(rulesFile+'.tmp',JSON.stringify(out,null,2));fs.renameSync(rulesFile+'.tmp',rulesFile)}catch(e){console.error('could not save trading rules:',e.message)}}
const walletOf=id=>wallets.find(w=>w.id===id);
function snapshot(){const d=trader&&trader.dashboard(),x=trader&&trader.state();
 const w=walletOf(active);
 return{mode,now:Date.now(),cfg,off:traderReal()?[]:off,wal:{active,type:traderReal()?'real':'prop',name:traderReal()?'Real money':w?w.name:'Prop wallet'},
  bot:{mode:traderReal()?'real':'practice',error:traderError,wallet:traderReal()&&x?x.wallet:'',log:traderLog.slice(-12),waiting:trader?trader.blocked():'',pending:x&&x.pending?x.pending.type+' '+x.pending.sym:''},
  s:d?d.s:null,tok:d?d.tok:{}}}
function setRules(b){if(!b.cfg||typeof b.cfg!=='object')throw{code:400,msg:'No settings received.'};
 const next={...cfg};
 for(const[k,[min,max]]of Object.entries(T.RANGE)){const v=b.cfg[k];if(v===undefined)continue;if(!num(v)||v<min||v>max)throw{code:400,msg:`${k} must be from ${min} to ${max}.`};next[k]=v}
 cfg=next;if(Array.isArray(b.off))off=b.off.filter(switchable);
 shareRules();persist()}
function setMode(m){if(!['running','paused','stopped'].includes(m))throw{code:400,msg:'Unknown mode.'};
 mode=m;persist();console.log('bot is now',m)}
async function resetBot(start){if(traderReal())throw{code:403,msg:'Real trading cannot be reset.'};
 if(!num(start)||start<0.01||start>1000)throw{code:400,msg:'Enter a starting balance from 0.01 to 1000 SOL.'};
 if(!trader||switching)throw{code:409,msg:'The bot is not running yet.'};await trader.reset(Math.round(start*1e9));const w=walletOf(active);if(w){w.start=start;persist()}console.log('practice account reset to',start,'SOL')}
function forgetLessons(){if(!trader)throw{code:409,msg:'The bot is not running yet.'};trader.forget()}
/* the switch between practice and real money. check only reports which wallet would be used. */
async function setWallet(id,check){const to=id==='real'?'real':'practice';if(id!=='real'&&!walletOf(id))throw{code:404,msg:'That wallet does not exist.'};
 if(switching)throw{code:409,msg:'Already switching.'};switching=true;try{
  let info={};
  if(to==='real'){try{const c=T.settings({...process.env,TRADER_MODE:'real'}),api=T.services(c,fetch);T.need(c,['jupKey']);await T.checkAccess(c,api);info={wallet:c.wallet,balance:(await api.balance())/1e9}}
   catch(e){throw{code:409,msg:'Real money is not ready: '+e.message}}}
  if(check||id===active)return info;
  const held=()=>{const x=trader&&trader.state();return traderReal()&&x&&(x.pos.length||x.pending)};
  const busyMsg={code:409,msg:'Real positions are still open. Press Stop, wait until they are sold, then switch.'};
  if(held())throw busyMsg;
  /* if the real bot has not started, its saved file says whether something is still open */
  if(traderReal()&&!trader){let x=null;try{x=JSON.parse(fs.readFileSync(here('trader-state-real.json'),'utf8'))}catch(e){if(e.code!=='ENOENT')throw busyMsg}if(x&&(x.pos.length||x.pending))throw busyMsg}
  clearTimeout(retry);if(starting)await starting;clearTimeout(retry);
  if(trader){await trader.close();if(held()){trader=null;await startTrader();throw busyMsg}trader=null}
  money=to;active=id;if(to==='practice')lastProp=id;mode='running';traderLog.length=0;persist();console.log('switched to',to==='real'?'REAL MONEY':'prop wallet '+walletOf(id).name);
  await startTrader();return info}finally{switching=false}}
async function setMoney(to,check){if(!['practice','real'].includes(to))throw{code:400,msg:'Unknown choice.'};return setWallet(to==='real'?'real':lastProp,check)}
/* the wallet list: the real wallet (the bot's own key) and the prop wallets with their saved balances */
const propFile=(id,kind)=>here(`trader-${kind}-${slotOf(id)}.json`);
function propBal(w){try{const x=w.id===active&&trader?trader.state():JSON.parse(fs.readFileSync(propFile(w.id,'state'),'utf8'));return Math.round((x.start+x.total)/1e5)/1e4}catch(e){return w.start}}
let realInfo={at:0,v:null};
async function realWallet(){if(Date.now()-realInfo.at<15000&&realInfo.v)return realInfo.v;
 const r={id:'real',type:'real',address:'',bal:null,ready:false,note:''};
 try{const c=T.settings({...process.env,TRADER_MODE:'real'});r.address=c.wallet||'';r.ready=!!c.wallet;if(!r.ready)r.note='No bot wallet yet. Add PHANTOM_PRIVATE_KEY to .env on your server (see REAL_TRADING.md).';
  if(r.ready){try{r.bal=(await Promise.race([T.services(c,fetch).balance(),new Promise((_,no)=>setTimeout(()=>no(new Error('timeout')),4000))]))/1e9}catch(e){r.note='Balance unavailable right now.'}}}
 catch(e){r.note='Real money is not set up: '+e.message}
 realInfo={at:Date.now(),v:r};return r}
async function walletList(){return{active,wallets:[await realWallet(),...wallets.map(w=>({id:w.id,type:'prop',name:w.name,start:w.start,bal:propBal(w)}))]}}
async function walletAction(b){
 if(b.action==='add'){const name=cleanName(b.name),start=Number(b.start);
  if(!name)throw{code:400,msg:'Give the wallet a name.'};if(!(start>=0.01&&start<=1000))throw{code:400,msg:'Enter a starting balance from 0.01 to 1000 SOL.'};
  if(wallets.length>=MAXW)throw{code:400,msg:`You can have up to ${MAXW} prop wallets. Remove one first.`};
  let id;do{id='p'+crypto.randomBytes(3).toString('hex')}while(walletOf(id));
  wallets.push({id,name,start:Math.round(start*1e4)/1e4});persist();console.log('prop wallet added:',name,start,'SOL');
  if(b.use)await setWallet(id);return{ok:true,id}}
 if(b.action==='select'){const info=await setWallet(String(b.id),b.check===true);return{ok:true,...info}}
 if(b.action==='rename'){const w=walletOf(String(b.id)),name=cleanName(b.name);if(!w)throw{code:404,msg:'That wallet does not exist.'};if(!name)throw{code:400,msg:'Give the wallet a name.'};w.name=name;persist();return{ok:true}}
 if(b.action==='remove'){const id=String(b.id),w=walletOf(id);if(!w)throw{code:404,msg:'That wallet does not exist.'};
  if(id===active)throw{code:409,msg:'This wallet is in use. Switch to another one first.'};if(wallets.length<2)throw{code:409,msg:'Keep at least one prop wallet.'};
  if(switching)throw{code:409,msg:'Already switching.'};
  wallets=wallets.filter(x=>x.id!==id);if(lastProp===id)lastProp=wallets.some(x=>x.id===active)?active:wallets[0].id;persist();
  for(const f of[propFile(id,'state'),propFile(id,'state')+'.tmp',propFile(id,'view'),propFile(id,'view')+'.tmp',here(`trader-${slotOf(id)}.lock`)])try{fs.unlinkSync(f)}catch(e){}
  console.log('prop wallet removed:',w.name);return{ok:true}}
 throw{code:400,msg:'Unknown wallet action.'}}
let starting=null;
function startTrader(){return starting=starting||launchTrader().finally(()=>{starting=null})}
async function launchTrader(){
 const log=m=>{const line=new Date().toISOString().slice(11,19)+' '+m;traderLog.push(line);if(traderLog.length>40)traderLog.shift();console.log('bot:',m)};
 try{const w=walletOf(active),c=T.settings({...process.env,TRADER_MODE:money,TRADER_SLOT:slotOf(active),PRACTICE_SOL:String(w?w.start:propStart())});trader=await T.launch(c,T.services(c,fetch),{log,control:n=>n==='STOP'?mode!=='running':n==='SELLALL'&&mode==='stopped'});traderError=''}
 catch(e){traderError=e.message;console.error('bot did not start:',e.message);retry=setTimeout(startTrader,60000)}}
const same=(a,b)=>{const h=x=>crypto.createHash('sha256').update(x).digest();return crypto.timingSafeEqual(h(a),h(b))};
const send=(res,code,obj,req)=>{let b=obj?JSON.stringify(obj):'';const head={'Content-Type':'application/json','Cache-Control':'no-store'};
 if(req&&/\bgzip\b/.test(req.headers['accept-encoding']||'')){b=zlib.gzipSync(b);head['Content-Encoding']='gzip'}res.writeHead(code,head);res.end(b)};
const body=req=>new Promise((ok,no)=>{let s='',n=0;req.on('data',c=>{n+=c.length;if(n>1e5){no({code:413,msg:'Too much data.'});req.destroy()}else s+=c});req.on('end',()=>{try{ok(JSON.parse(s||'{}'))}catch(e){no({code:400,msg:'Invalid request.'})}});req.on('error',no)});
const server=http.createServer(async(req,res)=>{try{
 const path=req.url.split('?')[0];
 if(path==='/'&&req.method==='GET'){if(!fs.existsSync(PAGE))return send(res,200,{runner:'ok'});res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});return res.end(fs.readFileSync(PAGE))}
 if(path==='/server'&&req.method==='GET')return send(res,200,{server:true});
 /* the dashboard's data requests (public, read only) */
 if(path.startsWith('/api/')&&req.method==='GET'){const r=await feeds(req.url);return send(res,r.status,r.body)}
 if(!same(req.headers.authorization||'','Bearer '+KEY))return send(res,401,{error:'Wrong key.'});
 if(path==='/state'&&req.method==='GET')return send(res,200,snapshot(),req);
 if(path==='/wallets'&&req.method==='GET')return send(res,200,await walletList());
 if(req.method==='POST'){const b=await body(req);
  if(path==='/settings'){setRules(b);return send(res,200,{ok:true})}
  if(path==='/mode'){setMode(b.mode);return send(res,200,{ok:true,mode})}
  if(path==='/money'){return send(res,200,{ok:true,...await setMoney(b.to,b.check===true)})}
  if(path==='/wallets'){return send(res,200,await walletAction(b))}
  if(path==='/forget'){forgetLessons();return send(res,200,{ok:true})}
  if(path==='/reset'){await resetBot(b.start);return send(res,200,{ok:true})}}
 send(res,404,{error:'Not found.'})}
 catch(e){if(!e.code)console.error(e);send(res,e.code||500,{error:e.msg||'Server error.'})}});
restore();
/* keep rules saved on the server; on the very first start keep an existing rules file */
if(fs.existsSync(rulesFile)&&!fs.existsSync(FILE)){try{const{off:o,...rules}=T.readRules(__dirname,D);Object.assign(cfg,rules);off=o}catch(e){console.error(e.message)}}
shareRules();
persist();
for(const sig of['SIGINT','SIGTERM'])process.on(sig,()=>{persist();if(trader)trader.saveView(true);process.exit(0)});
server.listen(PORT,'0.0.0.0',()=>{console.log('server listening on port',PORT);startTrader();
 if(process.env.TUNNEL==='cloudflare')require('./tunnel.js').start(PORT)});
