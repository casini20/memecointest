/* Learning from rug pulls. Used by trader.js.
   After a losing trade the bot looks at the coin again. If it was a rug, it works out what happened, which check
   could have refused the coin, and makes that check stricter. Lessons only ever make rules stricter than yours,
   one rule per rug, within the limits below, and never so far that many earlier winners would have been refused,
   nor when the profit of the earlier winners it would refuse is more than the rug losses it would have stopped.
   This is simple statistics on a few trades, not a prediction: it cannot see a rug that looks like a good coin. */
'use strict';
/* rule → the coin detail it checks · min: coin needs at least this · step: size of one change · jump: most it moves
   for one rug · limit: never stricter than this · causes: the kinds of rug it is most related to */
const TUNE={
 minLp:     {f:'lp',     min:true, step:1,   jump:8,    limit:99,   label:'Min LP locked or burned', unit:'%', causes:['liquidity pulled']},
 minLiq:    {f:'liq',    min:true, step:1000,jump:8000, limit:50000,label:'Min liquidity',           unit:'$', causes:['liquidity pulled','price collapse']},
 minHolders:{f:'holders',min:true, step:25,  jump:100,  limit:500,  label:'Min holders',             unit:'',  causes:['holders dumped','price collapse']},
 minScore:  {f:'score',  min:true, step:1,   jump:8,    limit:75,   label:'Min analyst score',       unit:'',  causes:['price collapse']},
 minDevAge: {f:'devAge', min:true, step:1,   jump:5,    limit:14,   label:'Min dev wallet age',      unit:'d', causes:['dev dumped','liquidity pulled']},
 maxTop10:  {f:'top10',  min:false,step:1,   jump:6,    limit:18,   label:'Max top-10 holders',      unit:'%', causes:['holders dumped']},
 maxTop1:   {f:'top1',   min:false,step:1,   jump:3,    limit:4,    label:'Max single holder',       unit:'%', causes:['holders dumped']},
 maxDev:    {f:'devPct', min:false,step:1,   jump:3,    limit:1,    label:'Max dev holding',         unit:'%', causes:['dev dumped']},
 maxInsPct: {f:'insPct', min:false,step:1,   jump:5,    limit:2,    label:'Max insider supply',      unit:'%', causes:['holders dumped','dev dumped']},
 maxInsiders:{f:'ins',   min:false,step:1,   jump:8,    limit:2,    label:'Max linked insider wallets',unit:'',causes:['holders dumped','dev dumped']},
 maxWarns:  {f:'warns',  min:false,step:1,   jump:1,    limit:1,    label:'Max RugCheck warnings',   unit:'',  causes:['liquidity pulled','price collapse']}};
const has=v=>typeof v==='number'&&isFinite(v);
const fresh=()=>({rules:{},creators:[],lessons:[],queue:[]});

/* the user's rules, made stricter by what was learned */
function effective(rules,L){const out={...rules};if(!rules.learn)return out;
 for(const[k,v]of Object.entries(L.rules))if(TUNE[k]&&has(v))out[k]=TUNE[k].min?Math.max(rules[k],v):Math.min(rules[k],v);
 return out}

/* what happened, from the trade and a second look at the coin. before/after may be missing (service down). */
function diagnose(trade,live,report){
 const was=trade.feat||{},pct=trade.cost?(trade.got/trade.cost-1)*100:0;
 const drop=(a,b)=>has(a)&&has(b)&&a>0?(1-b/a)*100:null;
 const liqFall=live?drop(trade.liq0,live.liq):null,pxFall=live?drop(trade.px0,live.px):null;
 const facts=[`sold at ${pct.toFixed(0)}%`];
 if(liqFall!=null&&liqFall>=20)facts.push(`pool liquidity fell ${liqFall.toFixed(0)}%`);
 if(pxFall!=null&&pxFall>=20)facts.push(`price fell ${pxFall.toFixed(0)}% from the buy`);
 const flagged=!!(report&&report.honey);if(flagged)facts.push('RugCheck now marks it as rugged');
 const devSold=report&&has(report.devPct)&&has(was.devPct)&&was.devPct>=.5&&report.devPct<=was.devPct*.5;
 if(devSold)facts.push(`dev holding went from ${was.devPct}% to ${report.devPct}%`);
 const holdersSold=report&&has(report.top10)&&has(was.top10)&&was.top10-report.top10>=8;
 if(holdersSold)facts.push(`top-10 holding went from ${was.top10}% to ${report.top10}%`);
 /* a fall in price alone also lowers liquidity (about half as much), so only a deeper fall counts as pulled */
 const pulled=liqFall!=null&&liqFall>=60&&(liqFall>=85||pxFall==null||liqFall>=(1-Math.sqrt(Math.max(0,1-pxFall/100)))*100+15);
 return{pct,facts,devSold,holdersSold,pulled,flagged,liqFall,pxFall}}
function isRug(d,rules){return d.flagged||(d.liqFall!=null&&d.liqFall>=60)||(d.pxFall!=null&&d.pxFall>=70)||d.pct<=-Math.max(30,rules.sl*2)}
const causeOf=d=>d.devSold?'dev dumped':d.pulled?'liquidity pulled':d.holdersSold?'holders dumped':'price collapse';

const blocks=(k,limit,v)=>has(v)&&(TUNE[k].min?v<limit:v>limit);
/* what tightening rule k from cur to want would have done to the earlier trades: the winners it newly refuses and the
   profit they made, and the earlier rugs it refuses and what they lost (all in lamports) */
function effect(k,cur,want,winners,rugs){const f=TUNE[k].f;
 const won=winners.filter(w=>!blocks(k,cur,w.feat[f])&&blocks(k,want,w.feat[f]));
 const caught=rugs.filter(r=>blocks(k,want,r.feat[f]));
 return{lost:won.length,given:won.reduce((s,w)=>s+w.pnl,0),hits:caught.length,saved:caught.reduce((s,r)=>s+r.loss,0)}}
/* the rule change that would have refused this coin for the best result on the earlier trades. A change is never made
   when the profit of the winners it would refuse is more than the losses of the rugs it would stop, this one included:
   on these trades it would have ended with less money. Returns null if no change is sensible, or {money:true} when the
   only changes that reach this coin fail on that money test. rugs: earlier rugs, not this one. loss: this rug's loss. */
function pick(feat,cause,now,rugs,winners,loss=0){
 const found=[];let money=false;
 for(const[k,t]of Object.entries(TUNE)){const v=feat[t.f],cur=now[k];if(!has(v)||!has(cur))continue;
  /* the first step past the coin's own value */
  const want=t.min?(Math.floor(v/t.step)+1)*t.step:(Math.ceil(v/t.step)-1)*t.step;
  const move=t.min?want-cur:cur-want;
  if(move<=0||move>t.jump||(t.min?want>t.limit:want<t.limit))continue;
  const e=effect(k,cur,want,winners,rugs);e.saved+=loss;e.hits++;
  if(winners.length>=4&&e.lost/winners.length>.25)continue;
  if(e.given>e.saved){money=true;continue}
  found.push({k,from:cur,to:want,...e,related:t.causes.includes(cause),size:move/t.jump,exact:true})}
 found.sort((a,b)=>(b.saved-b.given)-(a.saved-a.given)||b.related-a.related||a.size-b.size);
 if(found.length)return found[0];
 /* no single change reaches this coin: move one step where it looked clearly worse than the usual winner.
    Such a step does not refuse this coin, so only the earlier rugs it refuses count against the winners it costs. */
 if(winners.length<3)return money?{money}:null;
 const near=[];
 for(const[k,t]of Object.entries(TUNE)){const v=feat[t.f],cur=now[k];if(!has(v)||!has(cur))continue;
  const list=winners.map(w=>w.feat[t.f]).filter(has).sort((a,b)=>a-b);if(list.length<3)continue;
  const mid=list[Math.floor(list.length/2)],worse=t.min?mid-v:v-mid;if(worse<t.step)continue;
  const want=t.min?Math.min(t.limit,cur+t.step):Math.max(t.limit,cur-t.step);if(t.min?want<=cur:want>=cur)continue;
  const e=effect(k,cur,want,winners,rugs);
  if(e.lost/winners.length>.25)continue;
  if(e.given>e.saved){money=true;continue}
  near.push({k,from:cur,to:want,...e,related:t.causes.includes(cause),gap:worse/(Math.abs(mid)||1),exact:false})}
 near.sort((a,b)=>b.related-a.related||(b.saved-b.given)-(a.saved-a.given)||b.gap-a.gap);
 return near[0]||(money?{money}:null)}

const money=(k,v)=>TUNE[k].unit==='$'?'$'+Math.round(v).toLocaleString('en-US'):v+TUNE[k].unit;
const sol=l=>(l/1e9).toFixed(4)+' SOL';
/* study one losing trade and update L. Returns the lesson, or null when it was an ordinary loss. */
function study({L,rules,trade,live,report,closed,now}){
 const d=diagnose(trade,live,report);if(!isRug(d,rules))return null;
 const feat=trade.feat||{},cause=causeOf(d),lesson={at:now,sym:trade.sym,mint:trade.mint,cause,facts:d.facts,changes:[]};
 if(!live&&!report)lesson.facts.push('could not look at the coin again, judged on the trade result alone');
 if(!rules.learn)lesson.changes.push('learning is off, nothing changed');
 else{
  if(feat.creator&&!L.creators.includes(feat.creator)){L.creators.push(feat.creator);if(L.creators.length>2000)L.creators.shift();
   lesson.changes.push('this creator wallet is now blocked')}
  const rugged=new Set([...L.lessons.map(x=>x.mint),trade.mint]);
  const winners=closed.filter(x=>x.feat&&x.pnl>0&&!rugged.has(x.mint)).map(x=>({feat:x.feat,pnl:x.pnl}));
  /* earlier rugs; this trade is counted on its own below */
  const rugs=closed.filter(x=>x.feat&&rugged.has(x.mint)&&x.mint!==trade.mint).map(x=>({feat:x.feat,loss:Math.max(0,-(x.pnl||0))}));
  const loss=Math.max(0,(trade.cost||0)-(trade.got||0));
  const current=effective(rules,L);
  /* an earlier lesson may already refuse this coin */
  const covered=Object.keys(TUNE).find(k=>blocks(k,current[k],feat[TUNE[k].f]));
  if(covered)lesson.changes.push(`${TUNE[covered].label} (now ${money(covered,current[covered])}) would already refuse this coin`);
  else{const c=trade.feat&&pick(feat,cause,current,rugs,winners,loss);
   if(c&&c.k){L.rules[c.k]=c.to;lesson.rule=c.k;
    lesson.changes.push(`${TUNE[c.k].label}: ${money(c.k,c.from)} → ${money(c.k,c.to)} (${c.exact?'would have refused this coin':'a step toward refusing coins like this'}${winners.length?`; ${c.lost} of ${winners.length} earlier winners would be refused by it`:''}; on earlier trades: ${sol(c.saved)} of rug losses stopped vs ${sol(c.given)} of winner profit given up)`)}
   else if(c&&c.money)lesson.changes.push('no rule change: every change that would refuse coins like this would have given up more profit from earlier winners than it saved on rugs');
   else lesson.changes.push(trade.feat?'no rule change: the checked details looked too much like a normal coin':'no rule change: no details were saved for this trade')}}
 L.lessons.unshift(lesson);if(L.lessons.length>50)L.lessons.length=50;
 return lesson}

module.exports={TUNE,fresh,effective,diagnose,isRug,pick,study};
