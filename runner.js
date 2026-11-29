#!/usr/bin/env node
/* Agent Sandbox server: runs the bot (trader.js) all the time, with or without a browser open, and serves the
   dashboard that shows and controls it: pause, stop, reset, trading rules. Needs Node 18+. No packages.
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
let mode='running',cfg={...D},off=[],trader=null,traderError='';const traderLog=[];
function persist(){try{fs.writeFileSync(FILE+'.tmp',JSON.stringify({v:3,mode,cfg,off}));fs.renameSync(FILE+'.tmp',FILE)}catch(e){console.error('could not save settings:',e.message)}}
function restore(){if(!fs.existsSync(FILE))return;
 try{const d=JSON.parse(fs.readFileSync(FILE,'utf8'));for(const k in T.RANGE){const v=(d.cfg||{})[k];if(num(v)&&v>=T.RANGE[k][0]&&v<=T.RANGE[k][1])cfg[k]=v}off=(d.off||[]).filter(switchable);
  /* once, after the update with stricter rug protection: older saved rules are raised to at least the new defaults */
  if(!(d.v>=2)){for(const k of['minLiq','minLp'])cfg[k]=Math.max(cfg[k],D[k]);for(const k of['maxTop10','maxDev','maxInsPct','sizePct'])cfg[k]=Math.min(cfg[k],D[k]);console.log('saved rules tightened to the new safety defaults')}
  /* once: the minimum coin age is off again */
  if(!(d.v>=3))cfg.minAge=0;
  /* state written by the older away-run version */
  mode=['running','paused','stopped'].includes(d.mode)?d.mode:d.run&&d.run.active===false?'paused':'running';console.log('restored settings ·',mode)}
 catch(e){console.error('State file is damaged, not starting over it:',e.message);process.exit(1)}}
const num=x=>typeof x==='number'&&isFinite(x);
const switchable=k=>k!=='K'&&AGENTS.some(a=>a.k===k);
/* the trading rules go to the bot automatically */
const rulesFile=here('trader-settings.json');
const traderReal=()=>process.env.TRADER_MODE==='real',webReal=()=>process.env.ALLOW_WEB_CONTROL_REAL==='yes',locked=()=>traderReal()&&!webReal();
function shareRules(){const out={...Object.fromEntries(Object.keys(T.RANGE).map(k=>[k,cfg[k]])),off};
 try{fs.writeFileSync(rulesFile+'.tmp',JSON.stringify(out,null,2));fs.renameSync(rulesFile+'.tmp',rulesFile)}catch(e){console.error('could not save trading rules:',e.message)}}
function snapshot(){const d=trader&&trader.dashboard(),x=trader&&trader.state();
 /* with real money locked, show the rules the bot is really using */
 const used=trader?trader.rules():null,shownCfg=locked()&&used?Object.fromEntries(Object.keys(T.RANGE).map(k=>[k,used[k]])):cfg;
 return{mode,now:Date.now(),cfg:shownCfg,off:traderReal()?[]:off,
  bot:{mode:traderReal()?'real':'practice',error:traderError,locked:locked(),log:traderLog.slice(-12),waiting:trader?trader.blocked():'',pending:x&&x.pending?x.pending.type+' '+x.pending.sym:''},
  s:d?d.s:null,tok:d?d.tok:{}}}
function setRules(b){if(!b.cfg||typeof b.cfg!=='object')throw{code:400,msg:'No settings received.'};
 if(locked())throw{code:403,msg:'Real trading rules cannot be changed from the web. See REAL_TRADING.md.'};
 const next={...cfg};
 for(const[k,[min,max]]of Object.entries(T.RANGE)){const v=b.cfg[k];if(v===undefined)continue;if(!num(v)||v<min||v>max)throw{code:400,msg:`${k} must be from ${min} to ${max}.`};next[k]=v}
 cfg=next;if(Array.isArray(b.off))off=b.off.filter(switchable);
 shareRules();persist()}
function setMode(m){if(!['running','paused','stopped'].includes(m))throw{code:400,msg:'Unknown mode.'};
 if(m==='running'&&locked()&&mode!=='running')throw{code:403,msg:'Real trading can be paused or stopped from the web, but not resumed. See REAL_TRADING.md.'};
 mode=m;persist();console.log('bot is now',m)}
async function resetBot(start){if(traderReal())throw{code:403,msg:'Real trading cannot be reset.'};
 if(!num(start)||start<0.01||start>1000)throw{code:400,msg:'Enter a starting balance from 0.01 to 1000 SOL.'};
 if(!trader)throw{code:409,msg:'The bot is not running yet.'};await trader.reset(Math.round(start*1e9));console.log('practice account reset to',start,'SOL')}
function forgetLessons(){if(locked())throw{code:403,msg:'With real money, lessons cannot be removed from the web. See REAL_TRADING.md.'};
 if(!trader)throw{code:409,msg:'The bot is not running yet.'};trader.forget()}
async function startTrader(){
 const log=m=>{const line=new Date().toISOString().slice(11,19)+' '+m;traderLog.push(line);if(traderLog.length>40)traderLog.shift();console.log('bot:',m)};
 try{const c=T.settings(process.env);trader=await T.launch(c,T.services(c,fetch),{log,control:n=>n==='STOP'?mode!=='running':n==='SELLALL'&&mode==='stopped'});traderError=''}
 catch(e){traderError=e.message;console.error('bot did not start:',e.message);setTimeout(startTrader,60000)}}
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
 if(req.method==='POST'){const b=await body(req);
  if(path==='/settings'){setRules(b);return send(res,200,{ok:true})}
  if(path==='/mode'){setMode(b.mode);return send(res,200,{ok:true,mode})}
  if(path==='/forget'){forgetLessons();return send(res,200,{ok:true})}
  if(path==='/reset'){await resetBot(b.start);return send(res,200,{ok:true})}}
 send(res,404,{error:'Not found.'})}
 catch(e){if(!e.code)console.error(e);send(res,e.code||500,{error:e.msg||'Server error.'})}});
restore();
/* keep rules saved on the server; on the very first start keep an existing rules file */
if(fs.existsSync(rulesFile)&&!fs.existsSync(FILE)){try{const{off:o,...rules}=T.readRules(__dirname,D);Object.assign(cfg,rules);off=o}catch(e){console.error(e.message)}}
if(!locked())shareRules();
persist();
for(const sig of['SIGINT','SIGTERM'])process.on(sig,()=>{persist();if(trader)trader.saveView(true);process.exit(0)});
server.listen(PORT,'0.0.0.0',()=>{console.log('server listening on port',PORT);startTrader();
 if(process.env.TUNNEL==='cloudflare')require('./tunnel.js').start(PORT)});
