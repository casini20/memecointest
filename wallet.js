/* Signing with the private key of a wallet used only by the bot (for example a separate Phantom account).
   The key comes from PHANTOM_PRIVATE_KEY in .env. It is never logged, saved elsewhere or sent anywhere. */
'use strict';
const crypto=require('crypto');
const AB='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(buf){let n=BigInt('0x0'+buf.toString('hex')),s='';while(n){s=AB[Number(n%58n)]+s;n/=58n}
 for(const x of buf){if(x)break;s='1'+s}return s}
function unb58(s){let n=0n;for(const ch of s){const i=AB.indexOf(ch);if(i<0)return null;n=n*58n+BigInt(i)}
 let h=n?n.toString(16):'';if(h.length%2)h='0'+h;let zeros=0;while(s[zeros]==='1')zeros++;return Buffer.concat([Buffer.alloc(zeros),Buffer.from(h,'hex')])}
function load(text){
 /* the message must never repeat what was typed */
 const bad=()=>new Error('PHANTOM_PRIVATE_KEY is not a valid Solana private key. Copy the private key (not the address or recovery phrase) of the bot account from Phantom.');
 const raw=unb58(String(text).trim());if(!raw||raw.length!==64)throw bad();
 const key=crypto.createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),raw.subarray(0,32)]),format:'der',type:'pkcs8'});
 const pub=crypto.createPublicKey(key).export({format:'der',type:'spki'}).subarray(-32);
 if(!pub.equals(raw.subarray(32)))throw bad();
 /* fills this wallet's signature slot in a transaction and leaves any other signatures alone */
 function sign(base64){const tx=Buffer.from(base64,'base64');let at=0;
  const count=()=>{let v=0,shift=0,x;do{if(at>=tx.length||shift>14)throw new Error('unreadable transaction');x=tx[at++];v|=(x&127)<<shift;shift+=7}while(x&128);return v};
  const sigs=count(),first=at;at+=sigs*64;const message=tx.subarray(at);
  if(tx[at]&128){if(tx[at]!==128)throw new Error('unknown transaction version');at++}
  const needed=tx[at];at+=3;const keys=count();
  if(needed!==sigs||needed>keys||at+keys*32>tx.length)throw new Error('unreadable transaction');
  for(let i=0;i<needed;i++)if(tx.subarray(at+i*32,at+i*32+32).equals(pub)){
   crypto.sign(null,message,key).copy(tx,first+i*64);return{tx:tx.toString('base64'),signature:b58(tx.subarray(first,first+64))}}
  throw new Error('the transaction does not ask for the bot wallet to sign')}
 return{address:b58(pub),sign}}
module.exports={load,b58,unb58};
