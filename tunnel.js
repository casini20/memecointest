/* Optional https address for the dashboard. TUNNEL=ngrok: a fixed address, see startNgrok at the end.
   TUNNEL=cloudflare: a Cloudflare "quick tunnel".
   Downloads Cloudflare's official cloudflared program once, checks it is exactly the expected file, and runs it.
   The address is random and changes at every start. A tunnel problem never stops the bot. */
'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),{spawn}=require('child_process');
const VERSION='2026.11.2';
/* SHA-256 of the files in that release; change together with VERSION */
const FILES={x64:['cloudflared-linux-amd64','56f13335143ec0e22772963290683a84a04114a35ec64cbc794a4d39ff9bb8cf'],
 arm64:['cloudflared-linux-arm64','04a7b7f08bce85d56b26ffe1fdbfbb21a074495a363d16f0783c40e25b5c5281']};
const ADDRESS=/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/;

const hashOf=file=>new Promise((ok,no)=>{const h=crypto.createHash('sha256');fs.createReadStream(file).on('data',d=>h.update(d)).on('error',no).on('end',()=>ok(h.digest('hex')))});
async function program({dir,files,arch,platform,fetchFn,log}){
 const f=platform==='linux'&&files[arch];if(!f)throw Object.assign(new Error(`the tunnel only works on a Linux server (this is ${platform} ${arch})`),{final:true});
 const[name,sha]=f,bin=path.join(dir,'cloudflared');
 if(fs.existsSync(bin)&&await hashOf(bin)===sha){fs.chmodSync(bin,0o755);return bin}
 log(`downloading cloudflared ${VERSION} (about 40 MB)…`);
 const r=await fetchFn(`https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/${name}`,{signal:AbortSignal.timeout(300000)});
 if(!r.ok||!r.body)throw new Error('download answered '+r.status);
 const tmp=bin+'.tmp',h=crypto.createHash('sha256'),fd=fs.openSync(tmp,'w');
 try{for await(const part of r.body){h.update(part);fs.writeFileSync(fd,part)}}catch(e){fs.closeSync(fd);fs.rmSync(tmp,{force:true});throw e}
 fs.closeSync(fd);
 if(h.digest('hex')!==sha){fs.rmSync(tmp,{force:true});throw new Error('the downloaded file is not the expected one, so it was deleted and not run')}
 fs.chmodSync(tmp,0o755);fs.renameSync(tmp,bin);return bin}

function start(port,{dir=__dirname,files=FILES,arch=process.arch,platform=process.platform,fetchFn=fetch,log=m=>console.log('tunnel:',m),retryMs=30000,waitMs=60000}={}){
 let child=null,stopped=false,delay=retryMs,timer=null;
 const again=()=>{if(stopped)return;log(`trying again in ${Math.round(delay/1000)}s (the bot keeps running)`);timer=setTimeout(run,delay);delay=Math.min(delay*2,retryMs*20)};
 async function run(){
  let bin;try{bin=await program({dir,files,arch,platform,fetchFn,log})}catch(e){log('not started: '+e.message);if(!e.final)again();return}
  if(stopped)return;
  /* the program gets none of the settings in .env */
  const p=child=spawn(bin,['tunnel','--no-autoupdate','--url','http://127.0.0.1:'+port],{env:{PATH:process.env.PATH,HOME:path.join(dir,'.tunnel-home')},stdio:['ignore','pipe','pipe']});
  let url='',up=false,done=false;const last=[];
  const slow=setTimeout(()=>{if(!up)log('no connection to Cloudflare yet. This server may be blocking it. Last message: '+(last[last.length-1]||'none'))},waitMs);
  const read=stream=>{let rest='';stream.on('data',d=>{const lines=(rest+d).split('\n');rest=lines.pop();for(const l of lines){if(l.trim()){last.push(l.trim().slice(0,200));if(last.length>5)last.shift()}
    const m=l.match(ADDRESS);if(m)url=m[0];
    if(!up&&l.includes('Registered tunnel connection')&&url){up=true;delay=retryMs;clearTimeout(slow);log('YOUR DASHBOARD:  '+url+'   (changes at every restart)')}}})};
  read(p.stdout);read(p.stderr);
  const ended=why=>{if(done)return;done=true;clearTimeout(slow);child=null;if(stopped)return;log('stopped: '+why);last.forEach(l=>log('  '+l));again()};
  p.on('error',e=>ended(e.message));p.on('close',code=>ended('cloudflared ended with code '+code))}
 const stop=()=>{stopped=true;clearTimeout(timer);if(child)child.kill()};
 process.on('exit',stop);run();return{stop}}

/* A fixed https address through ngrok (TUNNEL=ngrok in .env). A free ngrok account comes with one address of its own
   that never changes (something.ngrok-free.app or .ngrok-free.dev). Needs NGROK_AUTHTOKEN from dashboard.ngrok.com,
   and NGROK_DOMAIN set to that address. Uses ngrok's official package @ngrok/ngrok, which npm install adds. The
   connection comes back by itself after a network problem. A tunnel problem never stops the bot. */
function startNgrok(port,{token=process.env.NGROK_AUTHTOKEN,domain=process.env.NGROK_DOMAIN,load=()=>require('@ngrok/ngrok'),log=m=>console.log('tunnel:',m),retryMs=30000}={}){
 let stopped=false,timer=null,delay=retryMs,listener=null;const off={stop(){}};
 token=(token||'').trim();domain=(domain||'').trim().replace(/^https?:\/\//,'').replace(/\/.*$/,'');
 if(!token){log('not started: put NGROK_AUTHTOKEN=your-token in .env (find it at dashboard.ngrok.com)');return off}
 let ngrok;try{ngrok=load()}catch(e){log('not started: the ngrok package is missing. Run npm install next to runner.js (many hosts do this at every start), then restart.');return off}
 const again=()=>{if(stopped)return;log(`trying again in ${Math.round(delay/1000)}s (the bot keeps running)`);timer=setTimeout(run,delay);delay=Math.min(delay*2,retryMs*20)};
 async function run(){if(stopped)return;
  try{const l=await ngrok.forward({addr:'127.0.0.1:'+port,authtoken:token,...(domain?{domain}:{})});
   if(stopped){l.close().catch(()=>{});return}
   listener=l;delay=retryMs;log('YOUR DASHBOARD:  '+l.url()+'   (stays the same)');
   if(!domain)log('tip: put NGROK_DOMAIN='+l.url().replace(/^https?:\/\//,'')+' in .env so the address is always this one')}
  catch(e){const m=String((e&&e.message)||e).replace(/\s+/g,' ').slice(0,300);log('could not connect to ngrok: '+m);
   if(/ERR_NGROK_(105|107|4018)\b|authtoken|authentication/i.test(m))log('check NGROK_AUTHTOKEN in .env');
   else if(/ERR_NGROK_334\b|already online/i.test(m))log('this address is still in use, often by the previous start. It frees up within a minute.');
   again()}}
 const stop=()=>{stopped=true;clearTimeout(timer);if(listener)listener.close().catch(()=>{})};
 process.on('exit',stop);run();return{stop}}
module.exports={start,startNgrok,VERSION,FILES};
