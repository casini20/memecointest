/* The trading journal: one small total per day, kept in the bot's state file, so the calendar and its stats cover all
   trades even after old trades leave the file. Days follow JOURNAL_TZ (default UTC), for example Europe/Amsterdam.
   Per day: p result, n trades, w wins, gw money won, gl money lost, hi best trade, lo worst trade, t time held (ms).
   Amounts in lamports. Used by trader.js. */
'use strict';
function validTz(tz){try{new Intl.DateTimeFormat('en-CA',{timeZone:tz});return true}catch(e){return false}}
/* time in ms → YYYY-MM-DD in that time zone */
function dayKey(tz){const f=new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'});
 return t=>{const p={};for(const x of f.formatToParts(new Date(t)))p[x.type]=x.value;return`${p.year}-${p.month}-${p.day}`}}
function add(days,key,x){const d=days[key]||(days[key]={p:0,n:0,w:0,gw:0,gl:0,hi:x.pnl,lo:x.pnl,t:0});
 d.p+=x.pnl;d.n++;if(x.pnl>0){d.w++;d.gw+=x.pnl}else d.gl-=x.pnl;
 d.hi=Math.max(d.hi,x.pnl);d.lo=Math.min(d.lo,x.pnl);d.t+=x.dur||0;return d}
function build(closed,key){const days={};for(const x of closed)add(days,key(x.at),x);return days}
module.exports={validTz,dayKey,add,build};
