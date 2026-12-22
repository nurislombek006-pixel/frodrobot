import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';
import { appPage } from '../lib/app-page.js';

const source=await readFile(new URL('../server.js',import.meta.url),'utf8');
const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8'),css=await readFile(new URL('../public/app.css',import.meta.url),'utf8');
const page=appPage({query:{s:'abc',key:'test-key'}});
const scripts=page=>[...page.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(x=>x[1]);

test('chat write routes are registered',()=>{
  for(const route of ['/api/chat/send','/api/chat/edit','/api/chat/delete','/api/chat/media','/api/chat/dialog']){
    assert.match(source,new RegExp(route.replaceAll('/','\\/')));
  }
});

test('stable identity and duplicate merge are present',()=>{
  assert.match(source,/mergeDuplicateDialogs/);
  assert.match(source,/identity_owner/);
  assert.match(source,/ownerId\+'\:'\+chatId/);
});

test('backup and audit features are present',()=>{
  assert.match(source,/runAutoBackup/);
  assert.match(source,/audit_events/);
  assert.match(source,/version:3/);
});

test('account summaries include chat totals and enabled state',()=>{
  assert.match(source,/dialog_count/);
  assert.match(source,/connected\?['"]on['"]:['"]off['"]/);
  assert.match(source,/is_enabled/);
});

test('mobile chat home no longer exposes archive or journal',()=>{
  const page=source.slice(source.indexOf('function homePageV3'),source.indexOf('function auditPage'));
  assert.doesNotMatch(page,/Журнал действий|data-f="archive"|data-action="archive"|\['archived'/);
  assert.match(page,/бот отключён/i);
  assert.match(page,/чатов/);
  assert.match(page,/data-view="chats"/);
  assert.match(page,/data-view="accounts"/);
  assert.match(page,/data-view="settings"/);
  assert.match(page,/Telegram\.WebApp/);
});

test('chat history is paged to keep chat opening and polling lightweight',()=>{
  assert.match(source,/const pageSize=Math\.max\(50,Math\.min\(Number\.parseInt\(req\.query\.limit\|\|'250',10\)\|\|250,500\)\)/);
  assert.match(source,/d\.has_more=mr\.rows\.length>pageSize/);
  assert.match(app,/const PAGE=60/);
  assert.match(app,/async function older\(/);
  assert.match(app,/&since=/);
});

test('transitions respect reduced motion settings',()=>{
  assert.match(source,/@view-transition\{navigation:auto\}/);
  for(const text of [source,css])assert.match(text,/prefers-reduced-motion:reduce/);
});

test('page scripts parse and values from the URL cannot close them',()=>{
  const evil='</script><script>alert(1)</script>',out=appPage({query:{key:evil,s:evil,id:evil}}),found=scripts(out);
  assert.equal(found.length,3);
  assert.doesNotThrow(()=>new Script(found[0]));
  assert.equal(JSON.parse(found[1]).key,evil);
  assert.doesNotThrow(()=>new Script(app));
  assert.match(out,/\/assets\/app\.js\?v=[0-9a-f]{10}/);
});

test('contact names and avatar initials are readable',()=>{
  const pick=name=>app.match(new RegExp('^(?:const '+name+'=|function '+name+'\\().*$','m'))[0];
  const run=new Script(['cleanName','contactName','login','initials'].map(pick).join('\n')+';({contactName,login,initials})').runInThisContext();
  assert.equal(run.contactName({peer:{name:'Алиса (@alisa)',short:'@alisa'}}),'Алиса');
  assert.equal(run.contactName({peer:{name:'Борис',short:'Борис (ID:901)'}}),'Борис');
  assert.equal(run.contactName({shortTitle:'@shop ↔ Вера (ID:5)'}),'Вера');
  assert.equal(run.login({name:'Алиса (@alisa)'}),'@alisa');
  assert.equal(run.initials('Анна Смирнова'),'АС');
});

test('pinch zoom is disabled while text size stays adjustable',()=>{
  assert.match(page,/maximum-scale=1,user-scalable=no/);
  assert.match(css,/touch-action:pan-x pan-y/);
  assert.match(app,/Math\.max\(\.5,Math\.min\(1\.5/);
  assert.match(app,/data-font="-0\.1"/);
});

test('a silent contact is explained instead of a Telegram error code',()=>{
  const part=app.match(/const REPLY_WINDOW[\s\S]*?(?=async function api)/)[0];
  const run=new Script(part+';({readable,canReply})').runInThisContext(),now=Date.now()/1000;
  assert.match(run.readable('Bad Request: BUSINESS_PEER_USAGE_MISSING'),/24 часов/);
  assert.equal(run.readable('Other error'),'Other error');
  assert.equal(run.canReply({lastIncoming:now-3600}),true);
  assert.equal(run.canReply({lastIncoming:now-90000}),false);
  assert.equal(run.canReply({lastIncoming:0}),false);
});
