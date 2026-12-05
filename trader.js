#!/usr/bin/env node
/* The bot. It trades for ONE wallet: yours. runner.js starts it and the dashboard shows and controls it.
   This file opens no port. Needs Node 18+ and a Jupiter API key. Setup: README.md and REAL_TRADING.md
     node trader.js                  run on its own, without the dashboard (practice unless TRADER_MODE=real; real trading starts without further questions)
   Trading rules come from trader-settings.json (made in the dashboard: Trading rules). Without it: 5% of equity
   per trade, 4 open positions, no daily limits.
     node trader.js check            test keys and wallet, trade nothing
     node trader.js status           show open positions and results
     node trader.js create-wallet    make a new Solana wallet in your Privy app
     node trader.js withdraw <address> <SOL|all> --yes
   Lessons from rug pulls are kept in trader-learned.json (see learn.js).
   While running: a file named STOP blocks new buys (open positions are still sold by the rules).
   A file named SELLALL sells everything and blocks new buys. */
'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),strategy=require('./strategy.js'),learn=require('./learn.js'),wallet=require('./wallet.js'),journal=require('./journal.js');
const SOL='So11111111111111111111111111111111111111112',LAM=1e9,CAIP='solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const ADDR=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const sol=l=>(l/LAM).toFixed(5)+' SOL',sleep=ms=>new Promise(r=>setTimeout(r,ms));

function loadEnv(dir){try{for(const line of fs.readFileSync(path.join(dir,'.env'),'utf8').split(/\r?\n/)){const m=line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);if(m&&!process.env[m[1]])process.env[m[1]]=m[2].replace(/^(["'])(.*)\1$/,'$2')}}catch(e){}}

function settings(env){
 const num=(k,d,min,max)=>{const raw=env[k];if(raw===undefined||raw==='')return d;const v=Number(raw);if(!isFinite(v)||v<min||v>max)throw new Error(`${k} must be a number from ${min} to ${max}`);return v};
 const mode=env.TRADER_MODE||'practice';
 if(!['practice','real'].includes(mode))throw new Error('TRADER_MODE must be practice or real');
 /* which saved account this run uses: real money, or one of the practice (prop) wallets. The default practice wallet keeps the old file names. */
 const slot=mode==='real'?'real':env.TRADER_SLOT||'practice';
 if(!/^(real|practice|p[0-9a-f]{6})$/.test(slot))throw new Error('TRADER_SLOT is not valid');
 /* each sandbox has its own trading rules file and its own lessons */
 const rulesFile=env.TRADER_RULES||'trader-settings.json',learnedFile=env.TRADER_LEARNED||'trader-learned.json';
 if(!/^trader-settings(-p[0-9a-f]{6})?\.json$/.test(rulesFile)||!/^trader-learned(-p[0-9a-f]{6})?\.json$/.test(learnedFile))throw new Error('TRADER_RULES or TRADER_LEARNED is not valid');
 const c={mode,slot,rulesFile,learnedFile,real:mode==='real',
  practiceStart:Math.round(num('PRACTICE_SOL',1,0.01,1000)*LAM),
  reserve:Math.round(num('RESERVE_SOL',0.02,0.005,10)*LAM),
  slip:num('SLIPPAGE_BPS',500,10,3000),sellSlipMax:num('SELL_MAX_SLIPPAGE_BPS',2500,100,5000),impact:num('MAX_PRICE_IMPACT_PCT',5,0.1,25),
  prio:num('MAX_PRIORITY_FEE_LAMPORTS',1000000,0,10000000),practiceFee:num('PRACTICE_FEE_LAMPORTS',500000,0,10000000),
  jupKey:env.JUPITER_API_KEY||'',jupGap:num('JUPITER_MIN_MS',1100,0,60000),rpc:env.SOLANA_RPC_URL||'https://api.mainnet-beta.solana.com',
  tz:(env.JOURNAL_TZ||'UTC').trim(),appId:env.PRIVY_APP_ID||'',secret:env.PRIVY_APP_SECRET||'',walletId:env.PRIVY_WALLET_ID||'',wallet:env.WALLET_ADDRESS||'',
  signer:null};
 /* a key of its own wallet takes the place of Privy. Kept out of sight, so printing the settings cannot show it. */
 if(!journal.validTz(c.tz))throw new Error('JOURNAL_TZ is not a known time zone (example: Europe/Amsterdam)');
 if(env.PHANTOM_PRIVATE_KEY){const w=wallet.load(env.PHANTOM_PRIVATE_KEY);Object.defineProperty(c,'signer',{value:w,enumerable:false});c.wallet=w.address}
 return c}
const walletKeys=c=>c.signer?[]:['appId','secret','walletId','wallet'];
async function checkAccess(c,api){need(c,walletKeys(c));if(!c.signer){const w=await api.walletInfo();if(w.address!==c.wallet)throw new Error('WALLET_ADDRESS does not match the Privy wallet')}}
function need(c,keys){if(!c.signer&&keys.includes('appId')&&!c.appId&&!c.secret)throw new Error('Missing in .env: PHANTOM_PRIVATE_KEY');
 const names={jupKey:'JUPITER_API_KEY',appId:'PRIVY_APP_ID',secret:'PRIVY_APP_SECRET',walletId:'PRIVY_WALLET_ID',wallet:'WALLET_ADDRESS'};
 const miss=keys.filter(k=>!c[k]).map(k=>names[k]);if(miss.length)throw new Error('Missing in .env: '+miss.join(', '))}

/* trading rules, same names and ranges as the dashboard sliders; 0 switches a daily limit off */
const RANGE={sizePct:[1,50],maxPos:[1,12],maxBuys:[0,200],dayLoss:[0,90],tp:[5,200],sl:[3,50],trail:[3,40],hold:[1,120],minLiq:[5000,100000],maxTop10:[10,80],minVol:[1,10],minScore:[20,95],maxDev:[0,30],minLp:[0,100],maxInsPct:[0,60],minDevAge:[0,30],
 maxTop1:[1,50],minHolders:[0,1000],maxWarns:[0,6],maxInsiders:[0,200],liqDrop:[0,80],learn:[0,1]};
function readRules(dir,D,name='trader-settings.json'){let given={};const f=path.join(dir,name);
 if(fs.existsSync(f)){try{given=JSON.parse(fs.readFileSync(f,'utf8'))}catch(e){throw new Error(name+' is not valid JSON')}if(!given||typeof given!=='object')throw new Error(name+' is not valid')}
 const out={};for(const[k,[min,max]]of Object.entries(RANGE)){const v=given[k]===undefined?D[k]:given[k];if(typeof v!=='number'||!(v>=min&&v<=max))throw new Error(`${name}: ${k} must be a number from ${min} to ${max}`);out[k]=v}
 out.off=Array.isArray(given.off)?given.off.filter(k=>typeof k==='string'&&k!=='K'):[]; /* agents switched off on the dashboard, practice only */
 return out}
const describe=r=>`per trade ${r.sizePct}% of equity · max ${r.maxPos} open · ${r.maxBuys?r.maxBuys+' buys a day':'no daily buy limit'} · ${r.dayLoss?'daily loss limit '+r.dayLoss+'%':'no daily loss limit'} · take profit ${r.tp}% · stop loss ${r.sl}%`;

/* ---------- services ---------- */
function services(c,fetchFn){
 const call=async(url,opt={},what)=>{const r=await fetchFn(url,{...opt,signal:AbortSignal.timeout(opt.ms||20000)});let j;try{j=await r.json()}catch(e){}
  if(!r.ok||!j)throw new Error(`${what} answered ${r.status}${j&&(j.error||j.message)?': '+String(j.error&&j.error.message||j.error||j.message).slice(0,200):''}`);return j};
 const rpc=async(method,params)=>{const j=await call(c.rpc,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})},'Solana RPC');
  if(j.error)throw new Error('Solana RPC: '+String(j.error.message).slice(0,200));return j.result};
 let last=0,queue=Promise.resolve();
 const jup=(url,opt={})=>{const run=queue.then(async()=>{await sleep(Math.max(0,last+c.jupGap-Date.now()));last=Date.now();
   return call('https://api.jup.ag/swap/v2'+url,{...opt,headers:{'x-api-key':c.jupKey,...opt.headers}},'Jupiter')});queue=run.catch(()=>{});return run};
 const privy=(url,body)=>call('https://api.privy.io/v1'+url,{method:body?'POST':'GET',headers:{'privy-app-id':c.appId,Authorization:'Basic '+Buffer.from(c.appId+':'+c.secret).toString('base64'),'content-type':'application/json'},body:body&&JSON.stringify(body)},'Privy');
 return{
  order:q=>jup('/order?'+new URLSearchParams(q)),
  execute:b=>call('https://api.jup.ag/swap/v2/execute',{method:'POST',ms:60000,headers:{'x-api-key':c.jupKey,'content-type':'application/json'},body:JSON.stringify(b)},'Jupiter'), /* its own rate limit, so it does not wait behind quotes */
  sign:async tx=>{if(c.signer)return c.signer.sign(tx).tx;const j=await privy(`/wallets/${c.walletId}/rpc`,{method:'signTransaction',params:{transaction:tx,encoding:'base64'}});const s=j.data&&j.data.signed_transaction;if(!s)throw new Error('Privy returned no signed transaction');return s},
  signAndSend:async tx=>{if(c.signer){const s=c.signer.sign(tx);await rpc('sendTransaction',[s.tx,{encoding:'base64',preflightCommitment:'confirmed'}]);return s.signature}
   return(await privy(`/wallets/${c.walletId}/rpc`,{method:'signAndSendTransaction',caip2:CAIP,params:{transaction:tx,encoding:'base64'}})).data.hash},
  walletInfo:()=>privy('/wallets/'+c.walletId),
  createWallet:()=>privy('/wallets',{chain_type:'solana'}),
  balance:async()=>(await rpc('getBalance',[c.wallet,{commitment:'confirmed'}])).value,
  tokens:async mint=>{const r=await rpc('getTokenAccountsByOwner',[c.wallet,{mint},{encoding:'jsonParsed',commitment:'confirmed'}]);
   return r.value.reduce((a,x)=>a+BigInt(x.account.data.parsed.info.tokenAmount.amount),0n)},
  emptyAccounts:async mint=>{const r=await rpc('getTokenAccountsByOwner',[c.wallet,{mint},{encoding:'jsonParsed',commitment:'confirmed'}]);
   return r.value.filter(x=>x.account.data.parsed.info.tokenAmount.amount==='0').map(x=>({address:x.pubkey,program:x.account.owner}))},
  simulate:async tx=>(await rpc('simulateTransaction',[tx,{encoding:'base64',sigVerify:false,commitment:'confirmed',accounts:{encoding:'base64',addresses:[c.wallet]}}])).value,
  /* exact change of the wallet's SOL in one transaction, fees and rent included */
  delta:async sig=>{const t=await rpc('getTransaction',[sig,{encoding:'json',commitment:'confirmed',maxSupportedTransactionVersion:0}]);if(!t||!t.meta||t.meta.err)return null;
   const i=t.transaction.message.accountKeys.indexOf(c.wallet);return i<0?null:t.meta.postBalances[i]-t.meta.preBalances[i]},
  blockhash:async()=>(await rpc('getLatestBlockhash',[{commitment:'finalized'}])).value.blockhash,
  /* pump.fun coins: whether the bonding curve is complete, which means the coin is moving (migrating) or has moved to its own pool. null for other coins. */
  curve:async mint=>{const r=await rpc('getAccountInfo',[pda([Buffer.from('bonding-curve'),key(mint)],PUMP),{encoding:'base64',commitment:'confirmed'}]);
   if(!r||!r.value||r.value.owner!==PUMP)return null;const d=Buffer.from(r.value.data[0],'base64');return d.length>48?{complete:d[48]===1}:null}}}

/* ---------- trader ---------- */
function createTrader({c,api,feeds,dir,store=null,now=Date.now,log=console.log,pendingMs=150000,retryMs=1500,studyMs=180000,noRouteMs=300000,control=()=>false,onTrade=()=>{},migrateMs=900000}){
 /* onTrade: told about every buy and sell (runner.js turns them into phone notifications). Never stops the bot. */
 const tell=e=>{try{onTrade(e)}catch(x){}};
 const {D,AGENTS,cfg}=strategy(),FILE=path.join(dir,`trader-state-${c.slot}.json`),flag=n=>fs.existsSync(path.join(dir,n))||control(n);
 /* run: changes at every reset, so saved trades of an earlier practice account stay apart. days: the journal totals */
 const empty=start=>({wallet:c.wallet,start,pos:[],pending:null,closed:[],seen:[],day:'',dayEq:0,dayPnl:0,dayBuys:0,total:0,trades:0,wins:0,buys:0,run:'r'+now().toString(36),days:{},tz:c.tz});
 const dayOf=journal.dayKey(c.tz);
 let S=empty(c.real?0:c.practiceStart);
 /* what was learned from rug pulls, kept apart from the trade records and shared by practice and real */
 const LEARNED=path.join(dir,c.learnedFile);let LN=learn.fresh();
 try{if(fs.existsSync(LEARNED))LN={...LN,...JSON.parse(fs.readFileSync(LEARNED,'utf8'))}}catch(e){throw new Error(c.learnedFile+' is damaged. Repair it, or delete it to forget the lessons.')}
 /* rules: yours. cfg: what is enforced, which is yours made stricter by the lessons */
 let rules=readRules(dir,D,c.rulesFile),shown=JSON.stringify(rules),bad='';
 const enforce=()=>Object.assign(cfg,learn.effective(rules,LN));enforce();
 /* re-read while running; a broken file keeps the last good rules */
 function reload(){try{const r=readRules(dir,D,c.rulesFile),j=JSON.stringify(r);bad='';if(j!==shown){rules=r;shown=j;enforce();log('new rules: '+describe(r))}}catch(e){if(e.message!==bad)log(e.message+' · keeping the previous rules');bad=e.message}}
 if(fs.existsSync(FILE)){const old=JSON.parse(fs.readFileSync(FILE,'utf8'));S={...S,...old}; /* a damaged file throws: never start over it */
  if(old.trades===undefined){S.trades=S.closed.length;S.wins=S.closed.filter(x=>x.pnl>0).length;S.buys=S.trades+S.pos.length}
  /* the journal starts from the trades still in the file; a new time zone sorts them into days again */
  if(old.days===undefined||old.tz!==c.tz){S.days=journal.build(S.closed,dayOf);S.tz=c.tz}
  if(c.real&&S.wallet!==c.wallet&&(S.pos.length||S.pending))throw new Error('The saved positions belong to another wallet. Check WALLET_ADDRESS.');S.wallet=c.wallet}
 const write=(f,data)=>{fs.writeFileSync(f+'.tmp',data);fs.renameSync(f+'.tmp',f)};
 const save=()=>write(FILE,JSON.stringify(S,null,1));
 const saveLearned=()=>write(LEARNED,JSON.stringify(LN,null,1));
 /* what only the dashboard needs: agent scores, decisions, coin details and the balance line. Losing it loses no money data. */
 const VIEW=path.join(dir,`trader-view-${c.slot}.json`);
 const blank=()=>({st:AGENTS.map(()=>({p:0,f:0,s:'idle',n:'waiting',h:[]})),chips:[],tok:{},hist:[],recent:[],pk:0,dd:0,cash:0,n:0,filt:0,chip:'READY',vd:'waiting for the first coin…',lastOk:0});
 let V=blank(),savedView=0,marked=0;
 try{if(fs.existsSync(VIEW)){const v=JSON.parse(fs.readFileSync(VIEW,'utf8'));V={...V,...v};if(!Array.isArray(V.st)||V.st.length!==AGENTS.length)V.st=blank().st}}catch(e){log('dashboard history was damaged and starts again (trades and positions are not affected)')}
 /* only keep details of coins the dashboard still shows */
 function trim(){const keep=new Set([...S.pos.map(p=>p.mint),...S.closed.slice(0,200).map(x=>x.mint),...V.chips.map(x=>x.id),...V.st.flatMap(x=>x.h.map(h=>h.id))]);for(const id in V.tok)if(!keep.has(id))delete V.tok[id]}
 function saveView(force){if(!force&&now()-savedView<10000)return;savedView=now();try{trim();write(VIEW,JSON.stringify(V))}catch(e){log('could not save dashboard history: '+e.message)}}
 const roll=()=>{const d=new Date(now()).toISOString().slice(0,10);if(S.day!==d){S.day=d;S.dayEq=0;S.dayPnl=0;S.dayBuys=0;save()}};
 /* open positions count at what they would sell for now; one that cannot be quoted counts as worth nothing */
 const openPnl=()=>S.pos.reduce((a,p)=>a+((now()-p.quotedAt<120000?p.value:0)-p.cost),0);
 const worth=()=>S.pos.reduce((a,p)=>a+p.value,0);
 const equity=async()=>c.real?(await api.balance())+worth():S.start+S.total+openPnl();
 const invested=()=>S.pos.reduce((a,p)=>a+p.cost,0);
 /* one point of the balance line; skipped while a transaction or a price is unknown, so the line never shows a false drop */
 async function mark(){const t=now();if(S.pending||t-marked<(c.real?10000:5000)||S.pos.some(p=>t-p.quotedAt>=120000))return;marked=t;
  const cash=c.real?await api.balance():S.start+S.total-invested(),e=cash+worth();if(S.pending)return;
  if(c.real&&!S.start&&e>0){S.start=e;save()}V.cash=cash;if(!S.start)return;
  V.pk=Math.max(V.pk||e,e);V.dd=Math.max(V.dd,(V.pk-e)/V.pk);
  const h=V.hist,l=h[h.length-1];if(l&&t<l[0])return;
  if(h.length>1&&t-h[h.length-2][0]<5000)h[h.length-1]=[t,e];else h.push([t,e]);
  if(h.length>720)V.hist=h.filter((p,i)=>i>360||i%2===0);saveView()}
 async function startDay(){roll();if(!S.dayEq&&!S.pending){S.dayEq=await equity();save()}}
 const lossHit=()=>rules.dayLoss>0&&S.dayEq>0&&-(S.dayPnl+Math.min(0,openPnl()))>=S.dayEq*rules.dayLoss/100;
 function blocked(){roll();
  if(flag('SELLALL'))return'stopped, selling everything';if(flag('STOP'))return'paused';
  if(S.pending)return'waiting for a transaction to settle';if(S.pos.length>=rules.maxPos)return`${S.pos.length}/${rules.maxPos} positions open`;
  if(lossHit())return'daily loss limit reached (resets at 00:00 UTC)';
  if(rules.maxBuys>0&&S.dayBuys>=rules.maxBuys)return'daily buy limit reached';return''}

 function finish(p,got,why){const pnl=got-p.cost;roll();S.dayPnl+=pnl;S.total+=pnl;S.pos=S.pos.filter(x=>x.mint!==p.mint);S.pending=null;S.trades++;if(pnl>0)S.wins++;
  const x={at:now(),sym:p.sym,mint:p.mint,cost:p.cost,got,pnl,why,dur:now()-p.t0,feat:p.feat,liq0:p.liq0,px0:p.px0};x.id=tradeId(x);
  S.closed.unshift(x);journal.add(S.days,dayOf(x.at),x);trimClosed();save();synced=0;
  /* every losing trade gets a second look a few minutes later, when a rug has become visible */
  if(pnl<0&&!why.startsWith('no longer in wallet')){LN.queue.push({mint:p.mint,sym:p.sym,cost:p.cost,got,feat:p.feat,liq0:p.liq0,px0:p.px0,due:now()+(why==='liquidity drop'?Math.min(studyMs,60000):studyMs),tries:0,mode:c.mode});if(LN.queue.length>100)LN.queue.shift();saveLearned()}
  const t=V.tok[p.mint];if(t)t.hist=p.hist;V.cash+=got;marked=0;V.chip='TRADE CLOSED · '+p.sym;V.vd=`${p.sym} sold (${shownWhy(why)}) → ${pnl>=0?'+':''}${sol(pnl)}`;saveView(true);
  log(`SOLD ${p.sym} (${why}) · result ${sol(pnl)} · today ${sol(S.dayPnl)}`);
  tell({type:'sell',sym:p.sym,mint:p.mint,cost:p.cost,got,pnl,why:shownWhy(why),dur:x.dur,day:S.dayPnl,real:c.real})}
 /* the file keeps the last 500 trades; with Supabase the last 200, plus any not saved there yet (at most 1000) */
 const tradeId=x=>`${c.slot}-${S.run}-${x.at.toString(36)}-${String(x.mint).slice(0,8)}`;
 function trimClosed(){const k=S.closed;if(!store){k.length=Math.min(k.length,500);return}
  if(k.length>200)S.closed=k.filter((x,i)=>i<200||!x.up).slice(0,1000)}
 /* send closed trades to Supabase, a few at a time, beside the trading loop */
 let syncing=false,synced=0,syncWait=0,syncErr='';
 async function sync(){if(!store||syncing||retired||now()<syncWait||now()-synced<5000)return;
  const todo=S.closed.filter(x=>!x.up).slice(-100);if(!todo.length){synced=now();return}syncing=true;
  try{const run=S.run;todo.forEach(x=>{x.id=x.id||tradeId(x)});
   await store.put(todo.map(x=>({id:x.id,sandbox:c.slot,mode:c.mode,run,day:dayOf(x.at),at:new Date(x.at).toISOString(),sym:x.sym,mint:x.mint,cost:x.cost,got:x.got,pnl:x.pnl,pnl_sol:x.pnl/LAM,why:x.why,dur_ms:x.dur||0,feat:x.feat||null})));
   if(run===S.run){todo.forEach(x=>{x.up=1});trimClosed();save()}
   synced=now();syncWait=0;if(syncErr){syncErr='';log('Supabase: saving trades works again')}}
  catch(e){syncWait=now()+60000;if(e.message!==syncErr){syncErr=e.message;log(e.message+' · trades stay in the file and are sent later')}}
  finally{syncing=false}}
 /* the journal: day totals in SOL, and the trades of one day */
 function journalView(){const L=v=>v/LAM,days={};
  for(const[k,d]of Object.entries(S.days))days[k]={p:L(d.p),n:d.n,w:d.w,gw:L(d.gw),gl:L(d.gl),hi:L(d.hi),lo:L(d.lo),t:d.t};
  const last=S.closed[S.closed.length-1];
  return{tz:c.tz,days,today:dayOf(now()),store:store?'supabase':'file',kept:S.closed.length,oldest:last?last.at:0,unsaved:store?S.closed.filter(x=>!x.up).length:0,storeError:syncErr}}
 async function dayTrades(date){if(!/^\d{4}-\d{2}-\d{2}$/.test(String(date||'')))throw new Error('Unknown day.');
  const L=v=>v/LAM,row=x=>({at:x.at,id:x.mint,sym:x.sym,pnl:L(x.pnl),pct:x.cost?(x.got/x.cost-1)*100:0,why:shownWhy(x.why),dur:x.dur||0});
  const local=S.closed.filter(x=>dayOf(x.at)===date).map(row),n=(S.days[date]||{}).n||0;
  if(store){try{const rows=await store.day({sandbox:c.slot,run:S.run,day:date}),seen=new Set(rows.map(r=>r.at+r.mint));
    const all=rows.map(r=>row({at:Date.parse(r.at),mint:r.mint,sym:r.sym,pnl:+r.pnl,cost:+r.cost,got:+r.got,why:r.why,dur:+r.dur_ms}))
     .concat(S.closed.filter(x=>!x.up&&dayOf(x.at)===date&&!seen.has(new Date(x.at).toISOString()+x.mint)).map(row)).sort((a,b)=>b.at-a.at);
    return{date,from:'supabase',trades:all,missing:Math.max(0,n-all.length)}}
   catch(e){return{date,from:'file',trades:local,missing:Math.max(0,n-local.length),note:e.message}}}
  return{date,from:'file',trades:local,missing:Math.max(0,n-local.length)}}
 function open(x,qty,cost){S.pos.push({sym:x.sym,mint:x.mint,qty:String(qty),spent:x.spent,cost,value:x.value,peak:x.value,t0:x.t0,quotedAt:now(),fails:0,hist:[1],feat:x.feat});S.pending=null;S.buys++;save();
  V.cash-=cost;marked=0;V.chip='ENTERED · '+x.sym;V.vd=`${x.sym} bought for ${sol(cost)}`;V.chips.forEach(k=>{if(k.id===x.mint){k.ok=true;k.txt='entered'}});
  log(`BOUGHT ${x.sym} for ${sol(cost)} (fees included)`);
  tell({type:'buy',sym:x.sym,mint:x.mint,cost,real:c.real})}

 /* settle the one transaction in flight by looking at the chain, never by assuming */
 async function settle(res){const x=S.pending;if(!x)return;
  if(res&&res.signature)x.sig=res.signature;if(res&&res.status==='Success')x.reported=true;
  const expired=now()-x.t0>=pendingMs,failedSell=x.type==='sell'&&res&&res.status==='Failed'; /* selling again cannot spend twice, buying again can */
  if(!x.reported&&!expired&&!failedSell){save();return}
  const qty=await api.tokens(x.mint),done=x.type==='buy'?qty>0n:qty===0n;
  if(!done){if(!x.reported){S.pending=null;save();log(`${x.type} of ${x.sym} did not happen`);if(x.type==='buy')V.chips.forEach(k=>{if(k.id===x.mint){k.ok=false;k.txt='buy did not happen'}})}
   else if(expired&&!x.warned){x.warned=true;save();log(`WARNING: ${x.type} of ${x.sym} reported success but the wallet does not show it. Check solscan.io. No new trades until this clears.`)}return}
  let d=null;if(x.sig)for(let i=0;i<5&&d===null;i++){d=await api.delta(x.sig).catch(()=>null);if(d===null)await sleep(retryMs)}
  if(d===null){d=(await api.balance())-x.before}
  if(x.type==='buy')open(x,qty,d<0?-d:x.spent);else{const p=S.pos.find(q=>q.mint===x.mint);if(!p){S.pending=null;save();return}finish(p,d,x.why);await reclaim(S.closed[0])}}

 /* closing the emptied token account returns its deposit (about 0.002 SOL) to the wallet */
 async function reclaim(rec){try{for(const a of await api.emptyAccounts(rec.mint)){
   const sig=await api.signAndSend(closeTx(c.wallet,a.address,a.program,await api.blockhash()));
   let d=null;for(let i=0;i<5&&d===null;i++){await sleep(retryMs);d=await api.delta(sig).catch(()=>null)}
   if(d!==null){roll();const won=rec.pnl>0;S.dayPnl+=d;S.total+=d;rec.got+=d;rec.pnl+=d;S.wins+=(rec.pnl>0)-won;V.cash+=d;marked=0;save();log(`deposit returned for ${rec.sym}: ${sol(d)}`)}}}
  catch(e){log(`could not return the deposit for ${rec.sym}: ${e.message}`)}}

 /* refuse a transaction that does not simulate or would take more SOL than this trade should */
 async function guard(tx,before,maxOut){const sim=await api.simulate(tx);
  if(sim.err)throw new Error('simulation failed: '+JSON.stringify(sim.err).slice(0,120));
  const a=sim.accounts&&sim.accounts[0];if(!a)throw new Error('simulation did not report the wallet balance');
  if(before-a.lamports>maxOut)throw new Error(`transaction would take ${sol(before-a.lamports)}, limit ${sol(maxOut)}`)}
 const quoteFor=(inputMint,outputMint,amount,slip,taker)=>({inputMint,outputMint,amount:String(amount),slippageBps:String(slip),...(taker?{taker:c.wallet,priorityFeeLamports:String(c.prio),broadcastFeeType:'maxCap'}:{})});
 function checkOrder(o,q){if(o.inputMint!==q.inputMint||o.outputMint!==q.outputMint||String(o.inAmount)!==q.amount||!(Number(o.outAmount)>0))throw new Error('Jupiter answered with a different trade than asked')}
 async function send(x,q,maxOut){
  const before=await api.balance(),o=await api.order(q);checkOrder(o,q);
  if(!o.transaction)throw new Error('Jupiter could not build the transaction: '+(o.errorMessage||'unknown reason'));
  await guard(o.transaction,before,maxOut);
  const signed=await api.sign(o.transaction);
  S.pending={...x,before,t0:now()};if(x.type==='buy')S.dayBuys++;save(); /* written before sending, so a restart cannot buy twice */
  let res=null;try{res=await api.execute({signedTransaction:signed,requestId:o.requestId,lastValidBlockHeight:o.lastValidBlockHeight})}
  catch(e){log(`no clear answer for ${x.type} of ${x.sym}: ${e.message}. Checking the wallet before doing anything else.`)}
  if(res&&res.status!=='Success')log(`${x.type} of ${x.sym} reported ${res.status}: ${res.error||''}`);
  await settle(res)}

 async function buy(t){await startDay();const why=blocked();if(why)return why;
  const total=await equity(),size=Math.floor(total*rules.sizePct/100);
  if(size<1000000)return`trade size ${sol(size)} is too small (minimum 0.001 SOL)`;
  if(!c.real&&S.start+S.total-invested()<size+c.practiceFee)return'not enough practice SOL';
  const q=quoteFor(SOL,t.addr,size,c.slip),o=await api.order(q);checkOrder(o,q);
  const impact=o.priceImpact!=null?Math.abs(Number(o.priceImpact)):o.priceImpactPct!=null?Math.abs(Number(o.priceImpactPct))*100:NaN;
  if(!(impact<=c.impact))return`price impact ${isFinite(impact)?impact.toFixed(1)+'%':'unknown'}`;
  /* only buy what can be sold again straight away at a sane price */
  const bq=quoteFor(t.addr,SOL,o.outAmount,c.slip),back=await api.order(bq);checkOrder(back,bq);
  const value=Number(back.outAmount),trip=(1-value/size)*100;
  if(trip>Math.min(rules.sl*.7,c.impact*2))return`buying and selling at once would lose ${trip.toFixed(1)}%`;
  const x={type:'buy',sym:t.sym,mint:t.addr,spent:size,value,
   feat:{liq:t.liq,lp:t.lp,top10:t.top10,top1:t.top1,devPct:t.devPct,insPct:t.insPct,ins:t.ins,holders:t.holders,warns:t.warns,devAge:t.devAge>=99?null:t.devAge,age:t.age,score:t.score,creator:t.creator}};
  if(!c.real){const late=blocked();if(late)return late;S.dayBuys++;open({...x,t0:now()},o.outAmount,size+c.practiceFee);return''}
  const bal=await api.balance();if(bal<size+c.reserve)return`not enough SOL (${sol(bal)}, need ${sol(size+c.reserve)})`;
  if(await api.tokens(t.addr)>0n)return'wallet already holds this coin';
  const again=blocked();if(again)return again;
  await send(x,{...q,...quoteFor(SOL,t.addr,size,c.slip,true)},size+c.prio+10000000);return''}

 async function sell(p,why){if(S.pending)return;
  if(!c.real){const q=quoteFor(p.mint,SOL,p.qty,c.slip),o=await api.order(q);checkOrder(o,q);return finish(p,Math.max(0,Number(o.outAmount)-c.practiceFee),why)}
  const qty=await api.tokens(p.mint);
  if(qty===0n){p.empty=(p.empty||0)+1;if(p.empty>=3)finish(p,0,'no longer in wallet (sold or moved outside the bot)');return}
  p.empty=0;const slip=Math.min(c.sellSlipMax,c.slip*2**Math.min(p.fails,4));p.fails++;save(); /* wider slippage after each failed attempt */
  await send({type:'sell',sym:p.sym,mint:p.mint,why},quoteFor(p.mint,SOL,qty,slip,true),c.prio+10000000)}

 function reason(p){const r=(p.value/p.spent-1)*100;
  if(flag('SELLALL'))return'SELLALL';
  if(p.mig)return''; /* migrating: the price is not real, so no exits until it trades again */
  if(p.dropped)return'liquidity drop';
  if(r>=rules.tp)return'take profit';if(r<=-rules.sl)return'stop loss';
  if(p.peak>p.spent*1.1&&p.value<=p.peak*(1-rules.trail/100))return'trailing stop';
  if(now()-p.t0>=rules.hold*60000)return'time limit';return''}
 const get=async p=>{const r=await feeds(p);if(r.status>=400)return null;if(!r.body.error)V.lastOk=now();return r.body};
 /* get out as soon as the pool of a held coin shrinks: that is how many rug pulls start */
 async function watchPools(){if(!(cfg.liqDrop>0)||!S.pos.length)return;let t;
  const j=await Promise.race([get('/api/live?a='+S.pos.map(p=>p.mint).join(',')).catch(()=>null),new Promise(r=>{t=setTimeout(r,2500,null)})]);clearTimeout(t);
  if(j)for(const p of S.pos){const x=j[p.mint];if(!x||x.liq==null||p.mig)continue;
   if(!p.liq0){if(x.liq>0){p.liq0=x.liq;p.px0=x.px}continue}
   const fell=(1-x.liq/p.liq0)*100;if(fell>=cfg.liqDrop&&!p.dropped){if(await migrating(p))continue;p.dropped=true;log(`WARNING: liquidity of ${p.sym} fell ${fell.toFixed(0)}%, selling`)}}}
 /* Migration: a pump.fun coin that sells out its bonding curve moves to its own pool. For a few minutes Jupiter has no price,
    or a nonsense one, and the old pool empties: it looks like -100% or a rug pull. If the coin's bonding curve on the chain
    says complete, the bot holds (no stop loss, trailing stop, liquidity or time exits) and keeps the last real price,
    until the coin trades normally again or migrateMs has passed. */
 /* 'open' (still on its bonding curve), 'done' (sold out: migrating or migrated), 'none' (not a pump.fun coin), or null if the chain could not be asked */
 async function curveNow(p){try{const r=await api.curve(p.mint);delete p.curveErr;return r?(r.complete?'done':'open'):'none'}
  catch(e){if(!p.curveErr)log(`could not check the bonding curve of ${p.sym}: ${e.message}`);p.curveErr=1;return null}}
 /* only a coin that was still on its curve after the bot bought it can be migrating; one that had moved before is judged normally */
 async function migrating(p){if(p.mig)return now()-p.mig<migrateMs||(migEnd(p,false),false);if(p.migOver||p.curve0!=='open')return false;
  if(!(now()-(p.curveAt||0)<15000)){p.curveAt=now();p.curveLast=await curveNow(p)}if(p.curveLast!=='done')return false;
  p.mig=now();save();V.chip='MIGRATING · '+p.sym;V.vd=`${p.sym} is moving to its own pool: price paused, holding`;
  log(`MIGRATING ${p.sym}: it is moving to its own pool, so there is no real price for now · holding until it trades again (at most ${Math.round(migrateMs/60000)} minutes)`);
  return true}
 /* the phone hears about it only once the price is really paused, not for a migration that is over at once */
 const paused=p=>{if(!p.migTold){p.migTold=1;tell({type:'migrate',sym:p.sym,mint:p.mint,real:c.real})}};
 function migEnd(p,ok){const m=Math.round((now()-p.mig)/60000);delete p.mig;p.migOver=true;p.liq0=0;delete p.dropped;delete p.noRoute;
  if(ok)log(`${p.sym} finished migrating after ${m} min, trading on its new pool · normal rules again`);
  else{log(`${p.sym}: still no real price ${m} min after its migration began · normal rules apply again`)}save()}
 /* look back at one losing trade that is due; runs beside the trading loop so it never delays a sale */
 let studying=false,retired=false;
 async function study(){if(studying||retired)return;const job=LN.queue.find(x=>now()>=x.due);if(!job)return;studying=true;try{
   const ask=async u=>{try{return await get(u)}catch(e){return null}};
   const[lv,report]=await Promise.all([ask('/api/live?a='+job.mint),ask(`/api/safety?mint=${job.mint}&again=1`)]);
   if(retired||!LN.queue.includes(job))return; /* forgotten while we were looking */
   const live=lv&&lv[job.mint];
   if(!live&&!report&&++job.tries<3){job.due=now()+60000;saveLearned();return}
   LN.queue.splice(LN.queue.indexOf(job),1);
   const x=learn.study({L:LN,rules,trade:job,live,report,closed:S.closed,now:now()});
   if(x){enforce();log(`LESSON from ${x.sym}: ${x.cause} · ${x.changes.join(' · ')}`)}
   saveLearned()}finally{studying=false}}
 function forget(){LN=learn.fresh();enforce();saveLearned();log('lessons forgotten, your own rules apply again')}
 let busy=false;
 async function manage(){if(busy)return;busy=true;try{reload();roll();
   if(S.pending){await settle(null);return}
   for(const p of S.pos)if(!p.curve0&&!(p.curveErr&&now()-p.curveTry<60000)){p.curveTry=now();const r=await curveNow(p);if(r)p.curve0=r} /* once per coin, soon after buying */
   await watchPools();
   const fresh=new Set();
   /* a coin Jupiter cannot quote is asked about less often, and reported only now and then */
   const waiting=p=>p.retryAt>now()&&!flag('SELLALL');
   for(const p of[...S.pos]){if(waiting(p))continue;
    try{const q=quoteFor(p.mint,SOL,p.qty,c.slip),o=await api.order(q);checkOrder(o,q);const v=Number(o.outAmount);
     /* more than 80% gone in one look: a nonsense price while migrating, or a real crash */
     if(v<p.value*0.2&&await migrating(p)){p.quotedAt=now();paused(p);continue}
     if(p.mig)migEnd(p,true);
     p.value=v;p.peak=Math.max(p.peak,p.value);p.quotedAt=now();delete p.noRoute;delete p.retryAt;delete p.told;fresh.add(p.mint);(p.hist=p.hist||[1]).push(+(p.value/p.spent).toFixed(5));if(p.hist.length>240)p.hist.shift()}
    catch(e){const none=/answered 400\b.*failed to get quotes/i.test(e.message);
     if(none&&await migrating(p)){p.retryAt=now()+10000;p.quotedAt=now();paused(p);continue} /* keeps the last real price */
     if(!none)delete p.noRoute;else{p.noRoute=p.noRoute||now();p.retryAt=now()+15000;p.value=0}
     /* practice only: nobody will buy it any more, so count it as lost. Real coins are never given up. */
     if(none&&!c.real&&now()-p.noRoute>=noRouteMs){finish(p,0,'could not be sold');continue}
     if(!(now()-p.told<300000)){p.told=now();log(`no price for ${p.sym}: ${e.message}`+(none?(c.real?' · it may be unsellable, still trying (shown at most every 5 minutes)':` · if this lasts ${Math.round(noRouteMs/60000)} minutes it is counted as a total loss`):''))}}}
   for(const p of[...S.pos]){if(waiting(p))continue;try{
     const quoted=fresh.has(p.mint),why=reason(p);if(why&&(quoted||why==='SELLALL'||why==='liquidity drop'||now()-p.t0>=rules.hold*60000))await sell(p,why);
     if(S.pending)break}catch(e){log(`problem with ${p.sym}: ${e.message}`)}}
   save()}finally{busy=false}}

 const queue=[],BATCH=5;let lastFresh=0,lastPools=0,slowUntil=0;
 /* GeckoTerminal allows only a few calls a minute, DexScreener many more */
 async function refill(){
  const add=j=>((j&&j.pools)||[]).slice().sort((a,b)=>a.created-b.created).forEach(p=>{if(!S.seen.includes(p.addr)&&now()/1000-p.created<1800&&!queue.some(x=>x.addr===p.addr))queue.push(p)});
  const jobs=[];
  if(now()-lastFresh>=3000){lastFresh=now();jobs.push(get('/api/fresh').then(add).catch(()=>{}))}
  if(now()-lastPools>=15000){lastPools=now();jobs.push(get('/api/pools').then(add).catch(()=>{}))}
  await Promise.all(jobs);
  if(queue.length>40)queue.splice(0,queue.length-40)}
 /* the newest few coins, their safety reports fetched side by side */
 async function candidates(){await refill();if(now()<slowUntil)return[];
  const batch=[];while(batch.length<BATCH&&queue.length){const p=queue.pop();if(ADDR.test(p.addr)&&p.addr!==SOL&&!S.seen.includes(p.addr))batch.push(p)}
  return(await Promise.all(batch.map(async p=>{let r;try{r=await feeds('/api/safety?mint='+p.addr)}catch(e){r={status:502,body:{error:e.message}}}
   /* asked too fast: keep the coin and ease off, instead of dropping it */
   if(r.status>=400&&/\b429\b/.test(r.body.error||'')){slowUntil=now()+30000;queue.push(p);return null}
   if(r.status>=400){seen(p.addr);return null}
   const sf=r.body;
   return{pool:p,sym:String(p.sym).replace(/[^A-Za-z0-9_.$-]/g,'').slice(0,11),addr:p.addr,age:Math.round((now()/1000-p.created)/60),liq:p.liq,vol:p.vol,smart:Math.min(4,Math.floor(p.buyers/8)),sent:p.buys+p.sells?p.buys/(p.buys+p.sells):.5,top1:sf.top1||0,holders:sf.holders,warns:sf.warns||0,ins:sf.ins||0,creator:sf.creator,badDev:!!(cfg.learn&&sf.creator&&LN.creators.includes(sf.creator)),devAge:sf.devAge==null?99:sf.devAge,mint:sf.mint,honey:sf.honey,devPct:sf.devPct,top10:sf.top10,dng:sf.dng||[],lp:sf.lp,insPct:sf.insPct||0,risks:sf.risks||[],buys:p.buys,sells:p.sells}}))).filter(Boolean)}
 function seen(a){S.seen.push(a);if(S.seen.length>5000)S.seen.splice(0,1000)}
 /* run the agents in order and remember every verdict for the dashboard; returns the index of the one that said no, or -1 */
 const gate=AGENTS.findIndex(a=>a.k==='K'),skipped=()=>c.real?[]:rules.off; /* with real money every check always runs */
 function verdict(t,i,ok,note){const x=V.st[i];x.n=note;x.s=ok?'pass':'veto';x.h.unshift({ok,n:note,s:t.sym,id:t.addr});if(x.h.length>10)x.h.pop();ok?x.p++:x.f++;t.chk.push([AGENTS[i].name,ok,note])}
 function screen(t){t.chk=[];V.st.forEach(x=>x.s='idle');
  for(let i=0;i<gate;i++){const a=AGENTS[i];if(skipped().includes(a.k)){V.st[i].n='switched off';V.st[i].s='pass';t.chk.push([a.name,true,'switched off, not checked']);continue}
   const o=a.run(t);verdict(t,i,o.ok,o.note);if(!o.ok)return i}
  return-1}
 function decided(t,stop){const ok=stop<0,waiting=S.pending&&S.pending.mint===t.addr,held=S.pos.some(p=>p.mint===t.addr);
  V.chips.unshift({id:t.addr,sym:t.sym,ok:ok&&held,txt:ok?(held?'entered':'confirming'):'stopped · '+AGENTS[stop].name.toLowerCase()});V.chips.length=Math.min(V.chips.length,4);
  if(!ok){V.filt++;V.chip='FILTERED '+t.sym;V.vd=`${t.sym} stopped by ${AGENTS[stop].name}: ${V.st[stop].n}`}
  else if(waiting){V.chip='CONFIRMING '+t.sym;V.vd=`${t.sym} passed every check, waiting for the chain to confirm the buy`}
  /* every coin, numbered, so the dashboard can animate each one */
  V.recent.push({n:V.n,id:t.addr,sym:t.sym,stop,why:ok?'':V.st[stop].n});if(V.recent.length>30)V.recent.shift();
  saveView()}
 let said='',short=false,savedSeen=0;
 async function scan(){if(busy)return;busy=true;try{
   reload();await startDay();const why=blocked();if(why){if(why!==said)log('not buying: '+why);said=why;V.chip='NOT BUYING';V.vd='not buying: '+why;return}said='';
   const list=await candidates();
   if(!list.length){if(!queue.length){V.chip='SCANNING';V.vd='waiting for new coins'}return}
   let dirty=false;
   for(let n=0;n<list.length;n++){const{pool,...t}=list[n];
    const stop_=()=>list.slice(n+1).reverse().forEach(x=>queue.push(x.pool)); /* not looked at yet: back in line */
    if(blocked()){queue.push(pool);stop_();break}
    seen(t.addr);V.n++;V.tok[t.addr]={...t,id:t.addr,price:1};const stop=screen(t);Object.assign(V.tok[t.addr],{score:t.score,chk:t.chk});
    if(stop>=0){decided(t,stop);continue}
    /* one coin that passes ends the round, so open positions get their price check next */
    stop_();
    let no,failed;try{no=await buy(t)}catch(e){failed=e;no=e.message}
    const bought=!no&&(S.pos.some(p=>p.mint===t.addr)||(S.pending&&S.pending.mint===t.addr));
    if(!no&&!bought)no='the buy did not go through';
    verdict(t,gate,!no,no||(S.pending?'sent, waiting for confirmation':`bought, ${S.pos.length}/${rules.maxPos} positions open`));decided(t,no?gate:-1);
    if(failed)throw failed;
    const poor=no.startsWith('not enough');if(no&&!(poor&&short))log(`skipped ${t.sym}: ${no}`);short=poor;dirty=true;break}
   if(dirty||now()-savedSeen>5000){savedSeen=now();save()}}finally{busy=false}}

 /* start the practice account again; real money has nothing to reset and open positions are never thrown away */
 async function reset(start){if(c.real)throw new Error('Real trading cannot be reset.');
  while(busy)await sleep(50);busy=true;try{const seen=S.seen;S=empty(start);S.seen=seen;queue.length=0;lastFresh=lastPools=marked=0;said='';short=false;V=blank();save();saveView(true)}finally{busy=false}}

 /* everything the dashboard draws, amounts in SOL */
 function dashboard(){const L=v=>v/LAM,tok={},add=id=>{if(V.tok[id])tok[id]=V.tok[id]};
  V.chips.forEach(x=>add(x.id));V.st.forEach(x=>x.h.forEach(h=>add(h.id)));S.closed.slice(0,200).forEach(x=>add(x.mint));
  const pos=S.pos.map(p=>{const price=p.value/p.spent;tok[p.mint]={...V.tok[p.mint],id:p.mint,addr:p.mint,sym:p.sym,price,hist:p.hist};
   return{t:{id:p.mint,sym:p.sym,price},t0:p.t0,entry:1,sh:L(p.spent),cost:L(p.cost),mig:p.mig||0}});
  const closed=S.closed.slice(0,200).map(x=>({at:x.at,id:x.mint,sym:x.sym,pnl:L(x.pnl),pct:x.cost?(x.got/x.cost-1)*100:0,why:shownWhy(x.why),dur:x.dur||0}));
  const today=S.day===new Date(now()).toISOString().slice(0,10)?S.dayPnl:0;
  return{tok,s:{start:L(S.start),cash:L(c.real?V.cash:S.start+S.total-invested()),real:L(S.total),today:L(today),pos,closed,hist:V.hist.map(([x,e])=>[x,L(e)]),pk:L(V.pk),dd:V.dd,st:V.st,chips:V.chips,chip:V.chip,vd:V.vd,
   learned:{lessons:LN.lessons.slice(0,15),creators:LN.creators.length,waiting:LN.queue.length,
    active:rules.learn?Object.keys(LN.rules).filter(k=>learn.TUNE[k]&&cfg[k]!==rules[k]).map(k=>({k,name:learn.TUNE[k].label,unit:learn.TUNE[k].unit,yours:rules[k],now:cfg[k]})):[]},
   n:V.n,recent:V.recent,filt:V.filt,ent:S.buys,exits:S.trades,wins:S.wins,px:S.pos.length?Math.min(...S.pos.map(p=>p.quotedAt)):0,queued:queue.length,lastOk:V.lastOk}}}
 return{retire:()=>{retired=true},scan,manage,mark,study,sync,journal:journalView,dayTrades,forget,buy,sell,reset,dashboard,blocked,saveView,state:()=>S,save,rules:()=>rules}}

const shownWhy=w=>w==='SELLALL'?'sold with Stop':w;
/* the two transactions built here (unsigned): close an empty token account, and a plain SOL transfer */
const B58='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function key(s){let n=0n;for(const ch of s){const i=B58.indexOf(ch);if(i<0)throw new Error('bad address');n=n*58n+BigInt(i)}
 const out=[];while(n){out.unshift(Number(n&255n));n>>=8n}for(const ch of s){if(ch!=='1')break;out.unshift(0)}if(out.length!==32)throw new Error('bad address');return Buffer.from(out)}
/* the address of a program's account for some seeds (a Solana PDA): the first hash, from bump 255 down, that is not a point on the ed25519 curve */
const PUMP='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',FP=2n**255n-19n;
const pw=(b,e)=>{let r=1n;b%=FP;while(e>0n){if(e&1n)r=r*b%FP;b=b*b%FP;e>>=1n}return r},ED=(FP-121665n*pw(121666n,FP-2n)%FP)%FP;
function onCurve(k){let y=0n;for(let i=31;i>=0;i--)y=(y<<8n)|BigInt(i===31?k[i]&127:k[i]);y%=FP;
 const y2=y*y%FP,u=(y2-1n+FP)%FP,v=(ED*y2+1n)%FP;if(u===0n)return true;return pw(u*pw(v,FP-2n)%FP,(FP-1n)/2n)===1n}
function b58(buf){let n=0n;for(const b of buf)n=n*256n+BigInt(b);let s='';while(n>0n){s=B58[Number(n%58n)]+s;n/=58n}for(const b of buf){if(b)break;s='1'+s}return s}
function pda(seeds,program){const prog=key(program);for(let b=255;b>=0;b--){const h=crypto.createHash('sha256').update(Buffer.concat([...seeds,Buffer.from([b]),prog,Buffer.from('ProgramDerivedAddress')])).digest();if(!onCurve(h))return b58(h)}throw new Error('no program address')}
const TOKEN_PROGRAMS=['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA','TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
function closeTx(owner,account,program,blockhash){if(!TOKEN_PROGRAMS.includes(program))throw new Error('unknown token program');
 return Buffer.concat([Buffer.from([1]),Buffer.alloc(64),Buffer.from([1,0,1,3]),key(owner),key(account),key(program),key(blockhash),Buffer.from([1,2,3,1,0,0,1,9])]).toString('base64')}
function transferTx(from,to,lamports,blockhash){const data=Buffer.alloc(12);data.writeUInt32LE(2,0);data.writeBigUInt64LE(BigInt(lamports),4);
 return Buffer.concat([Buffer.from([1]),Buffer.alloc(64),Buffer.from([1,0,1,3]),key(from),key(to),Buffer.alloc(32),key(blockhash),Buffer.from([1,2,2,0,1,12]),data]).toString('base64')}

async function main(){
 loadEnv(__dirname);const c=settings(process.env),api=services(c,fetch),[cmd,...args]=process.argv.slice(2);
 if(cmd==='create-wallet'){need(c,['appId','secret']);if(c.walletId)throw new Error('PRIVY_WALLET_ID is already set. Remove it first if you really want another wallet.');
  const w=await api.createWallet();console.log(`New wallet made. Add these two lines to .env:\nPRIVY_WALLET_ID=${w.id}\nWALLET_ADDRESS=${w.address}`);return}
 const checkWallet=()=>checkAccess(c,api);
 if(cmd==='withdraw'){const[to,amount,yes]=args;await checkWallet();
  if(!ADDR.test(to||'')||!amount)throw new Error('Use: node trader.js withdraw <address> <SOL|all> --yes');
  const bal=await api.balance(),l=amount==='all'?bal-5000:Math.round(Number(amount)*LAM);
  if(!(l>0)||l+5000>bal)throw new Error(`Not possible. Balance is ${sol(bal)}.`);
  if(yes!=='--yes'){console.log(`Would send ${sol(l)} to ${to}. Check the address, then add --yes.`);return}
  console.log('Sent. Check it: https://solscan.io/tx/'+await api.signAndSend(transferTx(c.wallet,to,l,await api.blockhash())));return}
 if(cmd==='status'){const f=path.join(__dirname,`trader-state-${c.slot}.json`),s=fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):null;
  console.log('mode:',c.mode);if(!s){console.log('no trades yet');return}
  const w=s.closed.filter(x=>x.pnl>0).length;console.log(`closed: ${s.closed.length} (${w} won, ${s.closed.length-w} lost) · total ${sol(s.total)} · ${s.day}: ${sol(s.dayPnl)}`);
  s.pos.forEach(p=>console.log(`open: ${p.sym} ${((p.value/p.spent-1)*100).toFixed(1)}% ${p.mint}`));if(s.pending)console.log('pending:',s.pending.type,s.pending.sym);return}
 need(c,['jupKey']);
 if(cmd==='check'){await api.order({inputMint:SOL,outputMint:'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',amount:'10000000'});console.log('Jupiter: ok');
  if(c.wallet||c.walletId){await checkWallet();console.log('wallet:',c.wallet,c.signer?'(private key)':'(Privy)','\nwallet balance:',sol(await api.balance()))}else console.log('No wallet set (fine for practice).');
  console.log('mode:',c.mode,'·',describe(readRules(__dirname,strategy().D)));return}
 if(cmd)throw new Error('Unknown command: '+cmd);
 const t=await launch(c,api,{log:m=>console.log(new Date().toISOString().slice(11,19),m)});await t.done}

/* checks, one-copy lock, then the endless loop. Used by this file and by runner.js */
async function launch(c,api,{log,control,onTrade}){
 need(c,['jupKey']);
 if(c.real)await checkAccess(c,api);
 const lock=path.join(__dirname,`trader-${c.slot}.lock`),pid=+(fs.existsSync(lock)&&fs.readFileSync(lock,'utf8'));
 if(pid&&pid!==process.pid){let alive=true;try{process.kill(pid,0)}catch(e){alive=e.code==='EPERM'}if(alive)throw new Error(`Another trader seems to be running (process ${pid}). If not, delete ${path.basename(lock)}.`)}
 fs.writeFileSync(lock,String(process.pid));process.on('exit',()=>{try{fs.unlinkSync(lock)}catch(e){}});if(!control)for(const s of['SIGINT','SIGTERM'])process.on(s,()=>process.exit(0));
 const trader=createTrader({c,api,feeds:require('./feeds.js'),dir:__dirname,store:require('./store.js').fromEnv(process.env),log,control,onTrade});
 log(c.real?'*** REAL TRADING: this spends real money ***':'PRACTICE: real market quotes, no money is spent');
 log(describe(trader.rules())+(c.real?'':` · practice account ${sol(trader.state().start+trader.state().total)}`));
 let quit=false;
 /* finishes the step in hand, then lets go, so the other mode can start */
 trader.close=async()=>{quit=true;trader.retire();await trader.done;try{fs.unlinkSync(lock)}catch(e){}};
 trader.done=(async()=>{while(!quit){trader.study().catch(e=>log('could not study a loss: '+e.message));trader.sync().catch(e=>log('could not save trades: '+e.message));for(const step of[trader.manage,trader.scan,trader.mark])if(!quit)try{await step()}catch(e){log('error: '+e.message)}await sleep(500)}})();
 return trader}

module.exports={checkAccess,need,RANGE,launch,loadEnv,readRules,settings,services,createTrader,transferTx,closeTx,strategy};
if(require.main===module)main().catch(e=>{console.error(e.message);process.exit(1)});
