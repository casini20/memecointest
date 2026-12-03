/* Optional: every closed trade is also saved in your Supabase database, so the files on the server stay small and the
   journal can show the trades of any day. Set SUPABASE_URL and SUPABASE_KEY (the secret or service_role key, never
   put it in the web page) in .env, and make the table once with the SQL in README.md. Uses Supabase's REST API,
   no package. Without these settings nothing changes. Used by trader.js. */
'use strict';
function fromEnv(env,fetchFn=fetch){
 const url=(env.SUPABASE_URL||'').trim().replace(/\/+$/,''),key=(env.SUPABASE_KEY||'').trim(),table=(env.SUPABASE_TABLE||'trades').trim();
 if(!url&&!key)return null;
 if(!url||!key)throw new Error('Set both SUPABASE_URL and SUPABASE_KEY in .env, or neither');
 if(!/^(https:\/\/[a-z0-9.-]+|http:\/\/(localhost|127\.0\.0\.1))(:\d+)?$/i.test(url))throw new Error('SUPABASE_URL must look like https://abcdefgh.supabase.co');
 if(!/^[a-z_][a-z0-9_]{0,62}$/i.test(table))throw new Error('SUPABASE_TABLE is not a valid table name');
 const base=`${url}/rest/v1/${table}`;
 /* new secret keys (sb_secret_...) go in apikey only; the older service_role key (a JWT) also as Authorization */
 const head={apikey:key,...(key.startsWith('eyJ')?{Authorization:'Bearer '+key}:{})};
 async function call(u,opt){const r=await fetchFn(u,{...opt,headers:{...head,...opt.headers},signal:AbortSignal.timeout(15000)});
  if(!r.ok){let m='';try{const j=await r.json();m=j.message||j.hint||j.error||''}catch(e){}
   if(r.status===401||r.status===403)m='the key was refused, check SUPABASE_KEY'+(m?' ('+m+')':'');
   else if(r.status===404||/does not exist|schema cache/i.test(m))m=`table "${table}" not found, run the SQL from README.md once`+(m?' ('+m+')':'');
   throw new Error('Supabase: '+(m||'answered '+r.status))}
  return r}
 return{
  /* save trades; one that is already there is left as it is */
  async put(rows){if(!rows.length)return;await call(base+'?on_conflict=id',{method:'POST',headers:{'Content-Type':'application/json',Prefer:'resolution=ignore-duplicates,return=minimal'},body:JSON.stringify(rows)})},
  /* the trades of one day of one sandbox run, newest first */
  async day({sandbox,run,day}){const q=new URLSearchParams({select:'at,sym,mint,cost,got,pnl,why,dur_ms',sandbox:'eq.'+sandbox,run:'eq.'+run,day:'eq.'+day,order:'at.desc',limit:'1000'});
   return(await call(base+'?'+q,{method:'GET',headers:{}})).json()}}}
module.exports={fromEnv};
