/* Which coins the bot may buy: the default rules and the screening agents. Used by trader.js.
   Each agent's run(token) returns {ok, note}. The dashboard lists the same names in public/index.html. */
'use strict';
const fm=n=>n>=1000?(n/1000).toFixed(n>=1e4?0:1)+'K':Math.round(n);
module.exports=function strategy(){
const D={minLiq:20000,maxTop10:30,minVol:2,minScore:55,tp:40,sl:15,trail:10,maxPos:4,sizePct:5,hold:30,maxDev:5,minLp:90,maxInsPct:10,minDevAge:3,maxBuys:0,dayLoss:0,
 minAge:0,maxTop1:10,minHolders:100,maxWarns:2,maxInsiders:20,liqDrop:30,learn:1};
const cfg={...D};
const AGENTS=[
 {k:'S',name:'SCOUT',desc:'fresh pairs only',run:t=>({ok:t.age>=cfg.minAge&&t.age<=30,note:`pair age ${t.age} min`+(t.age<cfg.minAge?` (min ${cfg.minAge})`:'')})},
 {k:'R',name:'RUG CHECK',desc:'authorities, LP lock, honeypot',run:t=>{const bad=!t.mint?'mint/freeze authority still active':t.honey?'RugCheck says it already rugged':t.buys>15&&t.sells===0?`${t.buys} buys but no sells (honeypot?)`:t.dng&&t.dng.length?'RugCheck danger: '+t.dng.join(', '):t.lp!=null&&t.lp<cfg.minLp?`only ${t.lp.toFixed(0)}% of LP locked or burned`:t.warns>cfg.maxWarns?`${t.warns} RugCheck warnings (max ${cfg.maxWarns})`:null;return{ok:!bad,note:bad||'authorities renounced'+(t.lp!=null?', LP '+t.lp.toFixed(0)+'% locked':'')}}},
 {k:'D',name:'DEV CHECK',desc:'dev bag, insiders, wallet age',run:t=>{const known=t.devAge!=null&&t.devAge<99,bad=t.badDev?'this creator made a coin that rugged the bot before':t.devPct>cfg.maxDev?`dev holds ${t.devPct.toFixed(1)}% (max ${cfg.maxDev}%)`:t.insPct>cfg.maxInsPct?`insiders hold ${t.insPct.toFixed(0)}% of supply`:t.ins>cfg.maxInsiders?`${t.ins} linked insider wallets (max ${cfg.maxInsiders})`:known&&t.devAge<cfg.minDevAge?`dev wallet only ${t.devAge}d old`:null;return{ok:!bad,note:bad||`dev ${t.devPct.toFixed(1)}%, insiders ${(t.insPct||0).toFixed(0)}%, wallet age ${known?t.devAge+'d':'unknown'}`}}},
 {k:'L',name:'LIQ HUNTER',desc:'enough liquidity to exit',run:t=>{const falling=cfg.liqDrop>0&&t.fell>=cfg.liqDrop;return{ok:t.liq>=cfg.minLiq&&!falling,note:falling?`liquidity already fell ${t.fell.toFixed(0)}% since first seen`:`$${fm(t.liq)} liquidity`}}},
 {k:'H',name:'HOLDERS',desc:'top-10 not too heavy',run:t=>{const bad=t.top10>cfg.maxTop10?`top 10 hold ${t.top10.toFixed(0)}%`:t.top1>cfg.maxTop1?`one wallet holds ${t.top1.toFixed(1)}% (max ${cfg.maxTop1}%)`:t.holders!=null&&t.holders<cfg.minHolders?`only ${t.holders} holders (min ${cfg.minHolders})`:null;return{ok:!bad,note:bad||`top 10 hold ${t.top10.toFixed(0)}%`+(t.holders!=null?`, ${t.holders} holders`:'')}}},
 {k:'V',name:'VOLUME FLOW',desc:'5m vs 1h average',run:t=>({ok:t.vol>=cfg.minVol,note:`5m volume x${t.vol.toFixed(1)}`})},
 {k:'A',name:'ANALYST',desc:'smart money + sentiment',run:t=>{const s=Math.min(100,Math.round(Math.min(t.smart,4)*10+Math.min(t.vol,6)*6+t.sent*20+(t.liq>30000?10:0)));t.score=s;return{ok:s>=cfg.minScore,note:`score ${s}, ${t.smart} smart wallets`}}},
 {k:'K',name:'RISK GATE',desc:'limits, cash and quote check'},
];
return{D,AGENTS,cfg}};
