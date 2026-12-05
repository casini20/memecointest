/* Agent Sandbox service worker: shows the server's buy and sell notifications, also while the dashboard is closed.
   It does not cache anything; the dashboard always loads fresh from your server. */
'use strict';
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('push',e=>{
 let m={};try{m=e.data?e.data.json():{}}catch(x){m={title:'Agent Sandbox',body:e.data?e.data.text():''}}
 e.waitUntil(self.registration.showNotification(String(m.title||'Agent Sandbox'),{body:String(m.body||''),tag:m.tag?String(m.tag):undefined,icon:'/icon-192.png',badge:'/icon-192.png',data:{url:'/'},timestamp:Date.now()}))});
self.addEventListener('notificationclick',e=>{e.notification.close();
 e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(list=>{for(const c of list)if('focus'in c)return c.focus();return self.clients.openWindow('/')}))});
