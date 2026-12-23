import express from 'express';
import { Pool } from 'pg';
import multer from 'multer';
import { gzipSync } from 'node:zlib';
import { telegramJson,telegramFile,networkError } from './lib/telegram.js';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { appPage } from './lib/app-page.js';
import { enqueue,withRetry,drain } from './lib/outbox.js';
import { keepAwake } from './lib/keep-awake.js';

const app = express();
app.use(express.json({ limit: '25mb' }));
const PORT = process.env.PORT || 10000;
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const OWNER_ID = String(process.env.OWNER_ID || '');
const SECRET_TOKEN = process.env.SECRET_TOKEN || 'my_secret_123';
const VIEWER_KEY = process.env.VIEWER_KEY || SECRET_TOKEN;
const DATABASE_URL = process.env.DATABASE_URL || '';
const MAX = Number(process.env.MAX_MESSAGES_PER_DIALOG || 3000);
const REPORT_MESSAGES = String(process.env.REPORT_MESSAGES || '1') !== '0';
const AUTO_BACKUP = String(process.env.AUTO_BACKUP || '1') !== '0';
const upload = multer({storage:multer.memoryStorage(),limits:{fileSize:20*1024*1024,files:1}});

const pool = new Pool({ connectionString: DATABASE_URL, ssl: DATABASE_URL ? { rejectUnauthorized:false } : false, max: 6 });
// Without a listener, a dropped idle database connection terminates the process.
pool.on('error',e=>console.error('Database connection error:',e?.message||e));
let ready = initDb();
async function initDb(){
  if(!DATABASE_URL) { console.log('DATABASE_URL missing'); return; }
  await pool.query(`CREATE TABLE IF NOT EXISTS business_connections(id text primary key,is_enabled boolean,user_id text,user_name text,user_short text,user_chat_id text,date_ts bigint,rights jsonb,saved_at bigint);`);
  await pool.query(`CREATE TABLE IF NOT EXISTS dialogs(id text primary key,short_id text unique,business_connection_id text,chat_id text,title text,short_title text,owner jsonb,peer jsonb,notified boolean default false,created_at bigint,updated_at bigint);`);
  await pool.query(`CREATE TABLE IF NOT EXISTS messages(dialog_id text not null,message_id text not null,side text,from_id text,author text,author_full text,to_id text,to_name text,text text,plain text,date_ts bigint,time_text text,edited boolean default false,edit_date bigint,old_text text,deleted boolean default false,media jsonb,reply jsonb,raw_type text,saved_at bigint,primary key(dialog_id,message_id));`);
  await pool.query(`CREATE TABLE IF NOT EXISTS restored_media_events(event_key text primary key, created_at bigint);`);
  await pool.query(`ALTER TABLE dialogs ADD COLUMN IF NOT EXISTS pinned boolean default false;`);
  await pool.query(`ALTER TABLE dialogs ADD COLUMN IF NOT EXISTS archived boolean default false;`);
  // The default is the time of this migration, so existing chats start as read.
  await pool.query(`ALTER TABLE dialogs ADD COLUMN IF NOT EXISTS read_date bigint default ${unix()};`);
  await pool.query(`CREATE TABLE IF NOT EXISTS audit_events(id bigserial primary key,action text not null,dialog_id text,message_id text,details jsonb,created_at bigint not null);`);
  await pool.query(`CREATE TABLE IF NOT EXISTS app_state(key text primary key,value text,updated_at bigint);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_dialogs_updated ON dialogs(updated_at DESC);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_messages_message ON messages(message_id);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_messages_dialog ON messages(dialog_id,date_ts,message_id);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_messages_latest ON messages(dialog_id,(coalesce(date_ts,0)) DESC,message_id DESC);`);
  // Keep existing dialog rows untouched during startup; identity matching
  // handles future updates without deleting historical chat records.
  console.log('✅ Database ready');
}
async function q(sql,p=[]){ await ready; return pool.query(sql,p); }
async function audit(action,dialogId='',messageId='',details={}){ try{await q(`insert into audit_events(action,dialog_id,message_id,details,created_at) values($1,$2,$3,$4,$5)`,[action,dialogId||null,messageId||null,JSON.stringify(details||{}),now()])}catch(e){console.log('audit error',String(e))} }
async function mergeDuplicateDialogs(){
  const client=await pool.connect();
  try{
    const rows=(await client.query(`select d.*,coalesce(nullif(c.user_id,''),nullif(d.owner->>'id','')) identity_owner from dialogs d left join business_connections c on c.id=d.business_connection_id order by d.created_at asc,d.updated_at asc`)).rows;
    const groups=new Map();
    for(const d of rows){const ownerId=String(d.identity_owner||''),chatId=String(d.chat_id||'');if(!ownerId||!chatId)continue;const key=ownerId+':'+chatId;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(d)}
    for(const items of groups.values()){
      if(items.length<2)continue;
      const canonical=items[0],latest=[...items].sort((a,b)=>Number(b.updated_at||0)-Number(a.updated_at||0))[0];
      await client.query('begin');
      try{
        for(const duplicate of items.slice(1)){
          await client.query(`insert into messages(dialog_id,message_id,side,from_id,author,author_full,to_id,to_name,text,plain,date_ts,time_text,edited,edit_date,old_text,deleted,media,reply,raw_type,saved_at) select $1,message_id,side,from_id,author,author_full,to_id,to_name,text,plain,date_ts,time_text,edited,edit_date,old_text,deleted,media,reply,raw_type,saved_at from messages where dialog_id=$2 on conflict(dialog_id,message_id) do nothing`,[canonical.id,duplicate.id]);
          await client.query('delete from messages where dialog_id=$1',[duplicate.id]);
          await client.query('delete from dialogs where id=$1',[duplicate.id]);
        }
        await client.query(`update dialogs set business_connection_id=$2,title=$3,short_title=$4,owner=$5,peer=$6,pinned=$7,archived=$8,updated_at=$9 where id=$1`,[canonical.id,latest.business_connection_id,latest.title,latest.short_title,latest.owner,latest.peer,items.some(x=>x.pinned),items.every(x=>x.archived),Math.max(...items.map(x=>Number(x.updated_at||0)))]);
        await client.query(`insert into audit_events(action,dialog_id,details,created_at) values('merge_duplicates',$1,$2,$3)`,[canonical.id,JSON.stringify({merged:items.slice(1).map(x=>x.id)}),now()]);
        await client.query('commit');
      }catch(e){await client.query('rollback');throw e}
    }
  }finally{client.release()}
}
function esc(s){return String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')}
function attr(s){return esc(s).replaceAll('"','&quot;')}
function json(res,d,st=200){return res.status(st).set('Cache-Control','no-store').json(d)}
function html(res,t,st=200){const transitions='<style>@view-transition{navigation:auto}::view-transition-old(root){animation:page-out .14s ease both}::view-transition-new(root){animation:page-in .2s cubic-bezier(.2,.75,.25,1) both}@keyframes page-out{to{opacity:0;transform:translateY(-5px)}}@keyframes page-in{from{opacity:.7;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}@media(prefers-reduced-motion:reduce){::view-transition-old(root),::view-transition-new(root){animation-duration:.01ms!important}}</style>';const page=String(t).replace('</head>',transitions+'</head>');return res.status(st).set('Content-Type','text/html; charset=utf-8').set('Cache-Control','no-store').send(page)}
function now(){return Date.now()} function unix(){return Math.floor(Date.now()/1000)}
function line(){return '━━━━━━━━━━━━━━'}
function fmt(ts){ if(!ts) return 'неизвестно'; return new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Tashkent',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).format(new Date(Number(ts)*1000)).replace(',',' •') }
function fmtNow(){ return new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Tashkent',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).format(new Date()).replace(',',' •') }
function origin(req){return `${req.headers['x-forwarded-proto']||req.protocol||'https'}://${req.headers['x-forwarded-host']||req.headers.host}`}
function okKey(req){return req.query.key && String(req.query.key)===String(VIEWER_KEY)}
async function tg(method,payload){ const call=()=>telegramJson(BOT_TOKEN,method,payload); const queued=method.startsWith('send')&&payload?.chat_id&&!payload.business_connection_id; const result=await(queued?enqueue(payload.chat_id,call):call()); if(!result?.ok)console.log('TG error',method,result?.description||result); return result }
async function send(chat_id,text){ if(!chat_id) return; return tg('sendMessage',{chat_id,text:String(text).slice(0,3900),parse_mode:'HTML',disable_web_page_preview:true}) }
// Notifications are not awaited: a long queue must not hold up the webhook, or
// Telegram gives up on the request and delivers the same update again.
function notifyLater(chat_id,text){ send(chat_id,text).catch(e=>console.error('Notification failed:',e)) }
function owner(text){ if(OWNER_ID)notifyLater(OWNER_ID,text) }
function uname(u){ if(!u) return 'unknown'; let n=[u.first_name,u.last_name].filter(Boolean).join(' '); if(u.username) n+=` (@${u.username})`; return n || String(u.id||'unknown') }
function shortUser(u){ if(!u) return 'unknown'; if(u.username) return `@${u.username}`; const n=[u.first_name,u.last_name].filter(Boolean).join(' '); return n ? `${n} (ID:${u.id||'unknown'})` : `ID:${u.id||'unknown'}` }
function cname(c){ if(!c) return 'unknown'; let n=c.title || [c.first_name,c.last_name].filter(Boolean).join(' '); if(c.username) n+=` (@${c.username})`; return n || String(c.id||'unknown') }
function shortChat(c){ if(!c) return 'unknown'; if(c.username) return `@${c.username}`; const n=c.title || [c.first_name,c.last_name].filter(Boolean).join(' '); return n ? `${n} (ID:${c.id||'unknown'})` : `ID:${c.id||'unknown'}` }
function fallbackOwner(){return 'Business аккаунт'}
function isPrivate(c){return c&&c.type==='private'}
function isBusiness(m){return Boolean(m.business_connection_id)}
function textOf(m){ if(m.text) return m.text; if(m.caption) return m.caption; if(m.photo) return '[🖼 фото]'; if(m.video) return '[🎬 видео]'; if(m.document) return `[📄 документ / файл${m.document.file_name?': '+m.document.file_name:''}]`; if(m.voice) return '[🎤 голосовое сообщение]'; if(m.video_note) return '[⭕ видеосообщение / кружочек]'; if(m.sticker) return `[🌟 стикер${m.sticker.emoji?' '+m.sticker.emoji:''}]`; if(m.animation) return '[🎞 GIF / анимация]'; if(m.audio) return '[🎧 аудио]'; return '[сообщение без текста]' }
function mediaOf(m){
  if(m.photo?.length){const x=m.photo[m.photo.length-1],thumb=m.photo.find(p=>p.width>=600)||x;return{type:'photo',file_id:x.file_id,thumb_id:thumb.file_id,width:x.width,height:x.height,label:'Фото',file_name:'',mime_type:'image/jpeg'}}
  if(m.video?.file_id)return{type:'video',file_id:m.video.file_id,thumb_id:m.video.thumbnail?.file_id,width:m.video.width,height:m.video.height,duration:m.video.duration,label:'Видео',file_name:m.video.file_name||'',mime_type:m.video.mime_type||'video/mp4'};
  if(m.document?.file_id)return{type:'document',file_id:m.document.file_id,file_size:m.document.file_size,label:'Документ',file_name:m.document.file_name||'',mime_type:m.document.mime_type||''};
  if(m.animation?.file_id)return{type:'animation',file_id:m.animation.file_id,thumb_id:m.animation.thumbnail?.file_id,width:m.animation.width,height:m.animation.height,duration:m.animation.duration,label:'GIF',file_name:m.animation.file_name||'',mime_type:m.animation.mime_type||'video/mp4'};
  if(m.audio?.file_id)return{type:'audio',file_id:m.audio.file_id,duration:m.audio.duration,label:'Аудио',file_name:m.audio.file_name||m.audio.title||'',mime_type:m.audio.mime_type||'audio/mpeg'};
  if(m.voice?.file_id)return{type:'voice',file_id:m.voice.file_id,duration:m.voice.duration,label:'Голосовое',file_name:'',mime_type:m.voice.mime_type||'audio/ogg'};
  if(m.video_note?.file_id)return{type:'video_note',file_id:m.video_note.file_id,label:'Кружок',file_name:'',mime_type:'video/mp4'};
  if(m.sticker?.file_id)return{type:'sticker',file_id:m.sticker.file_id,label:`Стикер${m.sticker.emoji?' '+m.sticker.emoji:''}`,file_name:'',mime_type:m.sticker.is_animated?'application/x-tgsticker':'image/webp'};
  return null;
}
function replyOf(m){return m.reply_to_message?{message_id:m.reply_to_message.message_id||null,author:shortUser(m.reply_to_message.from),text:textOf(m.reply_to_message)}:null}
function did(m){return `${m.business_connection_id||'normal'}:${m.chat?.id||'unknown_chat'}`}
function sid(){return Math.random().toString(36).slice(2,6)+Date.now().toString(36).slice(-4)}
async function saveConn(c){ try{await storeConn(c)}finally{announce('')} }
async function storeConn(c){ const u=c.user||{}; await q(`insert into business_connections(id,is_enabled,user_id,user_name,user_short,user_chat_id,date_ts,rights,saved_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict(id) do update set is_enabled=excluded.is_enabled,user_id=excluded.user_id,user_name=excluded.user_name,user_short=excluded.user_short,user_chat_id=excluded.user_chat_id,date_ts=excluded.date_ts,rights=excluded.rights,saved_at=excluded.saved_at`,[c.id,!!c.is_enabled,String(u.id||''),uname(u),shortUser(u),String(c.user_chat_id||''),c.date||null,JSON.stringify(c.rights||null),now()]) }
async function getOwner(connectionId){ if(!connectionId)return null; let r=await q('select * from business_connections where id=$1',[connectionId]); if(!r.rows[0]){ const g=await tg('getBusinessConnection',{business_connection_id:connectionId}); if(g?.ok&&g.result){ await saveConn(g.result); r=await q('select * from business_connections where id=$1',[connectionId]); } } const x=r.rows[0]; if(!x)return null; return{id:x.user_id||'',name:x.user_name||fallbackOwner(),shortName:x.user_short||x.user_name||fallbackOwner(),chatId:x.user_chat_id||''} }
async function dirOf(m){ const chat=m.chat||{}, sender=m.from||{}; const sName=uname(sender), sShort=shortUser(sender), sId=String(sender.id||''); const chName=cname(chat), chShort=shortChat(chat), chId=String(chat.id||''); if(isBusiness(m)){ const o=await getOwner(m.business_connection_id); const oName=o?.name||fallbackOwner(), oShort=o?.shortName||fallbackOwner(), oId=String(o?.id||''); if(isPrivate(chat)&&sender.id&&chat.id&&String(sender.id)===String(chat.id)){return{side:'left',from:sName,fromShort:sShort,fromId:sId,to:oName,toShort:oShort,toId:oId,dialog:`${oName} ↔ ${chName}`,dialogShort:`${oShort} ↔ ${chShort}`}} if(isPrivate(chat)){return{side:'right',from:sName,fromShort:oShort,fromId:sId,to:chName,toShort:chShort,toId:chId,dialog:`${oName} ↔ ${chName}`,dialogShort:`${oShort} ↔ ${chShort}`}} }
 return{side:'left',from:sName,fromShort:sShort,fromId:sId,to:chName,toShort:chShort,toId:chId,dialog:chName,dialogShort:chShort} }
async function dialogMeta(id){ const r=await q('select * from dialogs where id=$1',[id]); const x=r.rows[0]; if(!x)return null; return{id:x.id,short_id:x.short_id,business_connection_id:x.business_connection_id,chat_id:x.chat_id,title:x.title,shortTitle:x.short_title,owner:x.owner||{},peer:x.peer||{},notified:x.notified,pinned:!!x.pinned,archived:!!x.archived,created_at:Number(x.created_at||0),updated_at:Number(x.updated_at||0)} }
// Open admin pages listen on /api/events and get the id of each chat that changed
// ("~id" when only its list entry did, empty when accounts changed).
const eventClients=new Set();
function announce(dialogId){for(const res of eventClients)res.write('data: '+dialogId+'\n\n')}
function openEvents(req,res){
  res.status(200).set({'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no'});
  res.flushHeaders();res.write('retry: 3000\n\n');
  eventClients.add(res);res.on('error',()=>eventClients.delete(res));req.on('close',()=>eventClients.delete(res));
}
setInterval(()=>{for(const res of eventClients)res.write(': ping\n\n')},25000).unref();
async function upDialog(d){ await q(`insert into dialogs(id,short_id,business_connection_id,chat_id,title,short_title,owner,peer,notified,created_at,updated_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict(id) do update set short_id=excluded.short_id,business_connection_id=excluded.business_connection_id,chat_id=excluded.chat_id,title=excluded.title,short_title=excluded.short_title,owner=excluded.owner,peer=excluded.peer,notified=excluded.notified,updated_at=excluded.updated_at`,[d.id,d.short_id,d.business_connection_id,String(d.chat_id||''),d.title,d.shortTitle,JSON.stringify(d.owner||{}),JSON.stringify(d.peer||{}),!!d.notified,d.created_at||now(),d.updated_at||now()]); announce(d.id) }
async function findDialogForIdentity(connectionId,chatId,ownerId=''){
  const exact=await dialogMeta(`${connectionId||'normal'}:${chatId||'unknown_chat'}`);
  const identity=String(ownerId||'');
  if(identity){
    const r=await q(`select d.id from dialogs d left join business_connections c on c.id=d.business_connection_id where d.chat_id=$1 and (d.owner->>'id'=$2 or c.user_id=$2) order by d.created_at asc limit 1`,[String(chatId||''),identity]);
    if(r.rows[0]?.id)return dialogMeta(r.rows[0].id);
  }
  return exact;
}
async function getOrCreateDialog(m,dir){
  const chatId=String(m.chat?.id||'');
  const owner=await getOwner(m.business_connection_id);
  let d=await findDialogForIdentity(m.business_connection_id,chatId,owner?.id||dir.toId||'');
  if(!d)d={id:did(m),short_id:sid(),business_connection_id:m.business_connection_id||null,chat_id:chatId,title:dir.dialog,shortTitle:dir.dialogShort,owner:{id:owner?.id||dir.toId||'',name:owner?.name||dir.to||'',short:owner?.shortName||dir.toShort||''},peer:{id:chatId,name:cname(m.chat),short:shortChat(m.chat)},notified:false,created_at:now(),updated_at:now()};
  d.business_connection_id=m.business_connection_id||d.business_connection_id||null;
  d.chat_id=chatId||d.chat_id;
  d.title=dir.dialog;
  d.shortTitle=dir.dialogShort;
  d.owner={id:owner?.id||d.owner?.id||dir.toId||'',name:owner?.name||d.owner?.name||dir.to||'',short:owner?.shortName||d.owner?.short||dir.toShort||''};
  d.peer={id:chatId,name:cname(m.chat),short:shortChat(m.chat)};
  await upDialog(d);
  return d;
}
function buildMsg(m,dir,dialogId=did(m)){ const media=mediaOf(m); return{dialog_id:dialogId,message_id:String(m.message_id||''),side:dir.side||'left',from_id:String(dir.fromId||m.from?.id||''),author:dir.fromShort||dir.from||'unknown',author_full:dir.from||'unknown',to_id:String(dir.toId||''),to_name:dir.to||'',text:m.text||m.caption||'',plain:textOf(m),date_ts:m.date||null,time_text:fmt(m.date),edited:false,edit_date:null,old_text:'',deleted:false,media,reply:replyOf(m),raw_type:media?media.type:'text',saved_at:now()} }
// A redelivered original can arrive after its edit: keep the edited text and
// store the original as old_text.
async function upMsg(x){ await q(`insert into messages(dialog_id,message_id,side,from_id,author,author_full,to_id,to_name,text,plain,date_ts,time_text,edited,edit_date,old_text,deleted,media,reply,raw_type,saved_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) on conflict(dialog_id,message_id) do update set side=excluded.side,from_id=excluded.from_id,author=excluded.author,author_full=excluded.author_full,to_id=excluded.to_id,to_name=excluded.to_name,text=case when messages.edited then messages.text else excluded.text end,plain=case when messages.edited then messages.plain else excluded.plain end,old_text=case when messages.edited and coalesce(messages.old_text,'')='' then excluded.text else messages.old_text end,date_ts=excluded.date_ts,time_text=excluded.time_text,media=excluded.media,reply=excluded.reply,raw_type=excluded.raw_type,saved_at=excluded.saved_at`,[x.dialog_id,x.message_id,x.side,x.from_id,x.author,x.author_full,x.to_id,x.to_name,x.text,x.plain,x.date_ts,x.time_text,!!x.edited,x.edit_date,x.old_text,!!x.deleted,JSON.stringify(x.media||null),JSON.stringify(x.reply||null),x.raw_type,x.saved_at]) }
function rowMsg(r){return{id:String(r.message_id||''),message_id:r.message_id,side:r.side,from_id:r.from_id,author:r.author||'unknown',author_full:r.author_full||r.author||'unknown',to_id:r.to_id,to:r.to_name,text:r.text||'',plain:r.plain||'',date:r.date_ts?Number(r.date_ts):null,timeText:r.time_text||'',edited:!!r.edited,edit_date:r.edit_date?Number(r.edit_date):null,old_text:r.old_text||'',deleted:!!r.deleted,media:r.media||null,reply:r.reply||null,raw_type:r.raw_type||'text',saved_at:r.saved_at?Number(r.saved_at):null}}
async function getMsg(dialogId,messageId){ const r=await q('select * from messages where dialog_id=$1 and message_id=$2',[dialogId,String(messageId)]); return r.rows[0]?rowMsg(r.rows[0]):null }

// The connected account's owner gets the copy. In a business chat the chat id is the contact's id:
// a contact who replies must never be sent anything by the bot, only the bot owner gets a copy.
async function restoreRepliedMedia(m){
  try{
    const reply=m.reply_to_message;
    if(!reply?.message_id)return;

    const replyChatId=reply.chat?.id || m.chat?.id;
    if(!replyChatId)return;

    const dialogId=`${m.business_connection_id||'normal'}:${replyChatId}`;
    const responderId=String(m.from?.id||'unknown');
    const eventKey=`${dialogId}:${reply.message_id}:${responderId}`;

    await q(`delete from restored_media_events where created_at < $1`,[now()-7*24*60*60*1000]);

    const inserted=await q(
      `insert into restored_media_events(event_key,created_at)
       values($1,$2)
       on conflict(event_key) do nothing
       returning event_key`,
      [eventKey,now()]
    );

    if(inserted.rowCount===0){
      return;
    }

    const saved=await getMsg(dialogId,String(reply.message_id));

    let media=saved?.media || mediaOf(reply);
    if(!media?.file_id)return;

    const allowed=['photo','video','video_note'];
    if(!allowed.includes(media.type))return;

    const target=m.from?.id;
    if(!target)return;
    const fromContact=isBusiness(m)&&String(target)===String(m.chat?.id);

    const originalAuthor=saved?.author_full || saved?.author || shortUser(reply.from) || 'неизвестно';
    const originalTime=saved?.timeText || fmt(saved?.date || reply.date);
    const originalId=saved?.message_id || reply.message_id;

    const caption=
      `🔄 <b>Восстановленное медиа</b>\n`+
      `${line()}\n`+
      `Ты ответил на медиа-сообщение.\n\n`+
      `📎 <b>${esc(media.label||'Медиа')}</b>\n`+
      `🧾 Media ID: <code>${esc(originalId||'')}</code>\n`+
      `👤 От: ${esc(originalAuthor)}\n`+
      `🕘 ${esc(originalTime||'')}\n\n`+
      `Если это было одноразовое фото/видео, бот отправляет сохранённую копию.`;

    const result=fromContact?null:await sendRecoveredMediaToTarget(target,media,caption);

    if(OWNER_ID && String(OWNER_ID)!==String(target)){
      const ownerCaption=
        `👑 <b>Копия восстановленного медиа</b>\n`+
        `${line()}\n`+
        (fromContact?`Собеседник ответил на медиа-сообщение. Копия только у тебя, ему бот ничего не отправлял.\n\n`:result?.ok?`Пользователь ответил на медиа-сообщение, и бот отправил ему копию.\n\n`:`Пользователь ответил на медиа-сообщение, но копию ему отправить не удалось.\n\n`)+
        `📎 <b>${esc(media.label||'Медиа')}</b>\n`+
        `🧾 Media ID: <code>${esc(originalId||'')}</code>\n`+
        `👤 Ответил ID: <code>${esc(target)}</code>\n`+
        `👤 Оригинал от: ${esc(originalAuthor)}\n`+
        `🕘 ${esc(originalTime||'')}`;

      const ownerResult=await sendRecoveredMediaToTarget(OWNER_ID,media,ownerCaption);

      if(!ownerResult?.ok){
        owner(
          `⚠️ <b>Не удалось отправить копию владельцу</b>\n\n`+
          `Media ID: <code>${esc(originalId||'')}</code>\n`+
          `<code>${esc(JSON.stringify(ownerResult||{}))}</code>`
        );
      }
    }

    if(!fromContact && !result?.ok && OWNER_ID){
      const notStarted=/can't initiate conversation|bot was blocked/i.test(result?.description||'');
      owner(
        `⚠️ <b>Не удалось отправить восстановленное медиа пользователю</b>\n\n`+
        `Кому: <code>${esc(target)}</code>\n`+
        `Media ID: <code>${esc(originalId||'')}</code>\n`+
        (notStarted?`Пользователь не запустил бота или заблокировал его. Пусть откроет бота и нажмёт «Старт».`:`<code>${esc(JSON.stringify(result||{}))}</code>`)
      );
    }
  }catch(e){
    console.error('restoreRepliedMedia error:',e);
  }
}
async function trim(dialogId){ await q(`delete from messages where dialog_id=$1 and ctid in (select ctid from messages where dialog_id=$1 order by coalesce(date_ts,0) desc, message_id::bigint desc offset $2)`,[dialogId,MAX]) }
async function onMessage(req,m){ const dir=await dirOf(m); if(m.reply_to_message) restoreRepliedMedia(m).catch(e=>console.error('restoreRepliedMedia async error:',e)); const d=await getOrCreateDialog(m,dir); let stored=buildMsg(m,dir,d.id); stored=await cacheSelfDestructMediaIfNeeded(m,stored); await upMsg(stored); d.updated_at=now(); await upDialog(d); await trim(d.id); await notify(req,d); await reportNewMessage(d,stored) }
async function oldMsg(dialogId,messageId){ const d=await dialogMeta(dialogId); const m=await getMsg(dialogId,messageId); if(!m)return null; return{text:m.text||m.plain||'',from_id:m.from_id,from_name:m.author_full,from_short:m.author,to_id:d?.owner?.id||'',to_name:d?.owner?.name||'',to_short:d?.owner?.short||'',dialog_name:d?.title||'',dialog_short:d?.shortTitle||'',message_id:m.message_id,date:m.date} }
async function onEdit(req,m){ const dir=await dirOf(m); const d=await getOrCreateDialog(m,dir); const old=await oldMsg(d.id,String(m.message_id||'')); const before=await getMsg(d.id,String(m.message_id||'')); if(old&&before.edited&&before.old_text&&before.edit_date===Number(m.edit_date||m.date))old.text=before.old_text; const cur=buildMsg(m,dir,d.id); const newText=m.text||m.caption||textOf(m); await q(`insert into messages(dialog_id,message_id,side,from_id,author,author_full,to_id,to_name,text,plain,date_ts,time_text,edited,edit_date,old_text,deleted,media,reply,raw_type,saved_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true,$13,$14,false,$15,$16,$17,$18) on conflict(dialog_id,message_id) do update set text=excluded.text,plain=excluded.plain,edited=true,edit_date=excluded.edit_date,old_text=case when messages.old_text is null or messages.old_text='' then excluded.old_text else messages.old_text end,time_text=excluded.time_text,media=excluded.media,reply=excluded.reply,saved_at=excluded.saved_at`,[cur.dialog_id,cur.message_id,cur.side,cur.from_id,cur.author,cur.author_full,cur.to_id,cur.to_name,newText,textOf(m),cur.date_ts,fmt(m.edit_date||m.date),m.edit_date||m.date,old?.text||'',JSON.stringify(cur.media||null),JSON.stringify(cur.reply||null),cur.raw_type,now()]); d.updated_at=now(); await upDialog(d); await notify(req,d); await sendChanged(m.business_connection_id, makeEditReport(m,old,dir)); }
async function sendChanged(conn,text){ if(!conn)return; const o=await getOwner(conn); if(o?.chatId&&String(o.chatId)!==OWNER_ID) notifyLater(o.chatId,text) }
function makeEditReport(m,old,dir){ const nt=textOf(m); const mid=m.message_id||''; return `✏️ <b>ИЗМЕНЕНО СООБЩЕНИЕ</b>\n${line()}\n\nОт: <b>${esc(dir.from)}</b>\nID: <code>${esc(dir.fromId||'')}</code>\n\nКому: <b>${esc(dir.to)}</b>\nMsg ID: <code>${esc(mid)}</code>\nВремя: <code>${esc(fmt(m.edit_date||m.date))}</code>\n\n${old?`<b>Было:</b>\n<blockquote>${esc(old.text||'[пусто]')}</blockquote>\n<b>Стало:</b>\n<blockquote>${esc(nt||'[пусто]')}</blockquote>`:`⚠️ Старый текст не найден.\n\n<b>Сейчас:</b>\n<blockquote>${esc(nt||'[пусто]')}</blockquote>`}` }
async function onDelete(req,data){ const conn=data.business_connection_id||'normal', chatId=data.chat?.id||'unknown_chat', o=await getOwner(conn); let last=await findDialogForIdentity(conn,chatId,o?.id||''), dialogId=last?.id||`${conn}:${chatId}`, ids=data.message_ids||[], reps=[]; for(const mid of ids.slice(0,50)){ const old=await oldMsg(dialogId,String(mid)); if(!last){last={id:dialogId,short_id:sid(),business_connection_id:data.business_connection_id||null,chat_id:String(chatId),title:`${o?.name||fallbackOwner()} ↔ ${cname(data.chat)}`,shortTitle:`${o?.shortName||fallbackOwner()} ↔ ${shortChat(data.chat)}`,owner:{id:o?.id||'',name:o?.name||fallbackOwner(),short:o?.shortName||fallbackOwner()},peer:{id:String(chatId),name:cname(data.chat),short:shortChat(data.chat)},notified:false,created_at:now(),updated_at:now()}}
   const ex=await getMsg(dialogId,String(mid)); if(ex){ await q(`update messages set deleted=true,text=case when text='' or text is null then $3 else text end,plain=case when plain='' or plain is null then $3 else plain end,time_text=$4,saved_at=$5 where dialog_id=$1 and message_id=$2`,[dialogId,String(mid),old?.text||ex.text||ex.plain||'[сообщение удалено]',fmtNow(),now()]); } else { await q(`insert into messages(dialog_id,message_id,side,from_id,author,author_full,to_id,to_name,text,plain,date_ts,time_text,edited,old_text,deleted,raw_type,saved_at) values($1,$2,'left',$3,$4,$5,$6,$7,$8,$8,$9,$10,false,'',true,'deleted',$11) on conflict(dialog_id,message_id) do update set deleted=true`,[dialogId,String(mid),old?.from_id||'',old?.from_short||'unknown',old?.from_name||'unknown',old?.to_id||o?.id||'',old?.to_name||o?.name||'',old?.text||'[сообщение удалено]',old?.date||unix(),fmtNow(),now()]); }
   last.updated_at=now(); await upDialog(last); reps.push(makeDelReport(old,mid,o)); }
 if(last) await notify(req,last); const chunks=split(reps); for(const ch of chunks.slice(0,2)) await sendChanged(data.business_connection_id,ch); }
function makeDelReport(old,id,o){ if(old)return `🗑️ <b>УДАЛЕНО СООБЩЕНИЕ</b>\n${line()}\n\nОт: <b>${esc(old.from_name||'unknown')}</b>\nID: <code>${esc(old.from_id||'')}</code>\n\nКому: <b>${esc(old.to_name||fallbackOwner())}</b>\nMsg ID: <code>${esc(id||old.message_id||'')}</code>\nВремя: <code>${esc(fmtNow())}</code>\n\n<b>Содержимое:</b>\n<blockquote>${esc(old.text||'[сообщение без текста]')}</blockquote>`; return `🗑️ <b>УДАЛЕНО СООБЩЕНИЕ</b>\n${line()}\n\nОт: <b>неизвестно</b>\nMsg ID: <code>${esc(id||'')}</code>\nВремя: <code>${esc(fmtNow())}</code>\n\n⚠️ Бот не успел сохранить текст/медиа этого сообщения.` }
function split(arr,max=3500){let out=[],c=''; for(const x of arr){const n=c?c+'\n\n'+x:x; if(n.length>max){if(c)out.push(c); c=x}else c=n} if(c)out.push(c); return out}

async function reportNewMessage(d,x){
  if(!REPORT_MESSAGES||!OWNER_ID)return;
  const side=x.side==='right'?'Владелец':'Клиент';
  const media=x.media?`\n📎 Медиа: <code>${esc(x.media.label||x.media.type||'media')}</code>\nMedia ID: <code>${esc(x.message_id||'')}</code>`:'';
  const text=x.text||x.plain||'';
  const body=text?`\n\n<b>Текст:</b>\n<blockquote>${esc(text).slice(0,1200)}</blockquote>`:'';
  owner(`📨 <b>НОВОЕ СООБЩЕНИЕ</b>\n${line()}\n\nЧат: <b>${esc(d.shortTitle||d.title||'')}</b>\nОт: <b>${esc(x.author_full||x.author||side)}</b>\nСторона: <code>${esc(side)}</code>\nMsg ID: <code>${esc(x.message_id||'')}</code>${media}${body}\n\nВремя: <code>${esc(x.time_text||fmtNow())}</code>`);
}
// A chat stays unannounced until Telegram accepts the notification.
const announcing=new Set();
async function notify(req,d){ if(!OWNER_ID||d.notified||announcing.has(d.id))return; announcing.add(d.id); const url=chatUrl(req,d); send(OWNER_ID,`💬 <b>НОВЫЙ ЧАТ</b>\n${line()}\n\n<b>${esc(d.shortTitle||d.title)}</b>\n\nBusiness: <b>${esc(d.owner?.short||d.owner?.name||'')}</b>\nChat ID: <code>${esc(d.chat_id||'')}</code>\n\n🔗 <b>Открыть чат:</b>\n${esc(url)}\n\n🕘 <code>${esc(fmtNow())}</code>`)
  .then(async sent=>{ if(sent?.ok)await q('update dialogs set notified=true where id=$1',[d.id]) })
  .catch(e=>console.error('Chat notification failed:',e))
  .finally(()=>announcing.delete(d.id)) }
function chatUrl(req,d){return `${origin(req)}/c?s=${encodeURIComponent(d.short_id)}&key=${encodeURIComponent(VIEWER_KEY)}`}
// The bot owner can fetch any media; everyone else only media from their own
// connected Business account or their own direct chat with the bot.
async function getMedia(id,requesterId){ const isOwner=Boolean(OWNER_ID)&&requesterId===OWNER_ID; const r=await q(`select m.*,d.short_title,d.title from messages m join dialogs d on d.id=m.dialog_id left join business_connections c on c.id=d.business_connection_id where m.message_id=$1 and m.media is not null and ($2::boolean or c.user_id=$3 or (d.business_connection_id is null and d.chat_id=$3)) order by m.saved_at desc limit 1`,[String(id),isOwner,requesterId]); const x=r.rows[0]; if(!x?.media?.file_id)return null; return{media:x.media,dialog_title:x.short_title||x.title||'',from:x.author_full||x.author||'',fromShort:x.author||'',text:x.text||'',date:x.date_ts} }
async function handleGet(m){ const requesterId=String(m.from?.id||''); if(!requesterId||!isPrivate(m.chat))return; const id=String(m.text||'').trim().split(/\s+/)[1]; if(!id)return send(m.chat?.id,'Напиши так: <code>/get 63718</code>'); const data=await getMedia(id,requesterId); if(!data)return send(m.chat?.id,`⚠️ Медиа с ID <code>${esc(id)}</code> не найдено.`); const cap=`📎 <b>${esc(data.media.label||'Медиа')}</b>\n🧾 Media ID: <code>${esc(id)}</code>\n💬 Диалог: <b>${esc(data.dialog_title)}</b>\n👤 От: ${esc(data.fromShort||data.from)}\n🕘 ${esc(fmt(data.date))}${data.text?`\n\n💬 ${esc(data.text)}`:''}`; const result=await sendRecoveredMediaToTarget(m.chat?.id,data.media,cap); if(!result?.ok)return send(m.chat?.id,`⚠️ Не получилось отправить медиа ID <code>${esc(id)}</code>.\n\n<code>${esc(JSON.stringify(result||{}))}</code>`); return result }
async function sendMedia(chatId,media,caption=''){ const common={chat_id:chatId,caption:caption.slice(0,1000),parse_mode:'HTML'}; if(!caption){delete common.caption; delete common.parse_mode} if(media.type==='photo')return tg('sendPhoto',{...common,photo:media.file_id}); if(media.type==='video')return tg('sendVideo',{...common,video:media.file_id}); if(media.type==='animation')return tg('sendAnimation',{...common,animation:media.file_id}); if(media.type==='audio')return tg('sendAudio',{...common,audio:media.file_id}); if(media.type==='voice')return tg('sendVoice',{...common,voice:media.file_id}); if(media.type==='sticker')return tg('sendSticker',{chat_id:chatId,sticker:media.file_id}); if(media.type==='video_note')return tg('sendVideoNote',{chat_id:chatId,video_note:media.file_id}); return tg('sendDocument',{...common,document:media.file_id}) }
function tgMultipart(method,formData){ return withRetry(()=>postMultipart(method,formData)) }
async function postMultipart(method,formData){
  let r,t;
  try{
    r=await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`,{method:'POST',body:formData});
    t=await r.text();
  }catch(e){const failed=networkError(e);console.log('TG multipart error',method,failed.description);return failed}
  if(!r.ok) console.log('TG multipart error',method,r.status,t);
  try{return JSON.parse(t)}catch{return{ok:false,raw:t}}
}
function extForMedia(media){
  const mt=String(media?.mime_type||'').toLowerCase();
  if(media?.type==='photo')return '.jpg';
  if(mt.includes('mp4'))return '.mp4';
  if(mt.includes('jpeg'))return '.jpg';
  if(mt.includes('png'))return '.png';
  if(mt.includes('webp'))return '.webp';
  if(mt.includes('ogg'))return '.ogg';
  return '.bin';
}
async function downloadTelegramFile(fileId){
  const g=await tg('getFile',{file_id:fileId});
  if(!g?.ok||!g.result?.file_path)throw new Error('getFile failed: '+JSON.stringify(g||{}));
  const r=await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${g.result.file_path}`);
  if(!r.ok)throw new Error('download failed: '+r.status);
  return await r.arrayBuffer();
}
async function uploadMediaAsDocument(chatId,media,caption=''){
  if(!chatId||!media?.file_id)return{ok:false,error:'missing chatId or file_id'};
  const buf=await downloadTelegramFile(media.file_id);
  const name=media.file_name || `selfdestruct_${Date.now()}${extForMedia(media)}`;
  const mime=media.mime_type || (media.type==='photo'?'image/jpeg':'application/octet-stream');
  const form=new FormData();
  form.append('chat_id',String(chatId));
  form.append('document',new Blob([buf],{type:mime}),name);
  if(caption){
    form.append('caption',String(caption).slice(0,1000));
    form.append('parse_mode','HTML');
  }
  return tgMultipart('sendDocument',form);
}
async function cacheSelfDestructMediaIfNeeded(msg,stored){
  try{
    if(!stored?.media?.file_id)return stored;
    if(!msg.ttl_seconds)return stored;
    if(!['photo','video','video_note'].includes(stored.media.type))return stored;
    if(!OWNER_ID)return stored;

    const cap=
      `💾 <b>Кэш одноразового медиа</b>\n`+
      `Media ID: <code>${esc(stored.message_id||stored.id||msg.message_id||'')}</code>\n`+
      `Тип: ${esc(stored.media.label||stored.media.type)}\n`+
      `TTL: <code>${esc(msg.ttl_seconds)}</code> сек.`;

    const uploaded=await uploadMediaAsDocument(OWNER_ID,stored.media,cap);

    if(uploaded?.ok&&uploaded.result?.document?.file_id){
      stored.media={
        ...stored.media,
        original_type:stored.media.type,
        original_file_id:stored.media.file_id,
        type:'document',
        label:'Одноразовое медиа',
        file_id:uploaded.result.document.file_id,
        file_name:uploaded.result.document.file_name || stored.media.file_name || `selfdestruct_${stored.message_id||msg.message_id}${extForMedia(stored.media)}`,
        mime_type:uploaded.result.document.mime_type || stored.media.mime_type || ''
      };
      stored.raw_type='document';
      stored.plain='[💾 одноразовое медиа сохранено]';
    }else{
      owner(`⚠️ <b>Не удалось закэшировать одноразовое медиа</b>\n\nMedia ID: <code>${esc(stored.message_id||msg.message_id||'')}</code>\n<code>${esc(JSON.stringify(uploaded||{}))}</code>`);
    }
  }catch(e){
    console.error('cacheSelfDestructMediaIfNeeded error:',e);
    owner(`⚠️ <b>Ошибка кэша одноразового медиа</b>\n\n<code>${esc(String(e))}</code>`);
  }
  return stored;
}
async function sendRecoveredMediaToTarget(target,media,caption){
  let result=await sendMedia(target,media,caption);
  const descr=String(result?.description||result?.raw||'');

  if(!result?.ok && /SelfDestructing|self.?destruct/i.test(descr)){
    try{
      result=await uploadMediaAsDocument(target,media,caption);
    }catch(e){
      result={ok:false,error:String(e)};
    }
  }

  return result;
}

async function handleStart(m){ const text=`🛡 <b>FrodRobot Web Chat</b>\n\nЭто бот для сохранения и просмотра важных Telegram Business-сообщений в удобном формате.\n\nБот помогает не потерять сообщения, даже если они были изменены или удалены.\n\n${line()}\n\n🔹 <b>Что умеет бот:</b>\n\n💬 <b>Сохраняет переписки</b>\nСообщения отображаются в Web-чате как настоящая переписка.\n\n✏️ <b>Показывает изменения</b>\nЕсли сообщение изменили, бот показывает старый и новый вариант.\n\n🗑 <b>Показывает удалённые сообщения</b>\nЕсли сообщение было сохранено до удаления, его можно увидеть в Web-чате.\n\n🖼 <b>Работает с медиа</b>\nФото, видео, голосовые, кружочки, документы, GIF и стикеры.\n\n🔎 <b>Поиск по Media ID</b>\nЕсли файл не открывается в Web-чате, отправь команду:\n<code>/get MEDIA_ID</code>\n\n${line()}\n\n🔌 <b>Как подключить бота:</b>\n\n1. Открой профиль бота.\n2. Нажми <b>Start</b>.\n3. Открой <b>Telegram Business</b> в настройках Telegram.\n4. Перейди в <b>Чат-боты</b>.\n5. Добавь этого бота и выдай права.\n\n✅ <b>Бот активен и готов к работе.</b>`; notifyLater(m.chat?.id,text) }
async function onConn(c){ await saveConn(c); const u=c.user||{}; owner(`${c.is_enabled?'✅ <b>Бот подключён</b>':'⛔ <b>Бот отключён</b>'}\n${line()}\n\n👤 <b>Аккаунт:</b> ${esc(uname(u))}\n🆔 <b>ID:</b> <code>${esc(u.id||'')}</code>\n\n🔗 <b>Business Connection ID:</b>\n<code>${esc(c.id||'')}</code>\n\n💬 <b>User Chat ID:</b> <code>${esc(c.user_chat_id||'')}</code>\n🕘 <b>${esc(c.date?fmt(c.date):fmtNow())}</b>`) }
async function update(req,u){ if(u.business_connection)await onConn(u.business_connection); if(u.message){if(isStart(u.message))await handleStart(u.message); else if(isGet(u.message))await handleGet(u.message); else await onMessage(req,u.message)} if(u.edited_message)await onEdit(req,u.edited_message); if(u.business_message){if(isStart(u.business_message))await handleStart(u.business_message); else await onMessage(req,u.business_message)} if(u.edited_business_message)await onEdit(req,u.edited_business_message); if(u.deleted_business_messages)await onDelete(req,u.deleted_business_messages) }
function isStart(m){return m.text&&(m.text==='/start'||m.text.startsWith('/start '))} function isGet(m){return m.text&&/^\/get(?:@\w+)?\s+\S+/i.test(m.text.trim())}
async function dialogFromBody(body={}){
  if(body.id)return dialogMeta(String(body.id));
  if(body.s){const r=await q('select id from dialogs where short_id=$1',[String(body.s)]); if(r.rows[0]?.id)return dialogMeta(r.rows[0].id)}
  return null;
}
function telegramError(result){return result?.description||result?.raw||'Telegram отклонил действие'}
async function apiSendMessage(req,res){
  const body=req.body||{}, text=String(body.text||'').trim();
  if(!text)return json(res,{ok:false,error:'Введите сообщение'},400);
  if(text.length>4096)return json(res,{ok:false,error:'Сообщение длиннее 4096 символов'},400);
  const d=await dialogFromBody(body);
  if(!d)return json(res,{ok:false,error:'Чат не найден'},404);
  if(!d.business_connection_id)return json(res,{ok:false,error:'Это не Telegram Business чат'},400);
  const payload={business_connection_id:d.business_connection_id,chat_id:d.chat_id,text};
  if(body.reply_to_message_id)payload.reply_parameters={message_id:Number(body.reply_to_message_id)};
  const result=await tg('sendMessage',payload);
  if(!result?.ok)return json(res,{ok:false,error:telegramError(result)},400);
  const m={...(result.result||{}),business_connection_id:d.business_connection_id,chat:(result.result?.chat||{id:d.chat_id,type:'private'})};
  if(m.message_id){const dir=await dirOf(m); const stored=buildMsg(m,dir,d.id); await upMsg(stored); d.updated_at=now(); await upDialog(d)}
  await audit('send_message',d.id,String(result.result?.message_id||''),{reply_to:body.reply_to_message_id||null});
  return json(res,{ok:true,message_id:result.result?.message_id||null});
}
async function apiEditMessage(req,res){
  const body=req.body||{}, text=String(body.text||'').trim(), messageId=String(body.message_id||'');
  if(!text)return json(res,{ok:false,error:'Введите новый текст'},400);
  if(text.length>4096)return json(res,{ok:false,error:'Сообщение длиннее 4096 символов'},400);
  if(!messageId)return json(res,{ok:false,error:'Не указан ID сообщения'},400);
  const d=await dialogFromBody(body);
  if(!d)return json(res,{ok:false,error:'Чат не найден'},404);
  const saved=await getMsg(d.id,messageId);
  if(!saved||saved.side!=='right')return json(res,{ok:false,error:'Можно изменять только отправленные вами сообщения'},403);
  const result=await tg('editMessageText',{business_connection_id:d.business_connection_id,chat_id:d.chat_id,message_id:Number(messageId),text});
  if(!result?.ok)return json(res,{ok:false,error:telegramError(result)},400);
  await q(`update messages set old_text=case when old_text is null or old_text='' then coalesce(nullif(text,''),plain) else old_text end,text=$3,plain=$3,edited=true,edit_date=$4,time_text=$5,saved_at=$6 where dialog_id=$1 and message_id=$2`,[d.id,messageId,text,unix(),fmtNow(),now()]);
  d.updated_at=now(); await upDialog(d);
  await audit('edit_message',d.id,messageId);
  return json(res,{ok:true});
}
async function apiDeleteMessage(req,res){
  const body=req.body||{}, messageId=String(body.message_id||'');
  if(!messageId)return json(res,{ok:false,error:'Не указан ID сообщения'},400);
  const d=await dialogFromBody(body);
  if(!d)return json(res,{ok:false,error:'Чат не найден'},404);
  const saved=await getMsg(d.id,messageId);
  if(!saved||saved.side!=='right')return json(res,{ok:false,error:'Можно удалять только отправленные вами сообщения'},403);
  const result=await tg('deleteBusinessMessages',{business_connection_id:d.business_connection_id,message_ids:[Number(messageId)]});
  if(!result?.ok)return json(res,{ok:false,error:telegramError(result)},400);
  await q(`update messages set deleted=true,saved_at=$3 where dialog_id=$1 and message_id=$2`,[d.id,messageId,now()]);
  d.updated_at=now(); await upDialog(d);
  await audit('delete_message',d.id,messageId);
  return json(res,{ok:true});
}
async function apiDialogState(req,res){
  const body=req.body||{},d=await dialogFromBody(body);
  if(!d)return json(res,{ok:false,error:'Чат не найден'},404);
  const action=String(body.action||''),value=Boolean(body.value);
  if(action==='read'){
    // Read: up to the last message. Unread: the last incoming message counts as new again.
    if(!value&&!(await q(`select 1 from messages where dialog_id=$1 and side='left' limit 1`,[d.id])).rows.length)return json(res,{ok:false,error:'в этом чате нет входящих сообщений'},400);
    await q(value?`update dialogs set read_date=greatest(coalesce(read_date,0),(select coalesce(max(date_ts),0) from messages where dialog_id=$1)) where id=$1`:`update dialogs set read_date=(select coalesce(max(date_ts),1)-1 from messages where dialog_id=$1 and side='left') where id=$1`,[d.id]);
    announce('~'+d.id);
    return json(res,{ok:true});
  }
  if(!['pin','archive'].includes(action))return json(res,{ok:false,error:'Неизвестное действие'},400);
  const column=action==='pin'?'pinned':'archived';
  await q(`update dialogs set ${column}=$2 where id=$1`,[d.id,value]);
  announce('~'+d.id);
  await audit(action==='pin'?'pin_dialog':'archive_dialog',d.id,'',{value});
  return json(res,{ok:true});
}
async function apiSendMedia(req,res){
  if(!req.file)return json(res,{ok:false,error:'Файл не выбран'},400);
  const body=req.body||{},d=await dialogFromBody(body);
  if(!d)return json(res,{ok:false,error:'Чат не найден'},404);
  if(!d.business_connection_id)return json(res,{ok:false,error:'Это не Telegram Business чат'},400);
  const requested=String(body.kind||'document'),caption=String(body.caption||'').slice(0,1024);
  const config={photo:['sendPhoto','photo'],video:['sendVideo','video'],audio:['sendAudio','audio'],voice:['sendVoice','voice'],document:['sendDocument','document']}[requested]||['sendDocument','document'];
  const fields={business_connection_id:d.business_connection_id,chat_id:d.chat_id,caption};
  if(body.reply_to_message_id)fields.reply_parameters={message_id:Number(body.reply_to_message_id)};
  const file={field:config[1],buffer:req.file.buffer,fileName:req.file.originalname||`${requested}-${Date.now()}`,mimeType:req.file.mimetype};
  let result=await telegramFile(BOT_TOKEN,config[0],fields,file);
  if(!result?.ok&&requested==='voice')result=await telegramFile(BOT_TOKEN,'sendDocument',fields,{...file,field:'document'});
  if(!result?.ok)return json(res,{ok:false,error:telegramError(result)},400);
  const m={...(result.result||{}),business_connection_id:d.business_connection_id,chat:(result.result?.chat||{id:d.chat_id,type:'private'})};
  if(m.message_id){const dir=await dirOf(m);const stored=buildMsg(m,dir,d.id);await upMsg(stored);d.updated_at=now();await upDialog(d)}
  await audit('send_media',d.id,String(result.result?.message_id||''),{kind:requested,file_name:req.file.originalname||''});
  return json(res,{ok:true,message_id:result.result?.message_id||null});
}
const likePattern=v=>'%'+String(v).replace(/[\\%_]/g,'\\$&')+'%';
const messageFilters={deleted:'deleted',edited:'edited',media:"media is not null and media<>'null'::jsonb"};
async function apiSearch(req,res){
  const text=String(req.query.q||'').trim().slice(0,200);
  if(text.length<2)return json(res,{ok:true,messages:[]});
  const r=await q(`select dialog_id,message_id,side,plain,date_ts,deleted from messages where text ilike $1 or plain ilike $1 or old_text ilike $1 order by coalesce(date_ts,0) desc limit 50`,[likePattern(text)]);
  return json(res,{ok:true,messages:r.rows.map(x=>({dialog_id:x.dialog_id,message_id:x.message_id,side:x.side,plain:x.plain||'',date:Number(x.date_ts||0),deleted:!!x.deleted}))});
}
async function apiChat(req,res){
  let id=req.query.id||'';
  if(!id&&req.query.s){const r=await q('select id from dialogs where short_id=$1',[req.query.s]);id=r.rows[0]?.id||''}
  if(id){
    const d=await dialogMeta(id);if(!d)return json(res,{ok:false,error:'Чат не найден'},404);
    if(req.query.stats){
      const c=(await q(`select count(*)::int total,count(*) filter(where edited)::int edited,count(*) filter(where deleted)::int deleted,count(*) filter(where ${messageFilters.media})::int media from messages where dialog_id=$1`,[id])).rows[0];
      return json(res,{ok:true,stats:c});
    }
    if(Object.hasOwn(req.query,'since')){
      const changed=await q(`select * from messages where dialog_id=$1 and saved_at>$2 order by coalesce(date_ts,0) desc,message_id::bigint desc limit 500`,[id,Number.parseInt(req.query.since,10)||0]);
      d.messages=changed.rows.reverse().map(rowMsg);
      return json(res,{ok:true,dialog:d});
    }
    const paged=Object.hasOwn(req.query,'limit')||Object.hasOwn(req.query,'offset');
    if(paged){
      const pageSize=Math.max(50,Math.min(Number.parseInt(req.query.limit||'250',10)||250,500));
      const offset=Math.max(0,Number.parseInt(req.query.offset||'0',10)||0);
      const only=Object.hasOwn(messageFilters,req.query.only)?` and (${messageFilters[req.query.only]})`:'',text=String(req.query.q||'').trim().slice(0,200);
      const params=[id,pageSize+1,offset];if(text)params.push(likePattern(text));
      const mr=await q(`select * from messages where dialog_id=$1${only}${text?' and (text ilike $4 or plain ilike $4 or old_text ilike $4)':''} order by coalesce(date_ts,0) desc,message_id::bigint desc limit $2 offset $3`,params);
      d.has_more=mr.rows.length>pageSize;
      d.messages=mr.rows.slice(0,pageSize).reverse().map(rowMsg);
    }else{
      const mr=await q('select * from messages where dialog_id=$1 order by coalesce(date_ts,0) asc,message_id::bigint asc limit $2',[id,MAX]);
      d.messages=mr.rows.map(rowMsg);d.has_more=false;
    }
    return json(res,{ok:true,dialog:d})
  }
  // The page loads every chat once, then asks only for the ones that changed.
  let ids=null;
  if(req.query.ids){try{ids=JSON.parse(req.query.ids)}catch{}if(!Array.isArray(ids))return json(res,{ok:false,error:'Bad ids'},400);ids=ids.slice(0,100).map(String)}
  const ownerQueries=ids?Promise.resolve(null):Promise.all([
      q(`select id,user_id,user_name,user_short,user_chat_id,is_enabled,saved_at,date_ts from business_connections order by coalesce(saved_at,0) desc,coalesce(date_ts,0) desc`),
      q(`select business_connection_id,max(owner->>'id') owner_id from dialogs where business_connection_id is not null group by business_connection_id`),
      q(`select coalesce(nullif(c.user_id,''),nullif(d.owner->>'id',''),d.business_connection_id) owner_id,max(d.owner->>'name') owner_name,max(d.owner->>'short') owner_short,count(distinct d.id)::int dialog_count from dialogs d left join business_connections c on c.id=d.business_connection_id group by 1`)
  ]);
  ownerQueries.catch(()=>{});
  const r=await q(`select d.*,c.user_id connection_user_id,c.is_enabled connection_enabled,l.plain last_text,l.side last_side,l.deleted last_deleted,l.date_ts last_date,(select count(*)::int from messages m where m.dialog_id=d.id and m.side='left' and m.date_ts>coalesce(d.read_date,0)) unread,(select m.date_ts from messages m where m.dialog_id=d.id and m.side='left' order by coalesce(m.date_ts,0) desc,m.message_id desc limit 1) last_incoming from dialogs d left join business_connections c on c.id=d.business_connection_id left join lateral (select plain,side,deleted,date_ts from messages m where m.dialog_id=d.id order by coalesce(date_ts,0) desc,message_id desc limit 1) l on true${ids?' where d.id=any($1::text[])':''} order by d.pinned desc,d.updated_at desc`,ids?[ids]:[]);
  const dialogs=r.rows.map(x=>({id:x.id,short_id:x.short_id,business_connection_id:x.business_connection_id,owner_id:String(x.connection_user_id||x.owner?.id||x.business_connection_id||''),connection_enabled:x.connection_enabled===true,chat_id:x.chat_id,title:x.title,shortTitle:x.short_title,owner:x.owner||{},peer:x.peer||{},pinned:!!x.pinned,updated_at:Number(x.updated_at||0),unread:x.unread||0,lastText:x.last_text||'',lastSide:x.last_side||'',lastDeleted:!!x.last_deleted,lastDate:Number(x.last_date||0),lastIncoming:Number(x.last_incoming||0)}));
  if(ids)return json(res,{ok:true,dialogs});
  let owners=[];
  try{
    const [cr,linkRows,counts]=await ownerQueries;
    const linkedOwner=new Map(linkRows.rows.map(x=>[String(x.business_connection_id),String(x.owner_id||'')]));
    const groups=new Map();
    for(const c of cr.rows){
      const userId=String(c.user_id||linkedOwner.get(String(c.id))||''),groupId=userId||String(c.user_chat_id||c.id||'');
      if(!groupId)continue;
      const short=(c.user_short||c.user_name||('ID:'+String(c.user_id||c.user_chat_id||c.id||''))).trim();
      let o=groups.get(groupId);
      if(!o){o={id:groupId,user_id:userId,chat_id:c.user_chat_id||'',name:c.user_name||short,short,connection_ids:[],connected:false,dialog_count:0,last_connection_update:Number(c.saved_at||c.date_ts||0)};groups.set(groupId,o)}
      o.connection_ids.push(String(c.id));
      o.connected=o.connected||Boolean(c.is_enabled);
      if(Number(c.saved_at||c.date_ts||0)>o.last_connection_update){o.last_connection_update=Number(c.saved_at||c.date_ts||0);o.name=c.user_name||o.name;o.short=c.user_short||c.user_name||o.short}
    }
    for(const row of counts.rows){
      const ownerId=String(row.owner_id||'');if(!ownerId)continue;
      let o=groups.get(ownerId);
      if(!o){const fallback=row.owner_short||row.owner_name||('ID '+ownerId);o={id:ownerId,user_id:ownerId,chat_id:'',name:row.owner_name||fallback,short:row.owner_short||fallback,connection_ids:[],connected:false,dialog_count:0,last_connection_update:0};groups.set(ownerId,o)}
      o.dialog_count=Number(row.dialog_count||0);
    }
    owners=[...groups.values()].sort((a,b)=>b.dialog_count-a.dialog_count||b.last_connection_update-a.last_connection_update);
  }catch(e){console.log('owners load error',String(e))}
  return json(res,{ok:true,dialogs,owners});
}
// Telegram keeps a file path valid for at least an hour; caching it saves a request per file.
const filePaths=new Map();
async function telegramPath(fileId){
  const hit=filePaths.get(fileId);if(hit&&hit.until>now())return hit.path;
  const g=await tg('getFile',{file_id:fileId});if(!g?.ok||!g.result?.file_path)return '';
  if(filePaths.size>2000)filePaths.clear();
  filePaths.set(fileId,{path:g.result.file_path,until:now()+50*60*1000});return g.result.file_path;
}
const playableTypes=['image/jpeg','image/webp','video/mp4','video/webm','audio/ogg','audio/mpeg'];
async function fileProxy(req,res){
  const fileId=String(req.query.file_id||'');if(!fileId)return res.status(400).send('Missing file_id');
  const headers=/^bytes=\d*-\d*$/.test(req.headers.range||'')?{Range:req.headers.range}:{};
  let r;
  for(let attempt=0;attempt<2;attempt++){
    const path=await telegramPath(fileId);if(!path)return res.status(404).send('Cannot get file');
    r=await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${path}`,{headers});
    if(r.ok)break;
    filePaths.delete(fileId);await r.body?.cancel();
  }
  if(!r.ok)return res.status(r.status).send('Cannot download file');
  res.status(r.status);
  for(const name of ['content-type','content-length','content-range','accept-ranges']){const v=r.headers.get(name);if(v&&!(name==='content-length'&&r.headers.get('content-encoding')))res.set(name,v)}
  if(playableTypes.includes(req.query.type)&&/octet-stream/.test(r.headers.get('content-type')||'application/octet-stream'))res.set('Content-Type',req.query.type);
  // Files come from other people: never let one run as a page of this site.
  res.set('Content-Security-Policy',"sandbox; default-src 'none'; style-src 'unsafe-inline'");
  if(req.query.download)res.set('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(String(req.query.download).slice(0,200)).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16)));
  // A file_id always points to the same content.
  res.set('Cache-Control','private, max-age=31536000, immutable');
  if(!r.body)return res.end();
  try{await pipeline(Readable.fromWeb(r.body),res)}catch(e){if(!res.destroyed)res.destroy()}
}
async function backupData(){
  const dialogs=(await q('select * from dialogs order by updated_at desc')).rows;
  const messages=(await q('select * from messages order by dialog_id,coalesce(date_ts,0),message_id')).rows;
  const business_connections=(await q('select * from business_connections')).rows;
  const audit_events=(await q('select * from audit_events order by created_at asc')).rows;
  return {version:3,exported_at:new Date().toISOString(),dialogs,messages,business_connections,audit_events};
}
async function backup(req,res){
  res.setHeader('Content-Disposition',`attachment; filename="frodrobot-backup-${Date.now()}.json"`);
  return json(res,await backupData());
}
async function runAutoBackup(){
  if(!AUTO_BACKUP||!OWNER_ID||!DATABASE_URL)return;
  await ready;
  const state=(await q(`select value from app_state where key='last_auto_backup'`)).rows[0];
  if(state&&now()-Number(state.value||0)<24*60*60*1000)return;
  const data=await backupData(),stamp=new Date().toISOString().replace(/[:.]/g,'-');
  const buffer=gzipSync(Buffer.from(JSON.stringify(data)));
  if(buffer.length>45*1024*1024){owner('⚠️ Автоматический backup превышает 45 МБ. Скачайте его на сайте вручную.');return}
  const result=await telegramFile(BOT_TOKEN,'sendDocument',{chat_id:OWNER_ID,caption:`FrodRobot backup · ${data.dialogs.length} чатов · ${data.messages.length} сообщений`},{field:'document',buffer,fileName:`frodrobot-${stamp}.json.gz`,mimeType:'application/gzip'});
  if(!result?.ok)throw new Error(telegramError(result));
  await q(`insert into app_state(key,value,updated_at) values('last_auto_backup',$1,$2) on conflict(key) do update set value=excluded.value,updated_at=excluded.updated_at`,[String(now()),now()]);
  await audit('auto_backup','','',{dialogs:data.dialogs.length,messages:data.messages.length,bytes:buffer.length});
}
async function apiAudit(req,res){
  const rows=(await q('select * from audit_events order by created_at desc limit 300')).rows;
  return json(res,{ok:true,events:rows.map(x=>({...x,created_at:Number(x.created_at||0)}))});
}
async function restore(req,res){ const b=req.body; if(!Array.isArray(b.dialogs)||!Array.isArray(b.messages))return json(res,{ok:false,error:'Bad backup'},400); for(const d of b.dialogs){await q(`insert into dialogs(id,short_id,business_connection_id,chat_id,title,short_title,owner,peer,notified,created_at,updated_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict(id) do update set short_id=excluded.short_id,title=excluded.title,short_title=excluded.short_title,owner=excluded.owner,peer=excluded.peer,notified=excluded.notified,updated_at=excluded.updated_at`,[d.id,d.short_id,d.business_connection_id,d.chat_id,d.title,d.short_title,d.owner||{},d.peer||{},!!d.notified,d.created_at||now(),d.updated_at||now()])} for(const m of b.messages){await q(`insert into messages(dialog_id,message_id,side,from_id,author,author_full,to_id,to_name,text,plain,date_ts,time_text,edited,edit_date,old_text,deleted,media,reply,raw_type,saved_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) on conflict(dialog_id,message_id) do update set text=excluded.text,plain=excluded.plain,edited=excluded.edited,deleted=excluded.deleted,media=excluded.media,reply=excluded.reply,saved_at=excluded.saved_at`,[m.dialog_id,String(m.message_id||m.id||''),m.side,m.from_id,m.author,m.author_full,m.to_id,m.to_name||m.to,m.text,m.plain,m.date_ts||m.date,m.time_text||m.timeText,!!m.edited,m.edit_date,m.old_text,!!m.deleted,m.media||null,m.reply||null,m.raw_type,m.saved_at||now()])} return json(res,{ok:true,imported:{dialogs:b.dialogs.length,messages:b.messages.length}}) }
function importPage(req){return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font-family:system-ui;background:#0d1b24;color:white;padding:24px}.box{max-width:650px;margin:auto;background:#132634;padding:20px;border-radius:18px}button,input{font-size:16px;padding:12px;border-radius:10px;margin:8px 0}button{background:#4da3ff;border:0;color:white;font-weight:800}a{color:#9fd0ff}pre{white-space:pre-wrap;background:#0b1820;padding:12px;border-radius:12px}</style></head><body><div class="box"><h2>⬆️ Восстановить backup</h2><input type="file" id="file" accept="application/json"><br><button onclick="upload()">Восстановить</button><p><a href="/?key=${attr(req.query.key||'')}">← Назад</a></p><pre id="out"></pre></div><script>async function upload(){const f=document.getElementById('file').files[0];if(!f)return alert('Выбери файл');const data=JSON.parse(await f.text());const r=await fetch('/import?key=${attr(req.query.key||'')}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});document.getElementById('out').textContent=JSON.stringify(await r.json(),null,2)}</script></body></html>`}
function home(req){const key=encodeURIComponent(VIEWER_KEY); return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Чаты</title><style>:root{--bg:#0f1f2b;--bg2:#102331;--card:#203241;--card2:#243746;--text:#edf5fb;--muted:#9db0bf;--line:rgba(255,255,255,.10);--accent:#2d9de0;--accent2:#1b82c8}*{box-sizing:border-box}html{scroll-behavior:auto}html,body{width:100%;max-width:100%;overflow-x:hidden}body{margin:0;background:linear-gradient(180deg,#102230 0%,#0e1b25 100%);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif}.page{min-height:100vh;width:100%;max-width:760px;margin:0 auto;padding:max(16px,env(safe-area-inset-top)) 14px 24px;overflow-x:hidden}.title{font-size:32px;line-height:1.08;margin:0 0 16px;font-weight:950;letter-spacing:-.9px}.search{width:100%;height:50px;border:1px solid rgba(255,255,255,.12);outline:0;border-radius:20px;background:#243746;color:var(--text);padding:0 18px;font-size:17px;box-shadow:inset 0 1px 0 rgba(255,255,255,.03)}.search::placeholder{color:rgba(237,245,251,.58)}.tabs{display:flex;gap:8px;overflow-x:auto;overflow-y:hidden;max-width:100%;padding:12px 0 8px;margin:0;scrollbar-width:none;-webkit-overflow-scrolling:touch}.tabs::-webkit-scrollbar{display:none}.tab{flex:0 0 auto;border:0;border-radius:999px;padding:10px 16px;background:#223544;color:#e7f0f7;font-size:15px;font-weight:700;white-space:nowrap;cursor:pointer}.tab.active{background:linear-gradient(180deg,#309be0,#217fc5);color:#fff}.tabCount{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 6px;margin-left:6px;border-radius:999px;background:rgba(255,255,255,.13);font-size:11px;font-weight:950}.list{display:grid;gap:10px;padding-top:2px;min-width:0;max-width:100%;overflow:hidden}.card{display:block;width:100%;max-width:100%;min-width:0;overflow:hidden;text-decoration:none;color:inherit;background:linear-gradient(180deg,var(--card),#1d2f3e);border:1px solid var(--line);border-radius:20px;padding:13px 14px;box-shadow:0 2px 0 rgba(255,255,255,.03),0 10px 22px rgba(0,0,0,.10)}.card:active{transform:scale(.992)}.card.unread{outline:2px solid rgba(45,157,224,.28);background:linear-gradient(180deg,#22405a,#1f3344)}.name{font-size:20px;line-height:1.16;font-weight:950;letter-spacing:-.7px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.business{margin-top:8px;color:var(--muted);font-size:15px;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.meta{margin-top:6px;color:var(--muted);font-size:14px;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.last{margin-top:7px;color:#c3d2dd;font-size:15px;line-height:1.28;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.empty{color:var(--muted);text-align:center;padding:30px 12px;font-size:16px}.new{display:inline-flex;align-items:center;justify-content:center;margin-left:10px;min-width:22px;height:22px;padding:0 7px;border-radius:999px;background:#2d9de0;color:#fff;font-size:11px;font-weight:950;vertical-align:middle}.topline{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}.topline .name{min-width:0;flex:1}.mini{color:var(--muted);font-size:15px;font-weight:800;white-space:nowrap}.hiddenLinks{position:fixed;right:10px;bottom:10px;opacity:.06;display:flex;gap:6px;z-index:5}.hiddenLinks a{color:#dff4ff;background:#203241;border:1px solid var(--line);border-radius:999px;padding:7px 10px;text-decoration:none;font-size:12px}.hiddenLinks:hover{opacity:1}@media(min-width:900px){.page{max-width:760px}.title{font-size:34px}.search{height:52px;font-size:17px}.name{font-size:22px}.business,.meta{font-size:16px}}@media(max-width:520px){.page{padding-left:10px;padding-right:10px;padding-top:max(12px,env(safe-area-inset-top));max-width:100vw}.title{font-size:25px;margin-bottom:12px;letter-spacing:-.5px}.search{height:42px;font-size:14px;border-radius:15px;padding:0 13px}.tabs{gap:7px;padding:10px 0 8px}.tab{font-size:13px;padding:8px 13px}.list{gap:8px}.card{border-radius:16px;padding:11px 12px}.name{font-size:15px;letter-spacing:-.35px;line-height:1.18}.business{font-size:13px;margin-top:7px}.meta{font-size:12px;margin-top:5px}.last{font-size:13px;margin-top:6px}.mini{font-size:11px}.new{height:18px;min-width:18px;font-size:9px;padding:0 6px;margin-left:6px}.hiddenLinks{display:none}}@media(max-width:380px){.page{padding-left:9px;padding-right:9px}.title{font-size:24px}.search{height:40px;font-size:13px}.tab{font-size:12px;padding:7px 11px}.card{padding:10px 11px}.name{font-size:14px}.business,.last{font-size:12px}.meta{font-size:11px}}</style></head><body><main class="page"><h1 class="title">Чаты</h1><input id="search" class="search" placeholder="Поиск по тексту или Media ID..."><div class="tabs" id="tabs"><button class="tab active" data-filter="all">Все</button></div><section class="list" id="list"><div class="empty">Загрузка...</div></section></main><div class="hiddenLinks"><a href="/export?key=${key}">Backup</a><a href="/import?key=${key}">Import</a></div><script>const KEY=${JSON.stringify(VIEWER_KEY)},API='/api/chat?key='+encodeURIComponent(KEY);let dialogs=[],ownersData=[],lastHash='',filter='all';function esc(s){return String(s??'').replace(/[&<>"']/g,function(m){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[m]})}function ownerName(d){return (d.owner&&(d.owner.short||d.owner.name))||''}function peerName(d){return (d.peer&&(d.peer.short||d.peer.name))||''}function cleanName(s){return String(s||'').trim()}function formatTime(v){let n=Number(v||0);if(!n)return '';if(n<1000000000000)n*=1000;try{let d=new Date(n);return d.toISOString().slice(0,19).replace('T',' ')}catch(e){return ''}}function unread(d){let k='read_at:'+(d.short_id||d.id),r=Number(localStorage.getItem(k)||0);return Number(d.updated_at||0)>r}function connectedOwners(){return (ownersData||[]).filter(function(o){return o&&o.connection_id}).map(function(o){return {...o,short:cleanName(o.short||o.name||('ID:'+o.user_id)),count:dialogs.filter(function(d){return String(d.business_connection_id||'')===String(o.connection_id||'')}).length}})}function buildTabs(){const box=document.getElementById('tabs');const owners=connectedOwners();if(filter!=='all'&&!owners.some(function(o){return String(o.connection_id)===String(filter)}))filter='all';const allBtn='<button class="tab '+(filter==='all'?'active':'')+'" data-filter="all">Все <span class="tabCount">'+dialogs.length+'</span></button>';const ownerBtns=owners.map(function(o){return '<button class="tab '+(String(filter)===String(o.connection_id)?'active':'')+'" data-filter="'+esc(o.connection_id)+'">'+esc(o.short)+' <span class="tabCount">'+o.count+'</span></button>'}).join('');box.innerHTML=allBtn+ownerBtns;box.querySelectorAll('.tab').forEach(function(b){b.onclick=function(){filter=b.dataset.filter||'all';render()}})}function matchText(d,q){if(!q)return true;q=q.toLowerCase();return [d.title,d.shortTitle,d.id,d.short_id,d.chat_id,d.lastText,ownerName(d),peerName(d)].filter(Boolean).some(function(x){return String(x).toLowerCase().includes(q)})}function visibleDialogs(q){return dialogs.filter(function(d){const okOwner=(filter==='all')||String(d.business_connection_id||'')===String(filter);return okOwner&&matchText(d,q)})}function render(){const q=document.getElementById('search').value.trim().toLowerCase();buildTabs();const items=visibleDialogs(q);const list=document.getElementById('list');if(!dialogs.length){list.innerHTML='<div class="empty">Пока чатов нет</div>';return}if(!items.length){list.innerHTML='<div class="empty">Чатов не найдено</div>';return}list.innerHTML=items.map(function(d){const href=d.short_id?'/c?s='+encodeURIComponent(d.short_id)+'&key='+encodeURIComponent(KEY):'/chat?id='+encodeURIComponent(d.id)+'&key='+encodeURIComponent(KEY);const u=unread(d);const title=cleanName(d.shortTitle||d.title||peerName(d)||d.id);const business=cleanName(ownerName(d));const meta='ID: '+esc(d.chat_id||d.id||'')+(d.updated_at?' · '+esc(formatTime(d.updated_at)):'');const last=cleanName(d.lastText||'');return '<a class="card '+(u?'unread':'')+'" href="'+href+'"><div class="topline"><div class="name">'+esc(title)+(u?'<span class="new">NEW</span>':'')+'</div><div class="mini">'+esc(d.count||0)+'</div></div><div class="business">Business: '+esc(business||'—')+'</div><div class="meta">'+meta+'</div>'+(last?'<div class="last">'+esc(last)+'</div>':'')+'</a>'}).join('')}async function load(force){try{const r=await fetch(API,{cache:'no-store'});const d=await r.json();if(!d.ok){document.getElementById('list').innerHTML='<div class="empty">Ошибка загрузки</div>';return}const h=JSON.stringify({dialogs:d.dialogs||[],owners:d.owners||[]});if(!force&&h===lastHash)return;lastHash=h;dialogs=d.dialogs||[];ownersData=d.owners||[];render()}catch(e){document.getElementById('list').innerHTML='<div class="empty">Ошибка сети</div>'}}document.getElementById('search').addEventListener('input',render);load(true);setInterval(function(){if(!document.hidden)load(false)},3500)</script></body></html>`}
function chatPage(req){const id=req.query.id||'',s=req.query.s||'',key=req.query.key||'';return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>FrodRobot Chat</title><style>:root{--bg:#0b141a;--panel:#111b21;--header:#202c33;--left:#202c33;--right:#005c4b;--text:#e9edef;--muted:#8696a0;--line:rgba(255,255,255,.08);--accent:#2aabee}*{box-sizing:border-box}html{scroll-behavior:auto}body{margin:0;background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif}.bg{position:fixed;inset:0;background:radial-gradient(circle at 20% 0%,rgba(42,171,238,.11),transparent 30%),linear-gradient(135deg,rgba(255,255,255,.02),transparent);pointer-events:none}.header{position:sticky;top:0;z-index:10;background:rgba(32,44,51,.96);backdrop-filter:blur(16px);border-bottom:1px solid var(--line);padding:max(10px,env(safe-area-inset-top)) 12px 10px}.top{display:flex;align-items:center;gap:10px}.back,.ref{height:42px;border:0;border-radius:13px;background:#111b21;color:#dff4ff;font-weight:900;text-decoration:none;display:grid;place-items:center;padding:0 12px}.ref{width:42px}.avatar{width:42px;height:42px;border-radius:50%;background:#2aabee;display:grid;place-items:center;font-weight:900;color:white}.head{min-width:0;flex:1}.name{font-size:17px;font-weight:900;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.sub{font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}.search{width:100%;height:42px;margin-top:10px;border:0;outline:0;border-radius:12px;background:#111b21;color:var(--text);padding:0 14px;font-size:15px}.chat{position:relative;max-width:920px;margin:0 auto;padding:14px 10px 90px}.day{text-align:center;margin:12px 0}.day span{display:inline-block;background:rgba(32,44,51,.88);border-radius:999px;padding:6px 12px;color:#c8d3d9;font-size:12px;font-weight:800}.row{display:flex;margin:6px 0}.left{justify-content:flex-start}.right{justify-content:flex-end}.bubble{max-width:min(78%,590px);border-radius:16px;padding:8px 9px 6px;box-shadow:0 2px 7px rgba(0,0,0,.18);overflow:hidden;word-wrap:break-word;white-space:pre-wrap}.left .bubble{background:var(--left);border-top-left-radius:5px}.right .bubble{background:var(--right);border-top-right-radius:5px}.author{font-size:12px;color:#7dd3fc;margin-bottom:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.right .author{color:#a7f3d0}.text{font-size:16px;line-height:1.32}.meta{display:flex;gap:7px;justify-content:flex-end;color:rgba(233,237,239,.62);font-size:11px;margin-top:4px;align-items:center}.old{display:block;background:rgba(0,0,0,.14);border-left:3px solid rgba(255,255,255,.35);border-radius:8px;padding:5px 7px;color:rgba(233,237,239,.64);text-decoration:line-through;margin-bottom:6px}.deleted .bubble{outline:1px solid rgba(255,112,112,.30)}.deleted .text{color:rgba(233,237,239,.65);text-decoration:line-through}.reply{border-left:3px solid rgba(255,255,255,.45);background:rgba(255,255,255,.08);padding:5px 8px;border-radius:9px;margin-bottom:6px;color:rgba(233,237,239,.78);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.media{margin-top:6px;border-radius:13px;overflow:hidden;background:rgba(0,0,0,.22);border:1px solid rgba(255,255,255,.07)}.media img,.media video{display:block;width:100%;max-height:430px;object-fit:contain;background:#000}.mediaPad{padding:10px}.mid{font-size:12px;color:rgba(233,237,239,.66);margin-top:5px;user-select:text}audio{width:100%}code{background:rgba(0,0,0,.22);border-radius:6px;padding:2px 5px}mark{background:#ffe066;color:#111;border-radius:4px;padding:0 2px}.empty{color:var(--muted);text-align:center;padding:30px}</style></head><body><div class="bg"></div><div class="header"><div class="top"><a class="back" href="/?key=${attr(key)}">‹ Чаты</a><div class="avatar" id="ava">?</div><div class="head"><div class="name" id="title">Загрузка...</div><div class="sub" id="sub">ID: ${esc(id||s)}</div></div><button class="ref" onclick="load(true)">↻</button></div><input id="search" class="search" placeholder="Поиск по тексту или Media ID..."></div><main id="chat" class="chat"><div class="day"><span>Загрузка...</span></div></main><script>const DIALOG_ID=${JSON.stringify(id)},SHORT_ID=${JSON.stringify(s)},KEY=${JSON.stringify(key)},API=SHORT_ID?'/api/chat?s='+encodeURIComponent(SHORT_ID)+'&key='+encodeURIComponent(KEY):'/api/chat?id='+encodeURIComponent(DIALOG_ID)+'&key='+encodeURIComponent(KEY);let lastHash='',dialog=null;function esc(s){return String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[m]))}function initials(s){s=String(s||'?').trim();return s.split(/\s+/).slice(0,2).map(x=>x[0]||'').join('').toUpperCase()||'?'}function fileUrl(id){return '/file?file_id='+encodeURIComponent(id)+'&key='+encodeURIComponent(KEY)}function hilite(s,q){s=esc(s);if(!q)return s;const low=s.toLowerCase(),qq=q.toLowerCase(),i=low.indexOf(qq);return i<0?s:s.slice(0,i)+'<mark>'+s.slice(i,i+q.length)+'</mark>'+s.slice(i+q.length)}function mediaHtml(m){if(!m||!m.media||!m.media.file_id)return '';const a=m.media,u=fileUrl(a.file_id),id=m.message_id||m.id||'',mid='<div class="mid">Media ID: <code>'+esc(id)+'</code> · /get '+esc(id)+'</div>';if(a.type==='photo')return '<div class="media"><img src="'+u+'" loading="lazy" decoding="async"></div>'+mid;if(a.type==='video'||a.type==='video_note'||a.type==='animation')return '<div class="media"><video src="'+u+'" controls playsinline preload="metadata"></video></div>'+mid;if(a.type==='voice'||a.type==='audio')return '<div class="media mediaPad"><audio src="'+u+'" controls preload="metadata"></audio><div class="mid">Если браузер не играет — используй /get '+esc(id)+'</div></div>'+mid;const name=a.file_name||a.label||'Медиа';return '<div class="media mediaPad"><b>📎 '+esc(name)+'</b><br><span class="mid">Получить в Telegram: <code>/get '+esc(id)+'</code></span></div>'+mid}function match(m,q){if(!q)return true;q=q.toLowerCase();return [m.text,m.plain,m.author,m.author_full,m.id,m.message_id,m.media&&m.media.file_name,m.media&&m.media.label].filter(Boolean).some(x=>String(x).toLowerCase().includes(q))}function keyOf(d){return JSON.stringify((d.messages||[]).map(m=>[m.id,m.message_id,m.text,m.plain,m.edited,m.deleted,m.old_text,m.media&&m.media.file_id,m.saved_at]))}function render(){const root=document.getElementById('chat'),q=document.getElementById('search').value.trim();if(!dialog){root.innerHTML='<div class="empty">Нет данных</div>';return}const title=dialog.shortTitle||dialog.title||'Диалог';document.getElementById('title').textContent=title;document.getElementById('ava').textContent=initials(title);document.getElementById('sub').textContent='Business: '+((dialog.owner&&dialog.owner.short)||'')+' · Chat ID: '+(dialog.chat_id||'')+' · сообщений: '+((dialog.messages||[]).length);const ms=(dialog.messages||[]).filter(m=>match(m,q));let html='<div class="day"><span>Сообщения</span></div>';for(const m of ms){const side=m.side==='right'?'right':'left',cls='row '+side+(m.deleted?' deleted':'');let cont='';if(m.reply)cont+='<div class="reply">'+esc(m.reply.author||'')+': '+esc(m.reply.text||'')+'</div>';if(m.edited&&m.old_text&&m.old_text!==m.text)cont+='<span class="old">'+esc(m.old_text)+'</span>';cont+='<div class="text">'+hilite(m.text||m.plain||'',q)+'</div>'+mediaHtml(m);html+='<div class="'+cls+'"><div class="bubble"><div class="author">'+esc(m.author||'unknown')+'</div>'+cont+'<div class="meta"><span>ID:'+esc(m.id||m.message_id||'')+'</span><span>'+esc(m.timeText||'')+'</span>'+(m.edited?'<span>изменено</span>':'')+(m.deleted?'<span>удалено</span>':'')+'</div></div></div>'}root.innerHTML=html}function nearBottom(){const e=document.scrollingElement;return e.scrollHeight-window.scrollY-window.innerHeight<180}async function load(force=false){try{if(document.hidden&&!force)return;const wasBottom=nearBottom();const r=await fetch(API,{cache:'no-store'});const d=await r.json();if(!d.ok){document.getElementById('chat').innerHTML='<div class="empty">Ошибка загрузки</div>';return}const h=keyOf(d.dialog||{});if(!force&&h===lastHash)return;lastHash=h;dialog=d.dialog;if(dialog)localStorage.setItem('read_at:'+(dialog.short_id||DIALOG_ID||SHORT_ID||dialog.id||''),String(dialog.updated_at||Date.now()));render();if(wasBottom&&!document.getElementById('search').value.trim())requestAnimationFrame(()=>scrollTo(0,document.body.scrollHeight))}catch(e){document.getElementById('chat').innerHTML='<div class="empty">Ошибка сети</div>'}}document.getElementById('search').addEventListener('input',render);load(true);setInterval(()=>load(false),2500)</script></body></html>`}
function homePage(req){
  return home(req)
    .replace('</style>',`.fontTools{display:flex;gap:7px;align-items:center}.fontBtn{border:0;border-radius:11px;background:#243746;color:#edf5fb;height:38px;min-width:42px;font-size:18px;font-weight:900}.homeTop{display:flex;align-items:center;justify-content:space-between;gap:12px}.homeTop .title{margin:0}.title{font-size:calc(32px * var(--font-scale,1))}.name{font-size:calc(20px * var(--font-scale,1))}.business,.last{font-size:calc(15px * var(--font-scale,1))}.meta,.tab{font-size:calc(14px * var(--font-scale,1))}@media(max-width:520px){.title{font-size:calc(25px * var(--font-scale,1))}.name{font-size:calc(15px * var(--font-scale,1))}.business,.last{font-size:calc(13px * var(--font-scale,1))}.meta,.tab{font-size:calc(12px * var(--font-scale,1))}}</style>`)
    .replace('<h1 class="title">Чаты</h1>','<div class="homeTop"><h1 class="title">Чаты</h1><div class="fontTools"><button class="fontBtn" id="fontDown" aria-label="Уменьшить текст">A−</button><button class="fontBtn" id="fontUp" aria-label="Увеличить текст">A+</button></div></div>')
    .replace('</body>',`<script>(function(){let scale=Math.max(.5,Math.min(1.5,Number(localStorage.getItem('frod_font_scale')||1)));function apply(){document.documentElement.style.setProperty('--font-scale',String(scale));localStorage.setItem('frod_font_scale',String(scale))}document.getElementById('fontDown').onclick=function(){scale=Math.max(.8,+(scale-.1).toFixed(1));apply()};document.getElementById('fontUp').onclick=function(){scale=Math.min(1.4,+(scale+.1).toFixed(1));apply()};apply()})()</script></body>`);
}

function homePageV3(req){
  const key=req.query.key||'';
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#090b10"><title>FrodRobot — Web Inbox</title><style>
:root{color-scheme:dark;--bg:#090b10;--panel:#11151e;--panel2:#181e2a;--line:rgba(255,255,255,.08);--text:#f7f8fc;--muted:#9ca6b8;--purple:#a78bfa;--mint:#4adea2;--amber:#ffc857;--red:#ff7188;--scale:1}*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}html,body{margin:0;min-height:100%;background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"Inter","Segoe UI",Roboto,Arial,sans-serif}body{min-height:var(--tg-viewport-stable-height,100dvh);background:radial-gradient(ellipse at 5% 0%,rgba(124,58,237,.16),transparent 32%),radial-gradient(ellipse at 100% 8%,rgba(34,211,168,.11),transparent 26%),var(--bg);font-size:calc(15px * var(--scale))}.app{width:min(100%,720px);min-height:100dvh;margin:0 auto;padding:max(16px,env(safe-area-inset-top)) 14px calc(102px + env(safe-area-inset-bottom))}.view{display:none;animation:appear .2s ease}.view.active{display:block}@keyframes appear{from{opacity:.6;transform:translateY(5px)}to{opacity:1;transform:translateY(0)}}.brand{display:flex;align-items:center;gap:8px;color:#c4b5fd;font-size:11px;font-weight:900;letter-spacing:1.6px;text-transform:uppercase}.brandMark{width:9px;height:9px;border-radius:50%;background:linear-gradient(135deg,var(--purple),var(--mint));box-shadow:0 0 15px #a78bfa}.heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:8px 0 14px}.heading h1{margin:0;font-size:calc(29px * var(--scale));line-height:1.05;letter-spacing:-.8px}.subhead{margin:5px 0 0;color:var(--muted);font-size:calc(12px * var(--scale))}.accountPick{flex:0 0 auto;border:1px solid rgba(167,139,250,.27);border-radius:14px;background:linear-gradient(135deg,rgba(167,139,250,.15),rgba(74,222,162,.07));color:#e4ddff;padding:10px 11px;font-size:calc(12px * var(--scale));font-weight:850}.accountPick span{color:var(--mint);margin-left:3px}.stats{display:grid;grid-template-columns:1fr 1fr;gap:9px;margin:14px 0}.stat{background:linear-gradient(145deg,rgba(167,139,250,.13),rgba(24,30,42,.93) 55%);border:1px solid rgba(167,139,250,.14);border-radius:16px;padding:11px 13px}.stat:nth-child(2){background:linear-gradient(145deg,rgba(74,222,162,.11),rgba(24,30,42,.94) 55%);border-color:rgba(74,222,162,.13)}.stat strong{display:block;font-size:calc(22px * var(--scale));line-height:1.1}.stat span{display:block;margin-top:4px;color:var(--muted);font-size:calc(11px * var(--scale))}.searchBox{height:47px;display:flex;align-items:center;gap:9px;padding:0 13px;border-radius:15px;background:#171c27;border:1px solid var(--line);margin:12px 0}.searchIcon{color:#aeb8c9;font-size:19px}.searchBox input{flex:1;min-width:0;border:0;outline:0;background:transparent;color:var(--text);font:inherit;font-size:calc(14px * var(--scale))}.searchBox input::placeholder{color:#778196}.filters{display:flex;gap:7px;overflow-x:auto;padding:0 0 11px;scrollbar-width:none}.filters::-webkit-scrollbar{display:none}.filter{flex:0 0 auto;border:1px solid var(--line);border-radius:999px;padding:8px 13px;background:#151a24;color:#b4bdcd;font-size:calc(12px * var(--scale));font-weight:800}.filter.active{color:#100d18;background:linear-gradient(100deg,#c4b5fd,#8bdbbe);border-color:transparent}.chatList{background:rgba(17,21,30,.8);border:1px solid var(--line);border-radius:21px;overflow:visible}.chatRow{position:relative;display:flex;align-items:center;gap:11px;min-height:77px;padding:10px 11px;border-bottom:1px solid rgba(255,255,255,.055)}.chatRow:last-child{border-bottom:0}.avatar{width:48px;height:48px;flex:0 0 48px;display:grid;place-items:center;border-radius:16px;background:linear-gradient(145deg,color-mix(in srgb,var(--avatar) 88%,white),var(--avatar));color:#10131b;font-size:calc(15px * var(--scale));font-weight:950;box-shadow:inset 0 1px rgba(255,255,255,.42)}.chatLink{flex:1;min-width:0;color:inherit;text-decoration:none}.chatTop{display:flex;align-items:center;gap:8px}.chatName{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:calc(15px * var(--scale));font-weight:850}.chatTime{flex:0 0 auto;color:#8993a5;font-size:calc(10px * var(--scale))}.preview{margin-top:4px;color:#b4bdcb;font-size:calc(12px * var(--scale));white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.chatMeta{display:flex;align-items:center;gap:5px;margin-top:4px;color:#8792a4;font-size:calc(10px * var(--scale));white-space:nowrap;overflow:hidden}.connectionDot{width:6px;height:6px;flex:0 0 6px;border-radius:50%;background:var(--red)}.connectionDot.on{background:var(--mint);box-shadow:0 0 8px rgba(74,222,162,.4)}.unreadBadge{min-width:20px;height:20px;display:grid;place-items:center;padding:0 6px;border-radius:999px;background:var(--mint);color:#07150f;font-size:10px;font-weight:950}.pinMark{color:var(--amber);font-size:12px}.rowMenu{position:relative;flex:0 0 30px}.more{width:30px;height:34px;border:0;border-radius:10px;background:transparent;color:#a9b2c2;font-size:19px}.popup{display:none;position:absolute;right:0;top:34px;z-index:10;width:130px;padding:5px;border-radius:12px;border:1px solid var(--line);background:#202634;box-shadow:0 15px 35px #000b}.popup.show{display:grid}.small{border:0;background:transparent;text-align:left;color:var(--text);padding:10px;border-radius:8px;font-weight:800}.small:active{background:#ffffff12}.empty{padding:36px 15px;text-align:center;color:var(--muted);font-size:calc(13px * var(--scale))}.screenTitle{margin:8px 0 4px;font-size:calc(29px * var(--scale));letter-spacing:-.8px}.screenDescription{margin:0 0 16px;color:var(--muted);font-size:calc(13px * var(--scale))}.accountSummary{display:flex;gap:8px;margin:15px 0}.summaryPill{flex:1;border:1px solid var(--line);border-radius:14px;background:#151a24;padding:11px}.summaryPill strong{display:block;font-size:calc(18px * var(--scale))}.summaryPill span{color:var(--muted);font-size:calc(11px * var(--scale))}.accountCards{display:grid;gap:9px}.accountCard{display:flex;align-items:center;gap:11px;width:100%;padding:13px;border:1px solid var(--line);border-radius:17px;background:linear-gradient(120deg,rgba(167,139,250,.09),rgba(22,27,38,.95) 50%,rgba(74,222,162,.045));color:var(--text);text-align:left}.accountCard .avatar{width:46px;height:46px;flex-basis:46px;border-radius:15px}.accountInfo{flex:1;min-width:0}.accountName{font-weight:850;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.accountId{margin-top:4px;color:var(--muted);font-size:calc(11px * var(--scale))}.accountRight{text-align:right}.accountCount{font-size:calc(14px * var(--scale));font-weight:900}.statusLabel{display:block;margin-top:5px;font-size:calc(10px * var(--scale));font-weight:850}.statusLabel.on{color:var(--mint)}.statusLabel.off{color:var(--red)}.settingsCard{border:1px solid var(--line);border-radius:18px;background:#151a24;padding:15px;margin:11px 0}.settingLabel{color:#dce2ec;font-weight:850}.settingHint{margin-top:5px;color:var(--muted);font-size:calc(12px * var(--scale))}.fontControl{display:flex;align-items:center;gap:10px;margin-top:13px}.fontButton{width:48px;height:44px;border:1px solid rgba(167,139,250,.26);border-radius:13px;background:#282238;color:#ddd2ff;font-weight:950;font-size:18px}.fontValue{flex:1;text-align:center;color:var(--muted);font-size:calc(12px * var(--scale))}.utilityLinks{display:flex;gap:9px}.utilityLinks a{flex:1;text-align:center;text-decoration:none;color:#d8ceff;border:1px solid rgba(167,139,250,.18);background:rgba(167,139,250,.08);border-radius:12px;padding:11px 8px;font-size:calc(12px * var(--scale));font-weight:800}.bottomNav{position:fixed;z-index:30;left:50%;bottom:max(9px,env(safe-area-inset-bottom));transform:translateX(-50%);width:min(510px,calc(100% - 26px));display:grid;grid-template-columns:repeat(3,1fr);gap:5px;padding:6px;border-radius:21px;border:1px solid rgba(255,255,255,.12);background:rgba(21,25,34,.94);backdrop-filter:blur(24px);box-shadow:0 15px 45px #0009}.navButton{min-height:56px;border:0;border-radius:16px;background:transparent;color:#909aaa;font-size:calc(10px * var(--scale));font-weight:800;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px}.navIcon{font-size:19px;line-height:1}.navButton.active{color:#e9e1ff;background:linear-gradient(145deg,rgba(167,139,250,.2),rgba(74,222,162,.1))}.navButton.active .navIcon{color:var(--purple)}.sheetBackdrop{position:fixed;inset:0;z-index:50;display:none;align-items:flex-end;background:#0009;backdrop-filter:blur(5px)}.sheetBackdrop.show{display:flex}.sheet{width:min(100%,600px);max-height:min(78dvh,680px);overflow:auto;margin:0 auto;padding:13px 15px calc(18px + env(safe-area-inset-bottom));border-radius:24px 24px 0 0;border:1px solid #ffffff1a;background:#171c27;animation:slideUp .22s ease}@keyframes slideUp{from{transform:translateY(30px);opacity:.6}to{transform:translateY(0);opacity:1}}.sheetHandle{width:38px;height:4px;border-radius:4px;background:#596174;margin:0 auto 13px}.sheetHeading{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px}.sheetHeading strong{font-size:calc(17px * var(--scale))}.sheetClose{border:0;color:#aab3c2;background:#252b38;border-radius:50%;width:34px;height:34px;font-size:18px}.pickerOption{width:100%;display:flex;align-items:center;gap:10px;padding:12px 8px;border:0;border-bottom:1px solid var(--line);color:var(--text);background:transparent;text-align:left}.pickerOption:last-child{border-bottom:0}.pickerOption.selected{color:#d7caff}.pickerName{flex:1;font-weight:800}.pickerCount{color:var(--muted);font-size:calc(11px * var(--scale))}@media(min-width:720px){.app{padding-top:27px}.heading h1,.screenTitle{font-size:32px}.chatList{border-radius:22px}.chatRow:hover{background:#ffffff06}.bottomNav{bottom:16px}}@media(max-width:390px){.app{padding-left:10px;padding-right:10px}.heading h1{font-size:calc(25px * var(--scale))}.accountPick{padding:9px;font-size:calc(11px * var(--scale))}.avatar{width:44px;height:44px;flex-basis:44px}.chatRow{gap:9px;padding:9px 8px}.chatName{font-size:calc(14px * var(--scale))}.chatTime{font-size:calc(9px * var(--scale))}.preview{font-size:calc(11px * var(--scale))}}
</style><script src="https://telegram.org/js/telegram-web-app.js"></script></head><body><main class="app"><section id="viewChats" class="view active"><div class="brand"><span class="brandMark"></span>FrodRobot · Web Inbox</div><div class="heading"><div><h1>Переписки</h1><p class="subhead">Все диалоги в одном месте</p></div><button id="accountPick" class="accountPick">Все аккаунты <span id="accountArrow">⌄</span></button></div><div class="stats"><div class="stat"><strong id="totalChats">0</strong><span>всего чатов</span></div><div class="stat"><strong id="newChats">0</strong><span>непрочитанных</span></div></div><label class="searchBox"><span class="searchIcon">⌕</span><input id="search" placeholder="Имя, сообщение или ID" autocomplete="off"><span style="color:#788398">⌘K</span></label><div class="filters" id="filters"></div><section class="chatList" id="chatList"><div class="empty">Загружаю чаты…</div></section></section><section id="viewAccounts" class="view"><div class="brand"><span class="brandMark"></span>Управление</div><h1 class="screenTitle">Аккаунты</h1><p class="screenDescription">Подключения Telegram Business и связанные с ними чаты.</p><div class="accountSummary"><div class="summaryPill"><strong id="accountTotal">0</strong><span>аккаунтов</span></div><div class="summaryPill"><strong id="connectedTotal">0</strong><span>бот подключён</span></div></div><section class="accountCards" id="accountCards"><div class="empty">Загружаю аккаунты…</div></section></section><section id="viewSettings" class="view"><div class="brand"><span class="brandMark"></span>FrodRobot</div><h1 class="screenTitle">Настройки</h1><p class="screenDescription">Настрой интерфейс под себя.</p><div class="settingsCard"><div class="settingLabel">Размер текста</div><div class="settingHint">Изменение применяется ко всему интерфейсу и сохраняется на этом устройстве.</div><div class="fontControl"><button id="fontDown" class="fontButton" aria-label="Уменьшить шрифт">A−</button><div id="fontValue" class="fontValue">100%</div><button id="fontUp" class="fontButton" aria-label="Увеличить шрифт">A+</button></div></div><div class="settingsCard"><div class="settingLabel">Резервная копия</div><div class="settingHint">Скачай копию переписок или восстанови сохранённую.</div><div class="utilityLinks" style="margin-top:12px"><a href="/export?key=${attr(key)}">Скачать</a><a href="/import?key=${attr(key)}">Восстановить</a></div></div></section></main><nav class="bottomNav" aria-label="Основная навигация"><button class="navButton active" data-view="chats"><span class="navIcon">▤</span><span>Чаты</span></button><button class="navButton" data-view="accounts"><span class="navIcon">◉</span><span>Аккаунты</span></button><button class="navButton" data-view="settings"><span class="navIcon">⚙</span><span>Настройки</span></button></nav><div id="picker" class="sheetBackdrop"><section class="sheet"><div class="sheetHandle"></div><div class="sheetHeading"><strong>Показать чаты</strong><button id="pickerClose" class="sheetClose" aria-label="Закрыть">×</button></div><div id="pickerOptions"></div></section></div><script>
const KEY=${JSON.stringify(key)},API='/api/chat?key='+encodeURIComponent(KEY);let dialogs=[],owners=[],filter='all',selectedOwner='',view='chats',scale=Math.max(.85,Math.min(1.35,Number(localStorage.getItem('frod_font_scale')||1)));const $=id=>document.getElementById(id);function esc(v){return String(v??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[m]))}function initials(v){return String(v||'?').trim().split(/\s+/).slice(0,2).map(x=>x[0]||'').join('').toUpperCase()||'?'}function applyFont(){document.documentElement.style.setProperty('--scale',scale);localStorage.setItem('frod_font_scale',String(scale));$('fontValue').textContent=Math.round(scale*100)+'%'}function isUnread(d){return Number(d.updated_at||0)>Number(localStorage.getItem('read_at:'+(d.short_id||d.id))||0)}function accountFor(d){return owners.find(o=>String(o.id)===String(d.owner_id))}function setView(next){view=next;document.querySelectorAll('.view').forEach(x=>x.classList.toggle('active',x.id==='view'+next[0].toUpperCase()+next.slice(1)));document.querySelectorAll('.navButton').forEach(x=>x.classList.toggle('active',x.dataset.view===next));if(next==='accounts')renderAccounts()}function ownerLabel(){if(!selectedOwner)return 'Все аккаунты';const o=owners.find(x=>String(x.id)===selectedOwner);return o?(o.short||o.name||'Аккаунт'):'Все аккаунты'}function renderFilters(){const defs=[['all','Все'],['unread','Новые'],['pinned','Закреплённые']];$('filters').innerHTML=defs.map(x=>'<button class="filter '+(filter===x[0]?'active':'')+'" data-filter="'+x[0]+'">'+x[1]+'</button>').join('');$('filters').querySelectorAll('.filter').forEach(b=>b.onclick=()=>{filter=b.dataset.filter;renderChats()})}function visibleChats(){const q=$('search').value.trim().toLowerCase();return dialogs.filter(d=>{const account=accountFor(d);const accountMatch=!selectedOwner||String(d.owner_id)===selectedOwner;const typeMatch=filter==='unread'?isUnread(d):filter==='pinned'?d.pinned:true;const hay=[d.title,d.shortTitle,d.chat_id,d.lastText,d.owner&&d.owner.short,d.peer&&d.peer.short].filter(Boolean).join(' ').toLowerCase();return accountMatch&&typeMatch&&(!q||hay.includes(q))})}function avatarColor(v){let n=0;for(const c of String(v||''))n=(n*31+c.charCodeAt(0))>>>0;return ['#c4a7ff','#82e6bc','#ffca75','#ff8ea8','#78c8ff','#e5a7ff'][n%6]}function timeLabel(value){let n=Number(value||0);if(!n)return '';if(n<1e12)n*=1000;const d=new Date(n),today=new Date();if(d.toDateString()===today.toDateString())return d.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});return d.toLocaleDateString('ru-RU',{day:'numeric',month:'short'})}function renderChats(){renderFilters();$('accountPick').innerHTML=esc(ownerLabel())+' <span id="accountArrow">⌄</span>';$('totalChats').textContent=dialogs.length;$('newChats').textContent=dialogs.filter(isUnread).length;const list=$('chatList'),items=visibleChats();if(!items.length){list.innerHTML='<div class="empty">'+(dialogs.length?'Подходящих чатов нет':'Пока чатов нет')+'</div>';return}list.innerHTML=items.map(d=>{const account=accountFor(d),url=(d.short_id?'/c?s='+encodeURIComponent(d.short_id):'/chat?id='+encodeURIComponent(d.id))+'&key='+encodeURIComponent(KEY),u=isUnread(d),who=account?(account.short||account.name||'Business'):'Business',connected=account?account.connected:d.connection_enabled;return '<article class="chatRow"><div class="avatar" style="--avatar:'+avatarColor(d.owner_id||d.chat_id)+'">'+esc(initials(d.shortTitle||d.title||d.chat_id))+'</div><a class="chatLink" href="'+url+'"><div class="chatTop"><span class="chatName">'+esc(d.shortTitle||d.title||d.chat_id||'Диалог')+'</span><span class="chatTime">'+esc(timeLabel(d.updated_at))+'</span></div><div class="preview">'+esc(d.lastText||'Нет сообщений')+'</div><div class="chatMeta"><i class="connectionDot '+(connected?'on':'')+'"></i><span>'+esc(who)+'</span><span>·</span><span>ID '+esc(d.chat_id||'')+'</span></div></a><div class="sideBadge">'+(d.pinned?'<span class="pinMark">◆</span>':'')+(u?'<span class="unreadBadge">●</span>':'')+'</div><div class="rowMenu"><button class="more" aria-label="Действия">···</button><div class="popup"><button class="small" data-pin="'+esc(d.id)+'" data-value="'+(!d.pinned)+'">'+(d.pinned?'Открепить':'Закрепить')+'</button></div></div></article>'}).join('');list.querySelectorAll('.rowMenu').forEach(menu=>{menu.querySelector('.more').onclick=e=>{e.stopPropagation();document.querySelectorAll('.popup.show').forEach(p=>p!==menu.querySelector('.popup')&&p.classList.remove('show'));menu.querySelector('.popup').classList.toggle('show')};menu.querySelector('[data-pin]').onclick=async e=>{e.stopPropagation();const b=e.currentTarget;await fetch('/api/chat/dialog?key='+encodeURIComponent(KEY),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:b.dataset.pin,action:'pin',value:b.dataset.value==='true'})});menu.querySelector('.popup').classList.remove('show');await load()}})}function renderAccounts(){const box=$('accountCards');$('accountTotal').textContent=owners.length;$('connectedTotal').textContent=owners.filter(o=>o.connected).length;if(!owners.length){box.innerHTML='<div class="empty">Подключений пока нет</div>';return}box.innerHTML=owners.map((o,i)=>'<button class="accountCard" data-owner="'+esc(o.id)+'"><span class="avatar" style="--avatar:'+avatarColor(o.id)+'">'+esc(initials(o.name||o.short||o.id))+'</span><span class="accountInfo"><span class="accountName">'+esc(o.name||o.short||'Business-аккаунт')+'</span><span class="accountId">'+(o.user_id?'Telegram ID '+esc(o.user_id):'Business Connection')+'</span></span><span class="accountRight"><span class="accountCount">'+esc(o.dialog_count||0)+' чатов</span><span class="statusLabel '+(o.connected?'on':'off')+'">● '+(o.connected?'Бот подключён':'Бот отключён')+'</span></span></button>').join('');box.querySelectorAll('.accountCard').forEach(b=>b.onclick=()=>{selectedOwner=b.dataset.owner;filter='all';$('accountPick').innerHTML=esc(ownerLabel())+' <span>⌄</span>';setView('chats');renderChats()})}function renderPicker(){const opts=[{id:'',name:'Все аккаунты',dialog_count:dialogs.length,connected:true},...owners];$('pickerOptions').innerHTML=opts.map(o=>'<button class="pickerOption '+((o.id&&String(o.id)===selectedOwner)||(!o.id&&!selectedOwner)?'selected':'')+'" data-owner="'+esc(o.id||'')+'"><i class="connectionDot '+(o.connected?'on':'')+'"></i><span class="pickerName">'+esc(o.name||o.short||'Все аккаунты')+'</span><span class="pickerCount">'+esc(o.dialog_count||0)+' чатов</span></button>').join('');$('pickerOptions').querySelectorAll('.pickerOption').forEach(b=>b.onclick=()=>{selectedOwner=b.dataset.owner;closePicker();renderChats()})}function openPicker(){renderPicker();$('picker').classList.add('show')}function closePicker(){$('picker').classList.remove('show')}async function load(){try{const r=await fetch(API,{cache:'no-store'}),j=await r.json();if(!j.ok)throw new Error(j.error||'Не удалось загрузить чаты');dialogs=j.dialogs||[];owners=j.owners||[];if(selectedOwner&&!owners.some(o=>String(o.id)===selectedOwner))selectedOwner='';renderChats();if(view==='accounts')renderAccounts()}catch(e){$('chatList').innerHTML='<div class="empty">Не удалось загрузить данные. Проверь подключение к серверу.</div>'}}$('search').oninput=renderChats;$('accountPick').onclick=openPicker;$('pickerClose').onclick=closePicker;$('picker').onclick=e=>{if(e.target===$('picker'))closePicker()};document.querySelectorAll('.navButton').forEach(b=>b.onclick=()=>setView(b.dataset.view));document.querySelectorAll('.navButton').forEach(b=>b.onclick=()=>setView(b.dataset.view));$('fontDown').onclick=()=>{scale=Math.max(.85,+(scale-.1).toFixed(2));applyFont()};$('fontUp').onclick=()=>{scale=Math.min(1.35,+(scale+.1).toFixed(2));applyFont()};document.onclick=e=>{if(!e.target.closest('.rowMenu'))document.querySelectorAll('.popup.show').forEach(p=>p.classList.remove('show'))};document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();$('search').focus()}if(e.key==='Escape')closePicker()});if(window.Telegram&&window.Telegram.WebApp){const webApp=window.Telegram.WebApp;webApp.ready();webApp.expand();try{webApp.setHeaderColor('#090b10');webApp.setBackgroundColor('#090b10')}catch(e){}}applyFont();renderChats();load();setInterval(()=>{if(!document.hidden)load()},5000);
</script></body></html>`;
}

function auditPage(req){
  const key=req.query.key||'';
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Журнал</title><style>body{margin:0;background:#0d1820;color:#edf5fa;font-family:system-ui;padding:18px}.wrap{max-width:780px;margin:auto}a{color:#9fdcff}.event{background:#1b2d38;border:1px solid #ffffff18;border-radius:14px;padding:11px;margin:8px 0}.action{font-weight:850}.meta{color:#96aab7;font-size:12px;margin-top:4px;word-break:break-all}pre{white-space:pre-wrap;margin:7px 0 0;font-size:12px;color:#cbd7de}</style></head><body><main class="wrap"><a href="/?key=${attr(key)}">← Чаты</a><h1>Журнал действий</h1><div id="list">Загрузка…</div></main><script>const names={send_message:'Отправлено сообщение',edit_message:'Изменено сообщение',delete_message:'Удалено сообщение',send_media:'Отправлен файл',pin_dialog:'Изменено закрепление',archive_dialog:'Изменён архив',merge_duplicates:'Объединены дубликаты',auto_backup:'Создан автоматический backup'};fetch('/api/audit?key='+encodeURIComponent(${JSON.stringify(key)}),{cache:'no-store'}).then(r=>r.json()).then(j=>{document.getElementById('list').innerHTML=(j.events||[]).map(e=>'<div class="event"><div class="action">'+(names[e.action]||e.action)+'</div><div class="meta">'+new Date(Number(e.created_at)).toLocaleString()+' · chat '+(e.dialog_id||'—')+(e.message_id?' · message '+e.message_id:'')+'</div>'+(e.details?'<pre>'+JSON.stringify(e.details,null,2).replace(/[&<>]/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[m]))+'</pre>':'')+'</div>').join('')||'Записей пока нет'})</script></body></html>`;
}

function info(req){return `<body style="font-family:system-ui;background:#0d1b24;color:white;padding:24px"><div style="max-width:760px;margin:auto;background:#132634;padding:20px;border-radius:18px"><h2>FrodRobot работает ✅</h2><p>Сервер запущен.</p><p style="opacity:.75">Для просмотра чатов нужен секретный ключ.</p></div></body>`}
function blocked(){return '<body style="font-family:system-ui;background:#101820;color:white;padding:30px"><h2>403 Forbidden</h2><p>Неверный key.</p></body>'}
// Express 4 does not catch rejected async handlers; forward them to the error
// middleware so a failed request cannot terminate the process.
const safe=handler=>async(req,res,next)=>{try{await handler(req,res,next)}catch(e){next(e)}};
app.use('/assets',express.static(fileURLToPath(new URL('./public',import.meta.url)),{immutable:true,maxAge:'365d',index:false}));
app.get('/health',(req,res)=>res.set('Cache-Control','no-store').send('ok'));
app.get('/',(req,res)=> okKey(req)?html(res,appPage(req)):html(res,info(req)) );
app.get('/chat',(req,res)=> okKey(req)?html(res,appPage(req)):html(res,blocked(),403));
app.get('/c',(req,res)=> okKey(req)?html(res,appPage(req)):html(res,blocked(),403));
app.get('/audit',(req,res)=> okKey(req)?html(res,auditPage(req)):html(res,blocked(),403));
app.get('/api/chat',safe((req,res)=> okKey(req)?apiChat(req,res):json(res,{ok:false,error:'Forbidden'},403)));
app.get('/api/events',(req,res)=> okKey(req)?openEvents(req,res):json(res,{ok:false,error:'Forbidden'},403));
app.get('/api/search',safe((req,res)=> okKey(req)?apiSearch(req,res):json(res,{ok:false,error:'Forbidden'},403)));
app.post('/api/chat/send',safe((req,res)=> okKey(req)?apiSendMessage(req,res):json(res,{ok:false,error:'Forbidden'},403)));
app.post('/api/chat/edit',safe((req,res)=> okKey(req)?apiEditMessage(req,res):json(res,{ok:false,error:'Forbidden'},403)));
app.post('/api/chat/delete',safe((req,res)=> okKey(req)?apiDeleteMessage(req,res):json(res,{ok:false,error:'Forbidden'},403)));
app.post('/api/chat/media',upload.single('file'),safe((req,res)=> okKey(req)?apiSendMedia(req,res):json(res,{ok:false,error:'Forbidden'},403)));
app.post('/api/chat/dialog',safe((req,res)=> okKey(req)?apiDialogState(req,res):json(res,{ok:false,error:'Forbidden'},403)));
app.get('/api/audit',safe((req,res)=> okKey(req)?apiAudit(req,res):json(res,{ok:false,error:'Forbidden'},403)));
app.get('/file',safe((req,res)=> okKey(req)?fileProxy(req,res):res.status(403).send('Forbidden')));
app.get('/export',safe((req,res)=> okKey(req)?backup(req,res):json(res,{ok:false,error:'Forbidden'},403)));
app.get('/import',safe((req,res)=> okKey(req)?html(res,importPage(req)):html(res,blocked(),403)));
app.post('/import',safe((req,res)=> okKey(req)?restore(req,res):json(res,{ok:false,error:'Forbidden'},403)));
// Telegram redelivers an update after a non-2xx answer. Retry everything except
// errors that would fail identically each time (code bugs, invalid data or SQL),
// because those would be redelivered over and over.
function shouldRetry(e){
  if(e instanceof TypeError||e instanceof ReferenceError||e instanceof RangeError||e instanceof SyntaxError)return false;
  return !/^(22|23|42)[0-9A-Z]{3}$/.test(String(e?.code||''));
}
// Redeliveries repeat the same error, so retry warnings are sent at most every 10 minutes.
let lastRetryWarning=0;
async function warnWebhookError(e,retry){
  if(retry){if(now()-lastRetryWarning<10*60*1000)return;lastRetryWarning=now()}
  owner('⚠️ <b>Ошибка Render/Neon Bot</b>\n\n<code>'+esc(String(e))+'</code>\n\n'+(retry?'Telegram пришлёт сообщение повторно.':'Сообщение не обработано, повтора не будет.'));
}
app.post('/webhook',async(req,res)=>{ if(SECRET_TOKEN && req.headers['x-telegram-bot-api-secret-token']!==SECRET_TOKEN) return res.status(403).send('Forbidden'); try{await update(req,req.body); return json(res,{ok:true})}catch(e){console.error(e); const retry=shouldRetry(e); await warnWebhookError(e,retry); return retry?json(res,{ok:false},500):json(res,{ok:true,error:String(e)})} });
app.use((err,req,res,next)=>{if(err instanceof multer.MulterError)return json(res,{ok:false,error:err.code==='LIMIT_FILE_SIZE'?'Файл больше 20 МБ':err.message},400);console.error(err);if(res.headersSent)return next(err);return json(res,{ok:false,error:'Ошибка сервера'},500)});
app.listen(PORT,()=>console.log('FrodRobot running on port '+PORT));
keepAwake();
// A deploy stops the old server: let queued notifications go out first.
process.once('SIGTERM',async()=>{await drain(25000);process.exit(0)});
setTimeout(()=>runAutoBackup().catch(e=>console.error('auto backup',e)),15000);
setInterval(()=>runAutoBackup().catch(e=>console.error('auto backup',e)),60*60*1000).unref();
