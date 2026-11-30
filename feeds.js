/* Market data for the runner: the same logic as the Python files in api/, so Wispbyte
   and Vercel pick coins the same way. If you change one, change the other. */
'use strict';
const GT=process.env.GECKO_URL||'https://api.geckoterminal.com/api/v2',DS=process.env.DEX_URL||'https://api.dexscreener.com',RC=process.env.RUGCHECK_URL||'https://api.rugcheck.xyz';
const MINT=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/,cache=new Map();
/* one shared request per address, reused for ttl ms; failures are held briefly to respect rate limits */
function get(url,ttl){const hit=cache.get(url);if(hit&&Date.now()<hit.until)return hit.p;
 const e={until:Date.now()+ttl};e.p=(async()=>{const r=await fetch(url,{signal:AbortSignal.timeout(7000),headers:{accept:'application/json','user-agent':'agent-desk'}});
  if(!r.ok){if(r.status===429)e.until=Date.now()+30000;throw new Error(new URL(url).host+' answered '+r.status)}return r.json()})();
 e.p.catch(()=>{e.until=Math.max(e.until,Date.now()+3000)});cache.set(url,e);
 if(cache.size>500)for(const[k,v]of cache)if(Date.now()>v.until)cache.delete(k);return e.p}
const f=(x,d=0)=>{const v=Number(x);return x===null||x===undefined||x===''||!isFinite(v)?d:v};
const round=(x,d)=>Math.round(x*10**d)/10**d;
const symbol=s=>'$'+(String(s||'').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,10).toUpperCase()||'COIN');
const spike=v=>{const h1=f((v||{}).h1);return h1>0?round(f(v.m5)/(h1/12),2):0};
const liqOf=p=>f((p.liquidity||{}).usd);
const dexPairs=async(list,ttl)=>(await get(`${DS}/latest/dex/tokens/${list.join(',')}`,ttl)).pairs||[];

/* api/pools.py */
/* each call reads the next page in turn, the first one most often; GeckoTerminal's free limit is about 5 a minute */
const PAGES=[1,2,1,3];let turn=0;
async function pools(){const j=await get(`${GT}/networks/solana/new_pools?page=${PAGES[turn++%PAGES.length]}`,14000);
 return(j.data||[]).map(p=>{const a=p.attributes,v=a.volume_usd||{},tx=(a.transactions||{}).m5||{},id=p.relationships.base_token.data.id;
  return{id:p.id,sym:symbol(a.name.split(' / ')[0]),addr:id.slice(id.indexOf('_')+1),created:Date.parse(a.pool_created_at)/1000,
   liq:f(a.reserve_in_usd),vol:spike(v),buys:f(tx.buys),sells:f(tx.sells),buyers:f(tx.buyers)}})}

/* like api/fresh.py, with more DexScreener lists */
/* DexScreener lists of coins, with how long each answer is reused */
const LISTS=[['/token-profiles/latest/v1',3000],['/token-boosts/latest/v1',3000],['/token-profiles/recent-updates/v1',6000],
 ['/community-takeovers/latest/v1',10000],['/ads/latest/v1',10000],['/token-boosts/top/v1',15000]];
async function fresh(){const got=await Promise.allSettled(LISTS.map(([path,ttl])=>get(DS+path,ttl)));
 if(got.every(x=>x.status==='rejected'))throw got[0].reason;
 const found=new Set();for(const x of got)if(x.status==='fulfilled'&&Array.isArray(x.value))for(const t of x.value){const a=t.tokenAddress||'';if(t.chainId==='solana'&&MINT.test(a))found.add(a)}
 /* asked in small groups, because one answer holds a limited number of pairs */
 const addrs=[...found].slice(0,90),groups=[];for(let i=0;i<addrs.length;i+=15)groups.push(addrs.slice(i,i+15));
 const pairs=await Promise.allSettled(groups.map(g=>dexPairs(g,6000)));
 if(pairs.length&&pairs.every(x=>x.status==='rejected'))throw pairs[0].reason;
 const best=new Map();
 for(const x of pairs)if(x.status==='fulfilled')for(const p of x.value){const a=(p.baseToken||{}).address;
  if(p.chainId==='solana'&&found.has(a)&&(!best.has(a)||liqOf(p)>liqOf(best.get(a))))best.set(a,p)}
 const out=[],now=Date.now()/1000;
 for(const[a,p]of best){const created=f(p.pairCreatedAt)/1000;if(!created||now-created>7200)continue;
  const tx=(p.txns||{}).m5||{};
  out.push({id:'ds_'+a,sym:symbol((p.baseToken||{}).symbol),addr:a,created,liq:liqOf(p),vol:spike(p.volume),buys:f(tx.buys),sells:f(tx.sells),
   buyers:f(tx.buys)})} /* DexScreener has no unique-buyer count, so buy count stands in */
 return out}

/* api/prices.py */
async function prices(list){const best={};if(list.length)for(const p of await dexPairs(list,900)){if(p.chainId!=='solana')continue;
  const a=p.baseToken.address,liq=liqOf(p),px=f(p.priceUsd);if(px>0&&(!best[a]||liq>best[a][1]))best[a]=[px,liq]}
 return Object.fromEntries(Object.entries(best).map(([a,v])=>[a,v[0]]))}

/* for the bot only: what the pools of held and studied coins look like right now. liq is null when DexScreener does not report it. */
async function live(list){const best={};if(list.length)for(const p of await dexPairs(list,2000)){if(p.chainId!=='solana')continue;
  const a=(p.baseToken||{}).address;if(!list.includes(a))continue;if(!best[a]||liqOf(p)>liqOf(best[a]))best[a]=p}
 return Object.fromEntries(Object.entries(best).map(([a,p])=>{const tx=(p.txns||{}).m5||{},l=(p.liquidity||{}).usd;
  return[a,{px:f(p.priceUsd),liq:l===undefined||l===null?null:f(l),vol:spike(p.volume),buys:f(tx.buys),sells:f(tx.sells)}]}))}

/* api/coin.py */
async function coin(mint){const list=(await dexPairs([mint],2000)).filter(p=>p.chainId==='solana');if(!list.length)return{};
 const p=list.reduce((m,x)=>liqOf(x)>liqOf(m)?x:m);
 return{px:f(p.priceUsd),mc:p.marketCap,fdv:p.fdv,liq:(p.liquidity||{}).usd,vol:p.volume,chg:p.priceChange,tx:p.txns,created:p.pairCreatedAt,dex:p.dexId,
  url:String(p.url||'').startsWith('https://dexscreener.com/')?p.url:null}}

/* api/safety.py */
async function devAge(creator){const url=process.env.SOLANA_RPC_URL;if(!url||!creator)return null;
 try{const r=await(await fetch(url,{method:'POST',signal:AbortSignal.timeout(5000),headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getSignaturesForAddress',params:[creator,{limit:1000}]})})).json();
  const t=(r.result||[]).map(s=>s.blockTime).filter(Boolean);return t.length?round((Date.now()/1000-Math.min(...t))/86400,1):null}catch(e){return null}}
const isNum=x=>x!==null&&x!==''&&typeof x!=='boolean'&&x!==undefined&&isFinite(Number(x));
/* what is missing from a RugCheck report; a coin with gaps is refused, never assumed safe */
function missing(r){const t=r.token||{},m=[];
 if(!(f(t.supply)>0))m.push('token supply');
 if(!('mintAuthority'in r)||!('freezeAuthority'in r))m.push('authorities');
 if(typeof r.rugged!=='boolean')m.push('rug flag');
 if(!('risks'in r))m.push('risk list');
 if(!Array.isArray(r.topHolders)||!r.topHolders.length||!r.topHolders.every(h=>isNum(h.pct)))m.push('holders');
 if(!isNum(r.creatorBalance))m.push('creator balance');
 if(!(r.markets||[]).some(x=>isNum((x.lp||{}).lpLockedPct)))m.push('liquidity lock');
 return m}
/* the lock of the biggest pool counts: a locked side pool does not protect the main one */
function mainLock(markets){const m=markets.filter(x=>isNum((x.lp||{}).lpLockedPct)).map(x=>[f(x.lp.baseUSD)+f(x.lp.quoteUSD),f(x.lp.lpLockedPct)]);
 const top=Math.max(...m.map(x=>x[0]));return top>0?Math.min(...m.filter(x=>x[0]===top).map(x=>x[1])):Math.max(...m.map(x=>x[1]))}
async function safety(mint,again){const url=`${RC}/v1/tokens/${mint}/report`;if(again)cache.delete(url);
 const r=await get(url,300000),gaps=missing(r);
 if(gaps.length)throw new Error('RugCheck data incomplete: '+gaps.join(', '));
 const vaults=new Set();
 for(const m of r.markets||[])[m.pubkey,m.liquidityA,m.liquidityB].forEach(v=>v&&vaults.add(v));
 for(const[a,k]of Object.entries(r.knownAccounts||{}))if(String((k||{}).type).toUpperCase()==='AMM')vaults.add(a);
 const hold=r.topHolders.filter(h=>!vaults.has(h.address)&&!vaults.has(h.owner)),sup=f(r.token.supply),risks=r.risks||[];
 return{mint:r.mintAuthority===null&&r.freezeAuthority===null,honey:r.rugged,devPct:round(f(r.creatorBalance)/sup*100,2),
  top10:round(hold.slice(0,10).reduce((s,h)=>s+f(h.pct),0),1),insPct:round(hold.filter(h=>h.insider).reduce((s,h)=>s+f(h.pct),0),1),
  ins:Math.trunc(f(r.graphInsidersDetected)),lp:mainLock(r.markets),
  top1:round(Math.max(0,...hold.map(h=>f(h.pct))),1),holders:f(r.totalHolders)>0?Math.trunc(f(r.totalHolders)):null,
  warns:risks.filter(x=>String(x.level).toLowerCase()==='warn').length,creator:typeof r.creator==='string'&&MINT.test(r.creator)?r.creator:null,
  dng:risks.filter(x=>String(x.level).toLowerCase()==='danger').map(x=>String(x.name).slice(0,50)).slice(0,3),
  devAge:await devAge(r.creator),risks:risks.slice(0,6).map(x=>({n:String(x.name).slice(0,60),l:String(x.level).slice(0,12)}))}}

/* api/balance.py */
async function balance(a){const url=process.env.SOLANA_RPC_URL||'https://api.mainnet-beta.solana.com';
 const r=await fetch(url,{method:'POST',signal:AbortSignal.timeout(7000),headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getBalance',params:[a]})});
 const v=((await r.json()).result||{}).value;if(typeof v!=='number')throw new Error('balance unavailable');return{sol:v/1e9}}

/* api/rate.py: what one SOL is worth, for the dashboard's calculator */
async function rate(){const r=((await get('https://api.coinbase.com/v2/exchange-rates?currency=SOL',60000)).data||{}).rates||{},eur=f(r.EUR),usd=f(r.USD);
 if(!(eur>0&&usd>0))throw new Error('rate unavailable');return{eur,usd}}

/* answers the same /api routes as the Python files */
module.exports=async function feeds(url){const u=new URL(url,'http://x'),q=u.searchParams,mint=q.get('mint')||'',list=String(q.get('a')||'').split(',').filter(a=>MINT.test(a)).slice(0,30);
 const ok=body=>({status:200,body}),bad=(status,error)=>({status,body:{error}});
 try{
  if(u.pathname==='/api/fresh'||u.pathname==='/api/pools'){try{return ok({pools:await(u.pathname==='/api/pools'?pools():fresh())})}catch(e){return ok({pools:[],error:e.message})}}
  if(u.pathname==='/api/rate')return ok(await rate());
  if(u.pathname==='/api/prices')return ok(await prices(list));
  if(u.pathname==='/api/live')return ok(await live(list));
  if(u.pathname==='/api/balance'){const a=q.get('a')||'';if(!MINT.test(a))return bad(400,'bad address');try{return ok(await balance(a))}catch(e){return bad(502,'balance unavailable')}}
  if(u.pathname==='/api/safety'||u.pathname==='/api/coin'){if(!MINT.test(mint))return bad(400,'bad mint');return ok(await(u.pathname==='/api/coin'?coin(mint):safety(mint,q.get('again')==='1')))}
  return bad(404,'Not found')}
 catch(e){return bad(502,e.message)}};
