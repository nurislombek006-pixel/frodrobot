import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
const pause=ms=>new Promise(r=>setTimeout(r,ms));

async function start(t,extra={}){
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=probe.address().port;
  await new Promise(r=>probe.close(r));
  const child=spawn(process.execPath,['--import','./test/fixtures/stub-services.js','server.js'],{cwd:root,env:{...process.env,PORT:String(port),BOT_TOKEN:'test',OWNER_ID:'1',SECRET_TOKEN:'hook',VIEWER_KEY:'view',DATABASE_URL:'postgres://stub',AUTO_BACKUP:'0',...extra}});
  let output='';
  child.stdout.on('data',x=>output+=x);child.stderr.on('data',x=>output+=x);
  t.after(async()=>{if(child.exitCode===null){child.kill();await once(child,'exit')}});
  for(let i=0;i<100&&!output.includes('running on port');i++){assert.equal(child.exitCode,null,output);await pause(50)}
  assert.match(output,/running on port/);
  const base=`http://127.0.0.1:${port}`;
  return{base,output:()=>output,
    alive:async()=>{await pause(150);assert.equal(child.exitCode,null,output);assert.equal((await fetch(base+'/')).status,200)},
    hook:body=>fetch(base+'/webhook',{method:'POST',headers:{'content-type':'application/json','x-telegram-bot-api-secret-token':'hook'},body:JSON.stringify(body)})};
}
const getCommand=(from,chat={id:from,type:'private'})=>({message:{message_id:5,from:{id:from},chat,text:'/get 100'}});
const lookups=s=>s.output().split('\n').filter(x=>x.startsWith('GET_MEDIA ')).map(x=>JSON.parse(x.slice(10)));

test('/get is limited to the requester unless the bot owner asks',async t=>{
  const s=await start(t);
  await s.hook(getCommand(1));
  await s.hook(getCommand(777));
  await s.hook(getCommand(1,{id:-50,type:'group'}));
  await pause(100);
  const calls=lookups(s);
  assert.deepEqual(calls.map(x=>x.params),[['100',true,'1'],['100',false,'777']]);
  assert.match(calls[1].sql,/\$2::boolean or c\.user_id=\$3 or \(d\.business_connection_id is null and d\.chat_id=\$3\)/);
});

test('server survives Telegram being unreachable',async t=>{
  const s=await start(t,{STUB_TELEGRAM:'down'});
  assert.equal((await s.hook({message:{message_id:5,from:{id:7},chat:{id:7,type:'private'},text:'hi'}})).status,200);
  await s.alive();
});

test('server survives database and Telegram failing together',async t=>{
  const s=await start(t,{STUB_TELEGRAM:'down',STUB_DB:'down'});
  assert.equal((await s.hook({message:{message_id:5,from:{id:7},chat:{id:7,type:'private'},text:'hi'}})).status,500);
  assert.equal((await fetch(s.base+'/api/chat?key=view')).status,500);
  await s.alive();
});

test('server survives a dropped idle database connection',async t=>{
  const s=await start(t,{STUB_POOL_ERROR:'1'});
  await s.alive();
  assert.match(s.output(),/stub idle disconnect/);
});

const hello={message:{message_id:5,from:{id:7},chat:{id:7,type:'private'},text:'hi'}};

test('a message that failed to save is requested again and then saved',async t=>{
  const s=await start(t,{STUB_DB:'flaky'});
  assert.equal((await s.hook(hello)).status,500);
  assert.equal((await s.hook(hello)).status,200);
  await pause(100);
  assert.equal(s.output().split('SAVE_MESSAGE').length-1,2);
});

test('an update that can never succeed is not redelivered',async t=>{
  const s=await start(t,{STUB_DB:'invalid'});
  assert.equal((await s.hook(hello)).status,200);
});

test('repeated redeliveries do not flood the owner with warnings',async t=>{
  const s=await start(t,{STUB_DB:'down'});
  for(let i=0;i<3;i++)assert.equal((await s.hook(hello)).status,500);
  await pause(100);
  assert.equal(s.output().split('TELEGRAM sendMessage').length-1,1);
});

test('live updates need the key and announce saved messages',async t=>{
  const s=await start(t);
  assert.equal((await fetch(s.base+'/api/events')).status,403);
  const stop=new AbortController(),r=await fetch(s.base+'/api/events?key=view',{signal:stop.signal}),reader=r.body.getReader();
  assert.match(r.headers.get('content-type'),/event-stream/);
  await s.hook(hello);
  let text='';while(!text.includes('data: '))text+=new TextDecoder().decode((await reader.read()).value);
  assert.match(text,/data: normal:7\n/);
  stop.abort();
});

test('page assets are public and cached, files are isolated',async t=>{
  const s=await start(t);
  const js=await fetch(s.base+'/assets/app.js');
  assert.equal(js.status,200);assert.match(js.headers.get('cache-control'),/immutable/);
  assert.equal((await fetch(s.base+'/file?file_id=x')).status,403);
  const f=await fetch(s.base+'/file?file_id=x&type=text/html&key=view');
  assert.equal(f.status,200);assert.match(f.headers.get('content-security-policy'),/sandbox/);
  assert.doesNotMatch(f.headers.get('content-type')||'',/html/);
});

test('the chat list is complete and can be refreshed by id',async t=>{
  const s=await start(t);
  for(const [query,status] of [['',200],['&ids='+encodeURIComponent('["a"]'),200],['&ids=oops',400]])assert.equal((await fetch(s.base+'/api/chat?key=view'+query)).status,status);
  const list=s.output().split('\n').filter(x=>x.startsWith('CHAT_LIST ')).map(x=>JSON.parse(x.slice(10)));
  assert.equal(list.length,2);
  assert.doesNotMatch(list[0].sql,/limit \d+$/);
  assert.deepEqual(list[1].params,[['a']]);
});

const mediaReply=from=>({business_message:{business_connection_id:'A',message_id:9,from:{id:from},chat:{id:500,type:'private'},text:'ok',reply_to_message:{message_id:8,from:{id:10},chat:{id:500,type:'private'},date:1,photo:[{file_id:'P',width:9,height:9}]}}});
const sent=s=>s.output().split('\n').filter(x=>x.startsWith('SENT ')).map(x=>JSON.parse(x.slice(5)));

test('a contact who replies to media is never sent a copy',async t=>{
  const s=await start(t);
  await s.hook(mediaReply(500));await pause(200);
  const photos=sent(s).filter(x=>x.photo);
  assert.deepEqual(photos.map(x=>String(x.chat_id)),['1']);
  assert.ok(!sent(s).some(x=>String(x.chat_id)==='500'));
  assert.ok(!sent(s).some(x=>/Не удалось отправить/.test(x.text||'')));
});

test('the account owner still gets the copy, and a bot that was not started is explained',async t=>{
  const s=await start(t,{STUB_NOT_STARTED:'20'});
  await s.hook(mediaReply(10));await s.hook(mediaReply(20));await pause(300);
  assert.deepEqual([...new Set(sent(s).filter(x=>x.photo).map(x=>String(x.chat_id)))].sort(),['1','10','20']);
  const warning=sent(s).find(x=>/Не удалось отправить восстановленное/.test(x.text||''));
  assert.match(warning.text,/нажмёт «Старт»/);
  assert.doesNotMatch(warning.text,/error_code/);
});

test('a rate-limited notification is sent again, in order, without holding up the webhook',async t=>{
  const s=await start(t,{STUB_LIMIT:'2'});
  const from=Date.now();
  for(let id=1;id<=3;id++)assert.equal((await s.hook({message:{message_id:id,date:1,from:{id:7,first_name:'A'},chat:{id:7,type:'private'},text:'text-'+id}})).status,200);
  assert.ok(Date.now()-from<1000);
  const delivered=()=>s.output().split('\n').filter(x=>x.startsWith('DELIVERED ')).map(x=>JSON.parse(x.slice(10)).text);
  for(let i=0;i<150&&delivered().filter(x=>/text-/.test(x)).length<3;i++)await pause(100);
  assert.equal(s.output().split('LIMITED').length-1,2);
  assert.deepEqual(delivered().filter(x=>/text-/.test(x)).map(x=>x.match(/text-\d/)[0]),['text-1','text-2','text-3']);
  assert.equal(delivered().filter(x=>/НОВЫЙ ЧАТ/.test(x)).length,1);
});

test('the server keeps itself awake through its public address',async t=>{
  const s=await start(t,{RENDER_EXTERNAL_URL:'https://bot.example',KEEP_AWAKE_MS:'50'});
  assert.equal(await(await fetch(s.base+'/health')).text(),'ok');
  await pause(300);
  assert.ok(s.output().split('WAKE https://bot.example/health').length>2);
});

test('a notification is sent once Telegram can be reached again',async t=>{
  const s=await start(t,{STUB_OFFLINE:'3'});
  await s.hook(hello);
  const reports=()=>s.output().split('\n').filter(x=>x.startsWith('DELIVERED ')&&x.includes('НОВОЕ СООБЩЕНИЕ')).length;
  for(let i=0;i<100&&!reports();i++)await pause(100);
  assert.equal(s.output().split('OFFLINE').length-1,3);
  assert.equal(reports(),1);
});
