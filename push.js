/* Push notifications to your phone or computer, like a normal app: a message when a bot buys or sells, even while the
   dashboard is closed. Standard Web Push (RFC 8030, 8291, 8292) with Node's own crypto, no packages.
   On an iPhone or iPad this needs iOS 16.4 or newer and the dashboard added to the home screen, opened over https.
   Files next to runner.js (keep them, like .env):
     push-keys.json  this server's own signing keys, made on the first start. If it is lost, every device must turn notifications on again.
     push-subs.json  the devices that asked for notifications
   Optional setting: PUSH_CONTACT, a mailto: or https: address the push services can reach you on (default: your ngrok address). */
'use strict';
const fs=require('fs'),crypto=require('crypto'),path_=require('path');
const b64u=b=>Buffer.from(b).toString('base64url'),unb64u=s=>Buffer.from(String(s),'base64url');
const MAXSUBS=20;

function keysIn(file){
 try{const k=JSON.parse(fs.readFileSync(file,'utf8'));if(unb64u(k.pub).length===65&&unb64u(k.priv).length===32)return k}catch(e){if(e.code!=='ENOENT')console.error('push: '+path_.basename(file)+' is damaged, making new keys (devices must turn notifications on again)')}
 const e=crypto.createECDH('prime256v1');e.generateKeys();const k={pub:b64u(e.getPublicKey()),priv:b64u(e.getPrivateKey())};
 fs.writeFileSync(file+'.tmp',JSON.stringify(k));fs.renameSync(file+'.tmp',file);return k}
const signer=k=>{const p=unb64u(k.pub);return crypto.createPrivateKey({format:'jwk',key:{kty:'EC',crv:'P-256',d:k.priv,x:b64u(p.subarray(1,33)),y:b64u(p.subarray(33,65))}})};

/* RFC 8291: the message is encrypted for that one device, so the push service cannot read it */
function encrypt(sub,text){
 const ua=unb64u(sub.keys.p256dh),auth=unb64u(sub.keys.auth);
 const me=crypto.createECDH('prime256v1');me.generateKeys();const as=me.getPublicKey(),shared=me.computeSecret(ua),salt=crypto.randomBytes(16);
 const hmac=(k,d)=>crypto.createHmac('sha256',k).update(d).digest();
 const ikm=hmac(hmac(auth,shared),Buffer.concat([Buffer.from('WebPush: info\0'),ua,as,Buffer.from([1])]));
 const prk=hmac(salt,ikm);
 const cek=hmac(prk,Buffer.from('Content-Encoding: aes128gcm\0\x01','binary')).subarray(0,16);
 const nonce=hmac(prk,Buffer.from('Content-Encoding: nonce\0\x01','binary')).subarray(0,12);
 const c=crypto.createCipheriv('aes-128-gcm',cek,nonce),body=Buffer.concat([c.update(Buffer.concat([Buffer.from(text,'utf8'),Buffer.from([2])])),c.final(),c.getAuthTag()]);
 const head=Buffer.alloc(21);salt.copy(head,0);head.writeUInt32BE(4096,16);head[20]=65;
 return Buffer.concat([head,as,body])}

function create(dir,env=process.env){
 const KEYS=path_.join(dir,'push-keys.json'),SUBS=path_.join(dir,'push-subs.json');
 const keys=keysIn(KEYS),key=signer(keys);
 const contact=(()=>{const c=String(env.PUSH_CONTACT||'').trim();if(/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(c))return c;
  const d=String(env.NGROK_DOMAIN||'').trim().replace(/^https?:\/\//,'').replace(/\/.*$/,'');return d?'https://'+d:'mailto:agent-desk@users.noreply.github.com'})();
 let subs=[];try{const s=JSON.parse(fs.readFileSync(SUBS,'utf8'));if(Array.isArray(s))subs=s.filter(ok).slice(-MAXSUBS)}catch(e){}
 const save=()=>{try{fs.writeFileSync(SUBS+'.tmp',JSON.stringify(subs));fs.renameSync(SUBS+'.tmp',SUBS)}catch(e){console.error('push: could not save devices:',e.message)}};
 function ok(s){try{const u=new URL(s.endpoint);return u.protocol==='https:'&&unb64u(s.keys.p256dh).length===65&&unb64u(s.keys.auth).length===16}catch(e){return false}}
 /* RFC 8292: proves to the push service that this server is the one the device subscribed to */
 const jwts=new Map();
 function vapid(endpoint){const aud=new URL(endpoint).origin,j=jwts.get(aud);if(j&&j.exp-Date.now()>3600000)return j.v;
  const exp=Date.now()+12*3600000,data=b64u(JSON.stringify({typ:'JWT',alg:'ES256'}))+'.'+b64u(JSON.stringify({aud,exp:Math.floor(exp/1000),sub:contact}));
  const v=`vapid t=${data}.${b64u(crypto.sign('sha256',Buffer.from(data),{key,dsaEncoding:'ieee-p1363'}))}, k=${keys.pub}`;jwts.set(aud,{v,exp});return v}
 async function sendOne(s,msg){
  const r=await fetch(s.endpoint,{method:'POST',signal:AbortSignal.timeout(15000),headers:{Authorization:vapid(s.endpoint),'Content-Encoding':'aes128gcm','Content-Type':'application/octet-stream',TTL:'86400',Urgency:'high'},body:encrypt(s,JSON.stringify(msg))});
  if(r.status===404||r.status===410)return'gone';
  if(!r.ok)throw new Error(`push service answered ${r.status} ${(await r.text().catch(()=>'')).slice(0,200)}`);return'ok'}
 let warned='';
 /* msg: {title, body, tag, real}. Goes to every device that wants it (or only to `only`); devices that unsubscribed or were removed are forgotten. */
 async function send(msg,only){const list=only?subs.filter(s=>s.endpoint===only):subs.filter(s=>msg.real||!s.realOnly);let sent=0,last='';
  await Promise.all(list.map(async s=>{try{if(await sendOne(s,msg)==='gone'){subs=subs.filter(x=>x.endpoint!==s.endpoint);save()}else sent++}
   catch(e){last=e.message;if(e.message!==warned){warned=e.message;console.error('push:',e.message)}}}));
  return{sent,error:sent?'':last}}
 return{
  publicKey:keys.pub,
  has:endpoint=>subs.some(s=>s.endpoint===endpoint),
  count:()=>subs.length,
  realOnly:endpoint=>{const s=subs.find(x=>x.endpoint===endpoint);return!!(s&&s.realOnly)},
  /* realOnly: this device only hears about trades with real money */
  add(s,realOnly){if(!s||!ok(s))throw{code:400,msg:'This device sent an unusable subscription.'};
   const one={endpoint:String(s.endpoint),keys:{p256dh:String(s.keys.p256dh),auth:String(s.keys.auth)},realOnly:!!realOnly,at:Date.now()};
   subs=subs.filter(x=>x.endpoint!==one.endpoint);subs.push(one);if(subs.length>MAXSUBS)subs=subs.slice(-MAXSUBS);save()},
  remove(endpoint){const n=subs.length;subs=subs.filter(x=>x.endpoint!==endpoint);if(subs.length!==n)save()},
  send,
  notify(msg){if(subs.length)send(msg).catch(e=>console.error('push:',e.message))}}}

module.exports={create,encrypt};
