#!/usr/bin/env node
/* Automatic trader for ONE wallet: yours. runner.js starts it by itself when JUPITER_API_KEY is set, and the
   dashboard controls it through the runner. This file opens no port. Needs Node 18+. Setup: REAL_TRADING.md
     node trader.js                  run on its own, without the dashboard (practice unless TRADER_MODE=real)
   Trading rules come from trader-settings.json (made in the dashboard: Trading rules). Without it: 10% of equity
   per trade, 4 open positions, no daily limits.
     node trader.js check            test keys and wallet, trade nothing
     node trader.js status           show open positions and results
     node trader.js create-wallet    make a new Solana wallet in your Privy app
     node trader.js withdraw <address> <SOL|all> --yes
   While running: a file named STOP blocks new buys (open positions are still sold by the rules).
   A file named SELLALL sells everything and blocks new buys. */
'use strict';
const fs=require('fs'),path=require('path'),vm=require('vm');
const SOL='So11111111111111111111111111111111111111112',LAM=1e9,CAIP='solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const ADDR=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const sol=l=>(l/LAM).toFixed(5)+' SOL',sleep=ms=>new Promise(r=>setTimeout(r,ms));

function loadEnv(dir){try{for(const line of fs.readFileSync(path.join(dir,'.env'),'utf8').split(/\r?\n/)){const m=line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);if(m&&!process.env[m[1]])process.env[m[1]]=m[2].replace(/^(["'])(.*)\1$/,'$2')}}catch(e){}}

function settings(env){
 const num=(k,d,min,max)=>{const raw=env[k];if(raw===undefined||raw==='')return d;const v=Number(raw);if(!isFinite(v)||v<min||v>max)throw new Error(`${k} must be a number from ${min} to ${max}`);return v};
 const mode=env.TRADER_MODE||'practice';
 if(!['practice','real'].includes(mode))throw new Error('TRADER_MODE must be practice or real');
 const c={mode,real:mode==='real',
  practiceStart:Math.round(num('PRACTICE_SOL',1,0.01,1000)*LAM),
  reserve:Math.round(num('RESERVE_SOL',0.02,0.005,10)*LAM),
  slip:num('SLIPPAGE_BPS',500,10,3000),sellSlipMax:num('SELL_MAX_SLIPPAGE_BPS',2500,100,5000),impact:num('MAX_PRICE_IMPACT_PCT',5,0.1,25),
  prio:num('MAX_PRIORITY_FEE_LAMPORTS',1000000,0,10000000),practiceFee:num('PRACTICE_FEE_LAMPORTS',500000,0,10000000),
  jupKey:env.JUPITER_API_KEY||'',jupGap:num('JUPITER_MIN_MS',1100,0,60000),rpc:env.SOLANA_RPC_URL||'https://api.mainnet-beta.solana.com',
  appId:env.PRIVY_APP_ID||'',secret:env.PRIVY_APP_SECRET||'',walletId:env.PRIVY_WALLET_ID||'',wallet:env.WALLET_ADDRESS||'',
  confirmed:env.REAL_TRADING_CONFIRM==='I CAN LOSE THIS MONEY'};
 return c}
function need(c,keys){const names={jupKey:'JUPITER_API_KEY',appId:'PRIVY_APP_ID',secret:'PRIVY_APP_SECRET',walletId:'PRIVY_WALLET_ID',wallet:'WALLET_ADDRESS'};
 const miss=keys.filter(k=>!c[k]).map(k=>names[k]);if(miss.length)throw new Error('Missing in .env: '+miss.join(', '))}

/* the same screening agents as the dashboard, read from runner.js so there is one set of rules */
function strategy(){const src=fs.readFileSync(path.join(__dirname,'runner.js'),'utf8'),a=src.indexOf('const D={'),b=src.indexOf('const N=AGENTS.length+1;');
 if(a<0||b<a)throw new Error('Could not read the screening rules from runner.js');
 const box={};vm.runInNewContext(src.slice(a,b)+';this.D=D;this.AGENTS=AGENTS;this.cfg={...D}',box);return box}

/* trading rules, same names and ranges as the dashboard sliders; 0 switches a daily limit off */
const RANGE={sizePct:[1,50],maxPos:[1,12],maxBuys:[0,200],dayLoss:[0,90],tp:[5,200],sl:[3,50],trail:[3,40],hold:[1,120],minLiq:[5000,100000],maxTop10:[10,80],minVol:[1,10],minScore:[20,95],maxDev:[0,30],minLp:[0,100],maxInsPct:[0,60],minDevAge:[0,30]};
function readRules(dir,D){let given={};const f=path.join(dir,'trader-settings.json');
 if(fs.existsSync(f)){try{given=JSON.parse(fs.readFileSync(f,'utf8'))}catch(e){throw new Error('trader-settings.json is not valid JSON')}if(!given||typeof given!=='object')throw new Error('trader-settings.json is not valid')}
 const out={};for(const[k,[min,max]]of Object.entries(RANGE)){const v=given[k]===undefined?D[k]:given[k];if(typeof v!=='number'||!(v>=min&&v<=max))throw new Error(`trader-settings.json: ${k} must be a number from ${min} to ${max}`);out[k]=v}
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
  execute:b=>jup('/execute',{method:'POST',ms:60000,headers:{'content-type':'application/json'},body:JSON.stringify(b)}),
  sign:async tx=>{const j=await privy(`/wallets/${c.walletId}/rpc`,{method:'signTransaction',params:{transaction:tx,encoding:'base64'}});const s=j.data&&j.data.signed_transaction;if(!s)throw new Error('Privy returned no signed transaction');return s},
  signAndSend:async tx=>(await privy(`/wallets/${c.walletId}/rpc`,{method:'signAndSendTransaction',caip2:CAIP,params:{transaction:tx,encoding:'base64'}})).data.hash,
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
  blockhash:async()=>(await rpc('getLatestBlockhash',[{commitment:'finalized'}])).value.blockhash}}

/* ---------- trader ---------- */
function createTrader({c,api,feeds,dir,now=Date.now,log=console.log,pendingMs=150000,retryMs=1500,control=()=>false}){
 const {D,AGENTS,cfg}=strategy(),FILE=path.join(dir,`trader-state-${c.mode}.json`),flag=n=>fs.existsSync(path.join(dir,n))||control(n);
 let S={wallet:c.wallet,pos:[],pending:null,closed:[],seen:[],day:'',dayEq:0,dayPnl:0,dayBuys:0,total:0};
 let rules=readRules(dir,D),shown=JSON.stringify(rules),bad='';Object.assign(cfg,rules);
 /* re-read while running; a broken file keeps the last good rules */
 function reload(){try{const r=readRules(dir,D),j=JSON.stringify(r);bad='';if(j!==shown){rules=r;shown=j;Object.assign(cfg,r);log('new rules: '+describe(r))}}catch(e){if(e.message!==bad)log(e.message+' · keeping the previous rules');bad=e.message}}
 if(fs.existsSync(FILE)){S={...S,...JSON.parse(fs.readFileSync(FILE,'utf8'))}; /* a damaged file throws: never start over it */
  if(c.real&&S.wallet!==c.wallet&&(S.pos.length||S.pending))throw new Error('The saved positions belong to another wallet. Check WALLET_ADDRESS.');S.wallet=c.wallet}
 const save=()=>{fs.writeFileSync(FILE+'.tmp',JSON.stringify(S,null,1));fs.renameSync(FILE+'.tmp',FILE)};
 const roll=()=>{const d=new Date(now()).toISOString().slice(0,10);if(S.day!==d){S.day=d;S.dayEq=0;S.dayPnl=0;S.dayBuys=0;save()}};
 /* open positions count at what they would sell for now; one that cannot be quoted counts as worth nothing */
 const openPnl=()=>S.pos.reduce((a,p)=>a+((now()-p.quotedAt<120000?p.value:0)-p.cost),0);
 const worth=()=>S.pos.reduce((a,p)=>a+p.value,0);
 const equity=async()=>c.real?(await api.balance())+worth():c.practiceStart+S.total+openPnl();
 async function startDay(){roll();if(!S.dayEq&&!S.pending){S.dayEq=await equity();save()}}
 const lossHit=()=>rules.dayLoss>0&&S.dayEq>0&&-(S.dayPnl+Math.min(0,openPnl()))>=S.dayEq*rules.dayLoss/100;
 function blocked(){roll();
  if(flag('SELLALL'))return'stopped, selling everything';if(flag('STOP'))return'paused';
  if(S.pending)return'waiting for a transaction to settle';if(S.pos.length>=rules.maxPos)return`${S.pos.length}/${rules.maxPos} positions open`;
  if(lossHit())return'daily loss limit reached (resets at 00:00 UTC)';
  if(rules.maxBuys>0&&S.dayBuys>=rules.maxBuys)return'daily buy limit reached';return''}

 function finish(p,got,why){const pnl=got-p.cost;roll();S.dayPnl+=pnl;S.total+=pnl;S.pos=S.pos.filter(x=>x.mint!==p.mint);S.pending=null;
  S.closed.unshift({at:now(),sym:p.sym,mint:p.mint,cost:p.cost,got,pnl,why});S.closed.length=Math.min(S.closed.length,500);save();
  log(`SOLD ${p.sym} (${why}) · result ${sol(pnl)} · today ${sol(S.dayPnl)}`)}
 function open(x,qty,cost){S.pos.push({sym:x.sym,mint:x.mint,qty:String(qty),spent:x.spent,cost,value:x.value,peak:x.value,t0:x.t0,quotedAt:now(),fails:0});S.pending=null;save();
  log(`BOUGHT ${x.sym} for ${sol(cost)} (fees included)`)}

 /* settle the one transaction in flight by looking at the chain, never by assuming */
 async function settle(res){const x=S.pending;if(!x)return;
  if(res&&res.signature)x.sig=res.signature;if(res&&res.status==='Success')x.reported=true;
  const expired=now()-x.t0>=pendingMs,failedSell=x.type==='sell'&&res&&res.status==='Failed'; /* selling again cannot spend twice, buying again can */
  if(!x.reported&&!expired&&!failedSell){save();return}
  const qty=await api.tokens(x.mint),done=x.type==='buy'?qty>0n:qty===0n;
  if(!done){if(!x.reported){S.pending=null;save();log(`${x.type} of ${x.sym} did not happen`)}
   else if(expired&&!x.warned){x.warned=true;save();log(`WARNING: ${x.type} of ${x.sym} reported success but the wallet does not show it. Check solscan.io. No new trades until this clears.`)}return}
  let d=null;if(x.sig)for(let i=0;i<5&&d===null;i++){d=await api.delta(x.sig).catch(()=>null);if(d===null)await sleep(retryMs)}
  if(d===null){d=(await api.balance())-x.before}
  if(x.type==='buy')open(x,qty,d<0?-d:x.spent);else{const p=S.pos.find(q=>q.mint===x.mint);if(!p){S.pending=null;save();return}finish(p,d,x.why);await reclaim(S.closed[0])}}

 /* closing the emptied token account returns its deposit (about 0.002 SOL) to the wallet */
 async function reclaim(rec){try{for(const a of await api.emptyAccounts(rec.mint)){
   const sig=await api.signAndSend(closeTx(c.wallet,a.address,a.program,await api.blockhash()));
   let d=null;for(let i=0;i<5&&d===null;i++){await sleep(retryMs);d=await api.delta(sig).catch(()=>null)}
   if(d!==null){roll();S.dayPnl+=d;S.total+=d;rec.got+=d;rec.pnl+=d;save();log(`deposit returned for ${rec.sym}: ${sol(d)}`)}}}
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
  if(!c.real&&c.practiceStart+S.total-S.pos.reduce((a,p)=>a+p.cost,0)<size+c.practiceFee)return'not enough practice SOL';
  const q=quoteFor(SOL,t.addr,size,c.slip),o=await api.order(q);checkOrder(o,q);
  const impact=o.priceImpact!=null?Math.abs(Number(o.priceImpact)):o.priceImpactPct!=null?Math.abs(Number(o.priceImpactPct))*100:NaN;
  if(!(impact<=c.impact))return`price impact ${isFinite(impact)?impact.toFixed(1)+'%':'unknown'}`;
  /* only buy what can be sold again straight away at a sane price */
  const bq=quoteFor(t.addr,SOL,o.outAmount,c.slip),back=await api.order(bq);checkOrder(back,bq);
  const value=Number(back.outAmount),trip=(1-value/size)*100;
  if(trip>Math.min(rules.sl*.7,c.impact*2))return`buying and selling at once would lose ${trip.toFixed(1)}%`;
  const x={type:'buy',sym:t.sym,mint:t.addr,spent:size,value};
  if(!c.real){S.dayBuys++;open({...x,t0:now()},o.outAmount,size+c.practiceFee);return''}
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
  if(r>=rules.tp)return'take profit';if(r<=-rules.sl)return'stop loss';
  if(p.peak>p.spent*1.1&&p.value<=p.peak*(1-rules.trail/100))return'trailing stop';
  if(now()-p.t0>=rules.hold*60000)return'time limit';return''}
 let busy=false;
 async function manage(){if(busy)return;busy=true;try{reload();roll();
   if(S.pending){await settle(null);return}
   const fresh=new Set();
   for(const p of S.pos){try{const q=quoteFor(p.mint,SOL,p.qty,c.slip),o=await api.order(q);checkOrder(o,q);p.value=Number(o.outAmount);p.peak=Math.max(p.peak,p.value);p.quotedAt=now();fresh.add(p.mint)}catch(e){log(`no price for ${p.sym}: ${e.message}`)}}
   for(const p of[...S.pos]){try{
     const quoted=fresh.has(p.mint),why=reason(p);if(why&&(quoted||why==='SELLALL'||now()-p.t0>=rules.hold*60000))await sell(p,why);
     if(S.pending)break}catch(e){log(`problem with ${p.sym}: ${e.message}`)}}
   save()}finally{busy=false}}

 const queue=[];let lastFresh=0,lastPools=0;
 const get=async p=>{const r=await feeds(p);return r.status<400?r.body:null};
 async function candidate(){
  const add=j=>((j&&j.pools)||[]).slice().sort((a,b)=>a.created-b.created).forEach(p=>{if(!S.seen.includes(p.addr)&&now()/1000-p.created<1800&&!queue.some(x=>x.addr===p.addr))queue.push(p)});
  if(now()-lastFresh>5000){lastFresh=now();add(await get('/api/fresh').catch(()=>null))}
  if(now()-lastPools>60000){lastPools=now();add(await get('/api/pools').catch(()=>null))}
  if(queue.length>40)queue.splice(0,queue.length-40);
  const p=queue.pop();if(!p||!ADDR.test(p.addr)||p.addr===SOL)return null;
  S.seen.push(p.addr);if(S.seen.length>5000)S.seen.splice(0,1000);
  const sf=await get('/api/safety?mint='+p.addr);if(!sf)return null;
  return{sym:String(p.sym).replace(/[^A-Za-z0-9_.$-]/g,'').slice(0,11),addr:p.addr,age:Math.round((now()/1000-p.created)/60),liq:p.liq,vol:p.vol,smart:Math.min(4,Math.floor(p.buyers/8)),sent:p.buys+p.sells?p.buys/(p.buys+p.sells):.5,devAge:sf.devAge==null?99:sf.devAge,mint:sf.mint,honey:sf.honey,devPct:sf.devPct,top10:sf.top10,dng:sf.dng||[],lp:sf.lp,insPct:sf.insPct||0,buys:p.buys,sells:p.sells}}
 const screen=t=>{for(const a of AGENTS){if(a.k==='K')continue;const o=a.run(t);if(!o.ok)return`${a.name}: ${o.note}`}return''};
 let said='';
 async function scan(){if(busy)return;busy=true;try{
   reload();await startDay();const why=blocked();if(why){if(why!==said)log('not buying: '+why);said=why;return}said='';
   const t=await candidate();if(!t||screen(t))return;
   const no=await buy(t);if(no&&!(no.startsWith('not enough')&&said==='short'))log(`skipped ${t.sym}: ${no}`);said=no&&no.startsWith('not enough')?'short':'';save()}finally{busy=false}}
 return{scan,manage,buy,sell,screen,blocked,state:()=>S,save,rules:()=>rules}}

/* the two transactions built here (unsigned): close an empty token account, and a plain SOL transfer */
const B58='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function key(s){let n=0n;for(const ch of s){const i=B58.indexOf(ch);if(i<0)throw new Error('bad address');n=n*58n+BigInt(i)}
 const out=[];while(n){out.unshift(Number(n&255n));n>>=8n}for(const ch of s){if(ch!=='1')break;out.unshift(0)}if(out.length!==32)throw new Error('bad address');return Buffer.from(out)}
const TOKEN_PROGRAMS=['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA','TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
function closeTx(owner,account,program,blockhash){if(!TOKEN_PROGRAMS.includes(program))throw new Error('unknown token program');
 return Buffer.concat([Buffer.from([1]),Buffer.alloc(64),Buffer.from([1,0,1,3]),key(owner),key(account),key(program),key(blockhash),Buffer.from([1,2,3,1,0,0,1,9])]).toString('base64')}
function transferTx(from,to,lamports,blockhash){const data=Buffer.alloc(12);data.writeUInt32LE(2,0);data.writeBigUInt64LE(BigInt(lamports),4);
 return Buffer.concat([Buffer.from([1]),Buffer.alloc(64),Buffer.from([1,0,1,3]),key(from),key(to),Buffer.alloc(32),key(blockhash),Buffer.from([1,2,2,0,1,12]),data]).toString('base64')}

async function main(){
 loadEnv(__dirname);const c=settings(process.env),api=services(c,fetch),[cmd,...args]=process.argv.slice(2);
 if(cmd==='create-wallet'){need(c,['appId','secret']);if(c.walletId)throw new Error('PRIVY_WALLET_ID is already set. Remove it first if you really want another wallet.');
  const w=await api.createWallet();console.log(`New wallet made. Add these two lines to .env:\nPRIVY_WALLET_ID=${w.id}\nWALLET_ADDRESS=${w.address}`);return}
 const checkWallet=async()=>{need(c,['appId','secret','walletId','wallet']);const w=await api.walletInfo();if(w.address!==c.wallet)throw new Error('WALLET_ADDRESS does not match the Privy wallet')};
 if(cmd==='withdraw'){const[to,amount,yes]=args;await checkWallet();
  if(!ADDR.test(to||'')||!amount)throw new Error('Use: node trader.js withdraw <address> <SOL|all> --yes');
  const bal=await api.balance(),l=amount==='all'?bal-5000:Math.round(Number(amount)*LAM);
  if(!(l>0)||l+5000>bal)throw new Error(`Not possible. Balance is ${sol(bal)}.`);
  if(yes!=='--yes'){console.log(`Would send ${sol(l)} to ${to}. Check the address, then add --yes.`);return}
  console.log('Sent. Check it: https://solscan.io/tx/'+await api.signAndSend(transferTx(c.wallet,to,l,await api.blockhash())));return}
 if(cmd==='status'){const f=path.join(__dirname,`trader-state-${c.mode}.json`),s=fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):null;
  console.log('mode:',c.mode);if(!s){console.log('no trades yet');return}
  const w=s.closed.filter(x=>x.pnl>0).length;console.log(`closed: ${s.closed.length} (${w} won, ${s.closed.length-w} lost) · total ${sol(s.total)} · ${s.day}: ${sol(s.dayPnl)}`);
  s.pos.forEach(p=>console.log(`open: ${p.sym} ${((p.value/p.spent-1)*100).toFixed(1)}% ${p.mint}`));if(s.pending)console.log('pending:',s.pending.type,s.pending.sym);return}
 need(c,['jupKey']);
 if(cmd==='check'){await api.order({inputMint:SOL,outputMint:'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',amount:'10000000'});console.log('Jupiter: ok');
  if(c.wallet||c.walletId){await checkWallet();console.log('Privy: ok\nwallet balance:',sol(await api.balance()))}else console.log('No wallet set (fine for practice).');
  console.log('mode:',c.mode,'·',describe(readRules(__dirname,strategy().D)));return}
 if(cmd)throw new Error('Unknown command: '+cmd);
 const t=await launch(c,api,{log:m=>console.log(new Date().toISOString().slice(11,19),m)});await t.done}

/* checks, one-copy lock, then the endless loop. Used by this file and by runner.js */
async function launch(c,api,{log,control}){
 need(c,['jupKey']);
 if(c.real){if(!c.confirmed)throw new Error('Real trading is off. To switch it on, read REAL_TRADING.md and set REAL_TRADING_CONFIRM.');need(c,['appId','secret','walletId','wallet']);
  const w=await api.walletInfo();if(w.address!==c.wallet)throw new Error('WALLET_ADDRESS does not match the Privy wallet')}
 const lock=path.join(__dirname,`trader-${c.mode}.lock`),pid=+(fs.existsSync(lock)&&fs.readFileSync(lock,'utf8'));
 if(pid&&pid!==process.pid){let alive=true;try{process.kill(pid,0)}catch(e){alive=e.code==='EPERM'}if(alive)throw new Error(`Another trader seems to be running (process ${pid}). If not, delete ${path.basename(lock)}.`)}
 fs.writeFileSync(lock,String(process.pid));process.on('exit',()=>{try{fs.unlinkSync(lock)}catch(e){}});if(!control)for(const s of['SIGINT','SIGTERM'])process.on(s,()=>process.exit(0));
 const trader=createTrader({c,api,feeds:require('./feeds.js'),dir:__dirname,log,control});
 log(c.real?'*** REAL TRADING: this spends real money ***':'PRACTICE: real market quotes, no money is spent');
 log(describe(trader.rules())+(c.real?'':` · practice balance ${sol(c.practiceStart)}`));
 trader.done=(async()=>{for(;;){try{await trader.manage();await trader.scan()}catch(e){log('error: '+e.message)}await sleep(2000)}})();
 return trader}

module.exports={RANGE,launch,loadEnv,readRules,settings,services,createTrader,transferTx,closeTx,strategy};
if(require.main===module)main().catch(e=>{console.error(e.message);process.exit(1)});
