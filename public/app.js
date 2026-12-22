'use strict';
const CFG=JSON.parse(document.getElementById('config').textContent),KEY='key='+encodeURIComponent(CFG.key);
const PAGE=60,MAX_FILE=20*1024*1024,mobile=matchMedia('(max-width:760px)'),touch=matchMedia('(hover:none)');
const $=id=>document.getElementById(id),store=localStorage;
const paths={menu:'<path d="M4 6.500h16M4 12h16M4 17.500h16"/>',search:'<circle cx="11" cy="11" r="6.500"/><path d="M16 16l4.500 4.500"/>',back:'<path d="M20 12H5M11 5.500L4.500 12l6.500 6.500"/>',close:'<path d="M6 6l12 12M18 6L6 18"/>',more:'<path d="M12 5.500v.01M12 12v.01M12 18.500v.01" stroke-width="3.500"/>',pin:'<path d="M9 3.500h6l-1 6 3.500 4h-11l3.500-4zM12 13.500V21"/>',attach:'<path d="M20 11.500l-8 8a5 5 0 01-7-7l8.500-8.500a3.400 3.400 0 014.800 4.800l-8.500 8.500a1.700 1.700 0 01-2.400-2.400l7.600-7.600"/>',smile:'<circle cx="12" cy="12" r="9"/><path d="M8.500 14.500c1.500 2.500 5.500 2.500 7 0M9 9.500v.01M15 9.500v.01" />',mic:'<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.500 11.500a6.500 6.500 0 0013 0M12 18v3"/>',send:'<path d="M4 4.500l17 7.500-17 7.500 2.500-7.500zM6.500 12H13"/>',down:'<path d="M6 9.500l6 6 6-6"/>',save:'<path d="M12 4v11M7 10.500l5 5 5-5M5 20h14"/>',file:'<path d="M6 3h8l4.500 4.500V21H6zM14 3v5h4.500"/>',trash:'<path d="M4.500 7h15M9 7V4h6v3M6.500 7l1 13.500h9l1-13.500"/>',edit:'<path d="M4 20l1-4.500L16.500 4 20 7.500 8.500 19z"/>',reply:'<path d="M10 5l-6 6 6 6v-4c5 0 8 1.500 10 5 0-6-4-9-10-9z"/>',copy:'<rect x="8.500" y="8.500" width="12" height="12" rx="2"/><path d="M15.500 8.500v-5h-12v12h5"/>',check:'<path d="M5 12.500l4.500 4.500L19 7.500"/>',clock:'<circle cx="12" cy="12" r="8"/><path d="M12 8v4.500l3 1.500"/>',alert:'<circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.500v.01"/>',chat:'<path d="M4 5h16v11.500H10L5.500 20v-3.500H4z"/>',users:'<circle cx="9" cy="8" r="3.500"/><path d="M2.500 20c.5-4 3-6 6.500-6s6 2 6.500 6M16 5a3.300 3.300 0 010 6.200M18 14.500c2 .8 3.200 2.600 3.500 5.500"/>',gear:'<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.600"/><circle cx="8" cy="17" r="2.600"/>',info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5.500M12 7.500v.01"/>',play:'<path d="M8 5l11 7-11 7z"/>',pause:'<path d="M8 5v14M16 5v14" stroke-width="4"/>'};
const icon=n=>'<svg class="i" viewBox="0 0 24 24" aria-hidden="true">'+paths[n]+'</svg>';
const ib=(id,name,label,cls)=>`<button class="ib ${cls||''}" id="${id}" aria-label="${label}" title="${label}">${icon(name)}</button>`;

$('app').innerHTML=`
<aside class="side"><div class="sideTop">${ib('menuBtn','menu','Меню')}<label class="search">${icon('search')}<input id="q" type="search" placeholder="Поиск" aria-label="Поиск по чатам и сообщениям" autocomplete="off"><button id="qx" aria-label="Очистить поиск" hidden>${icon('close')}</button></label></div>
<div class="net" id="net" role="status">Соединение…</div><div class="tabs" id="tabs"></div><section class="list scroll" id="list" aria-label="Чаты"></section></aside>
<main class="chat" id="chat"><div class="hello" id="hello">Выберите чат, чтобы открыть переписку</div>
<div class="pane" id="pane" hidden><header class="head">${ib('back','back','Назад к чатам','back')}<button class="who" id="who"></button>${ib('findBtn','search','Поиск в чате')}${ib('chatMenu','more','Действия с чатом')}</header>
<div class="find" id="find" hidden><label class="search">${icon('search')}<input id="fq" type="search" placeholder="Поиск в чате" aria-label="Поиск в чате" autocomplete="off"></label><button class="chip" data-only="deleted">Удалённые</button><button class="chip" data-only="edited">Изменённые</button><button class="chip" data-only="media">С файлами</button>${ib('fx','close','Закрыть поиск')}</div>
<div class="body"><div class="msgs scroll" id="msgs"><div class="in" id="in"></div></div><button class="dn hide" id="dn" aria-label="К последним сообщениям"><b id="dnN"></b>${icon('down')}</button></div>
<footer class="foot" id="foot"><div class="box"><div class="warn" id="warn" role="note" hidden></div><div class="md2" id="mode" hidden><span id="modeI"></span><div><b class="ell" id="modeT"></b><span class="ell" id="modeS"></span></div>${ib('modeX','close','Отменить')}</div><div class="cr" id="cr">${ib('emoBtn','smile','Эмодзи')}<textarea id="inp" rows="1" placeholder="Сообщение" aria-label="Сообщение"></textarea>${ib('attBtn','attach','Прикрепить файл')}<input id="file" type="file" hidden></div><div class="rc" id="rc" hidden><span id="rcT">0:00</span><button id="rcX">Отменить</button></div></div><button class="go" id="go" aria-label="Записать голосовое">${icon('mic')}</button></footer>
<footer class="foot" id="off" hidden><div class="off" id="offT"></div></footer></div></main>
<aside class="info scroll" id="info" hidden></aside>
<dialog class="dlg" id="dlg"></dialog><dialog class="view" id="view"></dialog><div class="toast" id="toast" role="status"></div>`;

/* ---------- helpers ---------- */
const esc=v=>String(v==null?'':v).replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[m]));
const cleanName=s=>String(s||'').replace(/\s*\((?:@[^)]*|ID\s*:[^)]*)\)\s*$/i,'').trim();
function contactName(d){const p=d.peer||{};return cleanName(p.name)||cleanName(p.short)||cleanName(String(d.shortTitle||d.title||'').split(/\s*[↔→]\s*/).pop())||'Собеседник'}
function login(p){const m=String(p&&p.name||'').match(/\((@[^)]+)\)\s*$/)||String(p&&p.short||'').match(/^(@\S+)/);return m?m[1]:''}
function initials(s){return String(s||'').replace(/[^\p{L}\p{N}\s]/gu,'').trim().split(/\s+/).slice(0,2).map(x=>Array.from(x)[0]||'').join('').toUpperCase()||'?'}
function hash(v){let n=0;for(const c of String(v))n=(n*31+c.charCodeAt(0))>>>0;return n}
const avatar=(name,id)=>`<span class="ava c${hash(id||name)%7}">${esc(initials(name))}</span>`;
const plural=(n,a,b,c)=>n+' '+(n%10===1&&n%100!==11?a:n%10>=2&&n%10<=4&&(n%100<12||n%100>14)?b:c);
const timeFmt=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit'}),fullFmt=new Intl.DateTimeFormat('ru-RU',{dateStyle:'medium',timeStyle:'medium'});
const hm=t=>timeFmt.format(t*1000),mmss=s=>Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0');
const size=b=>b>1048576?(b/1048576).toFixed(1)+' МБ':Math.max(1,Math.round(b/1024))+' КБ';
function debounce(fn,ms){let t;return(...a)=>{clearTimeout(t);t=setTimeout(()=>fn(...a),ms)}}
let toastT;function toast(s){$('toast').textContent=s;$('toast').classList.add('show');clearTimeout(toastT);toastT=setTimeout(()=>$('toast').classList.remove('show'),Math.max(3200,s.length*65))}
// Telegram lets a bot write for an account only within 24 hours of the other person's last message.
const REPLY_WINDOW=24*3600,SILENT='собеседник не писал больше 24 часов. Ответьте из приложения Telegram';
const readable=e=>/BUSINESS_PEER_USAGE_MISSING/.test(e)?SILENT:e;
const canReply=d=>Date.now()/1000-(d.lastIncoming||0)<REPLY_WINDOW;
async function api(url,data){
  let r;try{r=await fetch(url+(url.includes('?')?'&':'?')+KEY,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{cache:'no-store'})}catch(_){throw new Error('нет связи с сервером')}
  const j=await r.json().catch(()=>({}));if(!r.ok||!j.ok)throw new Error(readable(j.error||'сервер не ответил'));return j;
}
// Reconciles children by key and leaves unchanged nodes alone, so scrolling, hover and playback are not disturbed.
function sync(root,nodes,items){
  const keep=new Set();let cur=root.firstChild;
  for(const it of items){
    let n=nodes.get(it.key);if(!n){n={el:document.createElement(it.tag||'div')};if(it.data)Object.assign(n.el.dataset,it.data);nodes.set(it.key,n)}
    if(n.html!==it.html){n.el.innerHTML=it.html;n.html=it.html}if(n.cls!==it.cls){n.el.className=it.cls;n.cls=it.cls}
    keep.add(it.key);if(n.el===cur)cur=cur.nextSibling;else root.insertBefore(n.el,cur);
  }
  for(const [k,n] of nodes)if(!keep.has(k)){if(n.el===cur)cur=cur.nextSibling;n.el.remove();nodes.delete(k)}
  while(cur){const x=cur.nextSibling;cur.remove();cur=x}
}
function fontScale(){return Math.max(.5,Math.min(1.5,Number(store.getItem('frod_font_scale'))||1))}
function applyPrefs(){const t=store.getItem('frod_theme')||'auto',r=document.documentElement;r.dataset.theme=t==='auto'?(matchMedia('(prefers-color-scheme:light)').matches?'light':'dark'):t;r.style.setProperty('--fs',fontScale())}
matchMedia('(prefers-color-scheme:light)').addEventListener('change',applyPrefs);

/* ---------- menus and dialogs ---------- */
function closePop(){const m=document.querySelector('.menu,.emo');if(m)m.remove();return !!m}
function openMenu(items,x,y){
  closePop();const m=document.createElement('div');m.className='menu';m.setAttribute('role','menu');
  for(const it of items.filter(Boolean)){const b=document.createElement('button');b.setAttribute('role','menuitem');if(it.red)b.className='red';b.innerHTML=icon(it.icon)+'<span>'+esc(it.label)+'</span>';b.onclick=()=>{closePop();it.run()};m.append(b)}
  document.body.append(m);const w=m.offsetWidth,h=m.offsetHeight,l=Math.max(8,Math.min(x,innerWidth-w-8)),t=y+h+8>innerHeight?Math.max(8,y-h):y;
  m.style.cssText=`left:${l}px;top:${t}px;--ox:${x-l}px;--oy:${y-t}px`;m.firstChild.focus({preventScroll:true});
}
addEventListener('pointerdown',e=>{if(!e.target.closest('.menu,.emo,#emoBtn'))closePop()},true);addEventListener('resize',closePop);
function dialog(title,html,acts){
  const d=$('dlg');d.innerHTML=`<h3>${esc(title)}</h3><div class="in2 scroll">${html}</div><div class="acts"></div>`;
  for(const a of acts){const b=document.createElement('button');b.textContent=a.label;if(a.red)b.className='red';b.onclick=()=>a.run?a.run(b):d.close();d.lastChild.append(b)}
  if(!d.open)d.showModal();return d;
}
for(const id of ['dlg','view'])$(id).addEventListener('click',e=>{if(e.target===$(id))$(id).close()});
function copy(text,done){navigator.clipboard.writeText(text).then(()=>toast(done),()=>toast('Браузер не дал скопировать'))}

/* ---------- chat list ---------- */
let dialogs=[],owners=[],tab='all',cur=null,loaded=false,found=null,listNodes=new Map(),tabsHtml='';
const byId=id=>dialogs.find(d=>d.id===id);
const LIST_STEP=120;let listMax=LIST_STEP;
const weekFmt=new Intl.DateTimeFormat('ru-RU',{weekday:'short'}),dayFmt=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short'}),yearFmt=new Intl.DateTimeFormat('ru-RU',{day:'2-digit',month:'2-digit',year:'2-digit'});
function rowTime(t){if(!t)return '';const d=new Date(t*1000),n=new Date();if(d.toDateString()===n.toDateString())return hm(t);if(n-d<6*864e5)return weekFmt.format(d);return (d.getFullYear()===n.getFullYear()?dayFmt:yearFmt).format(d)}
function rowHtml(d,m){
  const n=contactName(d),t=m||{plain:d.lastText,side:d.lastSide,deleted:d.lastDeleted,date:d.lastDate||d.updated_at/1000},draft=!m&&d.id!==cur&&store.getItem('draft:'+d.id);
  const pv=draft?'<i>Черновик: </i>'+esc(draft):(t.deleted?'<i>Удалено: </i>':t.side==='right'?'<b>Вы: </b>':'')+esc(t.plain||'Нет сообщений');
  return avatar(n,d.chat_id||d.id)+`<div><div class="l1"><span class="nm ell">${esc(n)}</span><span class="tm">${esc(rowTime(t.date))}</span></div><div class="l2"><span class="pv ell">${pv}</span>${!m&&d.unread?`<span class="bd ${d.connection_enabled?'':'off'}">${d.unread>999?'999+':d.unread}</span>`:!m&&d.pinned?`<span class="pn">${icon('pin')}</span>`:''}</div></div>`;
}
function renderTabs(){
  const sum=l=>l.filter(d=>d.unread).length,list=[['all','Все',dialogs],['unread','Новые',dialogs.filter(d=>d.unread)]];
  if(owners.length>1)for(const o of owners)list.push(['o:'+o.id,cleanName(o.name||o.short)||'Аккаунт',dialogs.filter(d=>String(d.owner_id)===String(o.id))]);
  if(!list.some(x=>x[0]===tab))tab='all';
  const h=list.map(x=>{const n=sum(x[2]);return `<button class="tab ${x[0]===tab?'on':''}" data-tab="${esc(x[0])}">${esc(x[1])}${n?`<b>${n}</b>`:''}</button>`}).join('');
  if(h!==tabsHtml){tabsHtml=h;$('tabs').innerHTML=h}
  const n=sum(dialogs);document.title=(n?`(${n}) `:'')+(cur&&byId(cur)?contactName(byId(cur)):'FrodRobot');
}
function renderList(){
  if(!loaded)return;renderTabs();
  const q=$('q').value.trim(),low=q.toLocaleLowerCase('ru'),inTab=d=>tab==='all'||(tab==='unread'?d.unread||d.id===cur:'o:'+d.owner_id===tab);
  const shown=dialogs.filter(d=>q?[contactName(d),login(d.peer),d.chat_id].join(' ').toLocaleLowerCase('ru').includes(low):inTab(d));
  listTotal=shown.length;const items=shown.slice(0,listMax).map(d=>({key:d.id,tag:'button',data:{id:d.id},cls:'row'+(d.id===cur?' on':''),html:rowHtml(d)}));
  if(q){
    if(items.length)items.unshift({key:'#c',cls:'sec',html:'Чаты'});
    const hits=found&&found.q===q?found.list.filter(m=>byId(m.dialog_id)):[];
    if(hits.length)items.push({key:'#m',cls:'sec',html:'Сообщения'});
    for(const m of hits)items.push({key:'#m'+m.dialog_id+m.message_id,tag:'button',data:{id:m.dialog_id,msg:m.message_id},cls:'row',html:rowHtml(byId(m.dialog_id),m)});
    if(!items.length)items.push({key:'#n',cls:'none',html:q.length>1&&!(found&&found.q===q)?'Ищу…':'Ничего не найдено'});
  }else if(!items.length)items.push({key:'#n',cls:'none',html:tab==='unread'?'Новых сообщений нет':'Чатов пока нет. Они появятся, когда подключённый аккаунт получит сообщение.'});
  sync($('list'),listNodes,items);
}
let listTotal=0;
// Rows are added while scrolling, so thousands of chats stay light.
$('list').addEventListener('scroll',()=>{const l=$('list');if(listMax<listTotal&&l.scrollHeight-l.scrollTop-l.clientHeight<900){listMax+=LIST_STEP;renderList()}},{passive:true});
function resetList(){listMax=LIST_STEP;renderList();$('list').scrollTop=0}
async function loadList(ids){
  const j=await api('/api/chat'+(ids?'?ids='+encodeURIComponent(JSON.stringify(ids)):''));
  if(ids){const map=new Map(dialogs.map(d=>[d.id,d]));for(const d of j.dialogs)map.set(d.id,d);dialogs=[...map.values()].sort((a,b)=>b.pinned-a.pinned||b.updated_at-a.updated_at)}else{dialogs=j.dialogs;owners=j.owners||[]}
  loaded=true;
  if(cur&&!byId(cur))closeChat();renderList();if(cur){renderHead();markRead()}
}
let changed=new Set();
const flushList=debounce(()=>{const ids=changed;changed=new Set();loadList(ids.has('')||ids.size>50||!loaded?null:[...ids]).catch(()=>{})},150);
// Without an id the whole list is reloaded.
function refreshList(id){changed.add(id||'');flushList()}
$('list').addEventListener('click',e=>{if(held){held=false;return}const r=e.target.closest('.row');if(r)openChat(r.dataset.id,r.dataset.msg)});
// The conversation starts loading on press, before the click completes.
$('list').addEventListener('pointerdown',e=>{const r=e.target.closest('.row');if(r&&e.button===0)fetchChat(r.dataset.id).catch(()=>{})});
$('list').addEventListener('contextmenu',e=>{const r=e.target.closest('.row'),d=r&&byId(r.dataset.id);if(d){e.preventDefault();openMenu(dialogMenu(d),e.clientX,e.clientY)}});
let held=false,holdT;$('list').addEventListener('touchstart',e=>{held=false;clearTimeout(holdT);const r=e.target.closest('.row'),t=e.touches[0],x=t.clientX,y=t.clientY;if(r)holdT=setTimeout(()=>{const d=byId(r.dataset.id);if(d&&!document.querySelector('.menu')){held=true;openMenu(dialogMenu(d),x,y)}},480)},{passive:true});
for(const n of ['touchmove','touchend','touchcancel'])$('list').addEventListener(n,()=>clearTimeout(holdT),{passive:true});
$('tabs').onclick=e=>{const b=e.target.closest('[data-tab]');if(b){tab=b.dataset.tab;resetList()}};
$('tabs').addEventListener('wheel',e=>{if(!e.deltaX){$('tabs').scrollLeft+=e.deltaY;e.preventDefault()}},{passive:false});
const searchAll=debounce(async()=>{const q=$('q').value.trim();if(q.length<2)return;let list=[];try{list=(await api('/api/search?q='+encodeURIComponent(q))).messages}catch(e){toast('Поиск не сработал: '+e.message)}if(q===$('q').value.trim()){found={q,list};renderList()}},300);
$('q').oninput=()=>{$('qx').hidden=!$('q').value;resetList();searchAll()};$('qx').onclick=()=>{$('q').value='';$('q').oninput();$('q').focus()};
function setDialog(d,action,value,local){Object.assign(d,local);renderList();api('/api/chat/dialog',{id:d.id,action,value}).catch(e=>{toast('Не сохранено: '+e.message);refreshList(d.id)})}
const dialogMenu=d=>[
  {icon:'pin',label:d.pinned?'Открепить':'Закрепить',run:()=>{setDialog(d,'pin',!d.pinned,{pinned:!d.pinned});refreshList(d.id)}},
  d.unread?{icon:'check',label:'Прочитано',run:()=>setDialog(d,'read',true,{unread:0})}:{icon:'chat',label:'Пометить непрочитанным',run:()=>{if(d.id===cur)closeChat();setDialog(d,'read',false,{unread:1})}}
];
$('menuBtn').onclick=e=>{const r=$('menuBtn').getBoundingClientRect();openMenu([{icon:'users',label:'Аккаунты',run:accountsDialog},{icon:'check',label:'Прочитать все чаты',run:()=>{for(const d of dialogs)if(d.unread)setDialog(d,'read',true,{unread:0})}},{icon:'gear',label:'Настройки',run:settingsDialog}],r.left,r.bottom+4)};
function accountsDialog(){const el=dialog('Аккаунты',owners.map(o=>{const n=cleanName(o.name||o.short)||'Business-аккаунт';return `<button class="acc" data-owner="${esc(o.id)}">${avatar(n,o.id)}<div><b class="ell">${esc(n)}</b><small>${esc([login(o),o.user_id&&'ID '+o.user_id,plural(o.dialog_count||0,'чат','чата','чатов')].filter(Boolean).join(' · '))}</small><small class="${o.connected?'':'bad'}">${o.connected?'Бот подключён':'Бот отключён, новые сообщения не сохраняются'}</small></div></button>`}).join('')||'Подключённых аккаунтов пока нет',[{label:'Закрыть'}]);
  el.querySelector('.in2').onclick=e=>{const b=e.target.closest('[data-owner]');if(!b)return;el.close();tab=owners.length>1?'o:'+b.dataset.owner:'all';$('q').value='';$('qx').hidden=true;resetList();const t=$('tabs').querySelector('.on');if(t)t.scrollIntoView({inline:'center',block:'nearest'})};
}
function settingsDialog(){
  const t=store.getItem('frod_theme')||'auto';
  const d=dialog('Настройки',`<div class="lab">Тема</div><div class="seg">${[['auto','Как в системе'],['light','Светлая'],['dark','Тёмная']].map(x=>`<button data-theme-set="${x[0]}" class="${x[0]===t?'on':''}">${x[1]}</button>`).join('')}</div><div class="lab">Размер текста</div><div class="fs"><button data-font="-0.1" aria-label="Уменьшить текст">A−</button><span id="pct">${Math.round(fontScale()*100)}%</span><button data-font="0.1" aria-label="Увеличить текст">A+</button></div><div class="lab">Резервная копия</div><p class="hint">В файле все переписки, храните его в надёжном месте.</p><div class="ln"><a href="/export?${KEY}">Скачать</a><a href="/import?${KEY}">Восстановить</a></div>`,[{label:'Готово'}]);
  d.querySelector('.in2').onclick=e=>{const a=e.target.closest('[data-theme-set]'),f=e.target.closest('[data-font]');if(a){store.setItem('frod_theme',a.dataset.themeSet);for(const x of a.parentNode.children)x.classList.toggle('on',x===a)}if(f)store.setItem('frod_font_scale',String(Math.max(.5,Math.min(1.5,+(fontScale()+Number(f.dataset.font)).toFixed(1)))));applyPrefs();$('pct').textContent=Math.round(fontScale()*100)+'%'};
}

/* ---------- conversations: kept in memory, updated with changes only ---------- */
const chats=new Map(),box=$('msgs'),inner=$('in');
let msgNodes=new Map(),stick=true,missed=0,view=null,drawnFor=null;
const chatOf=id=>{let c=chats.get(id);if(!c){c={id,msgs:[],pend:[],more:false,since:0,ready:false,load:null};chats.set(id,c)}return c};
const order=(a,b)=>(a.date||0)-(b.date||0)||Number(a.id)-Number(b.id);
function merge(c,fresh,whole){
  const map=new Map(c.msgs.map(m=>[m.id,m])),first=c.msgs[0],added=[];
  for(const m of fresh){c.since=Math.max(c.since,m.saved_at||0);const old=map.get(m.id);if(!old&&!whole&&first&&c.more&&order(m,first)<0)continue;if(!old)added.push(m.id);map.set(m.id,m)}
  c.msgs=[...map.values()].sort(order);return added;
}
// First call loads the latest page; later calls ask only for what changed since then.
function fetchChat(id){
  const c=chatOf(id);if(c.load){c.again=true;return c.load}
  c.load=(async()=>{
    let added;const first=!c.ready;
    do{
      c.again=false;const url='/api/chat?id='+encodeURIComponent(id);
      const j=await api(url+(c.ready?'&since='+Math.max(0,c.since-5000):'&limit='+PAGE));
      if(!c.ready){c.more=!!j.dialog.has_more;c.ready=true}else if(j.dialog.messages.length>=500){c.msgs=[];c.more=true}
      added=merge(c,j.dialog.messages);
      const ids=new Set(c.msgs.map(m=>m.id));c.pend=c.pend.filter(p=>!(p.sentId&&ids.has(p.sentId)));
      if(id===cur&&!view){if(!stick&&!first)missed+=added.filter(x=>c.msgs.some(m=>m.id===x&&m.side!=='right')).length;draw(first?null:new Set(added))}
    }while(c.again);
  })().finally(()=>{c.load=null});return c.load;
}
async function older(limit,quiet){
  const c=chatOf(cur),v=view;if(v?v.busy||!v.more:c.busy||!c.more)return false;const s=v||c;s.busy=true;if(v)draw();
  try{const j=await api('/api/chat?id='+encodeURIComponent(c.id)+'&limit='+(limit||100)+'&offset='+s.msgs.length+(v?v.query:''));s.more=!!j.dialog.has_more&&j.dialog.messages.length>0;merge(s,j.dialog.messages,true)}
  catch(e){toast('История не загрузилась: '+e.message);s.busy=false;return false}
  s.busy=false;if(cur===c.id&&view===v&&!quiet)draw();return true;
}
function openChat(id,msg){
  const d=byId(id);if(!d)return;
  if(cur!==id){
    saveScroll();stopFind(true);clearMode(true);if(recorder)stopRecord(false);
    cur=id;const c=chatOf(id);c.unreadFrom=null;c.wantUnread=d.unread;missed=0;stick=true;drawnFor=null;
    $('hello').hidden=true;$('pane').hidden=false;if(!$('info').hidden)showInfo();
    renderHead();loadDraft();
    if(c.ready)draw();else{sync(inner,msgNodes,[{key:'#s',cls:'spin',html:''}])}
    fetchChat(id).then(()=>{if(cur===id){markRead();if(msg)jump(msg)}},e=>{if(cur===id&&!c.ready)sync(inner,msgNodes,[{key:'#e',cls:'note',html:'Не удалось открыть чат: '+esc(e.message)}]);else toast('Чат не обновился: '+e.message)});
    renderList();if(!touch.matches)$('inp').focus({preventScroll:true});
  }else if(msg)jump(msg);
  if(!$('app').classList.contains('inchat')){$('app').classList.add('inchat');if(mobile.matches)history.pushState({chat:1},'')}
  store.setItem('last_chat',id);
}
function closeChat(){saveScroll();$('app').classList.remove('inchat');$('info').hidden=true;if(recorder)stopRecord(false);cur=null;view=null;store.removeItem('last_chat');$('pane').hidden=true;$('hello').hidden=false;renderList()}
function leave(){if(history.state&&history.state.chat)history.back();else closeChat()}
addEventListener('popstate',()=>{if(!$('info').hidden&&mobile.matches){$('info').hidden=true;history.pushState({chat:1},'');return}if(cur)closeChat()});
function saveScroll(){if(!cur||view)return;const c=chatOf(cur);c.scroll=stick?null:box.scrollTop;if(stick&&c.msgs.length>PAGE*3){c.msgs=c.msgs.slice(-PAGE);c.more=true}}
const markRead=debounce(()=>{const d=cur&&byId(cur);if(d&&d.unread&&stick&&!document.hidden&&chatOf(cur).ready)setDialog(d,'read',true,{unread:0})},200);
function renderHead(){
  const d=byId(cur);if(!d)return;const n=contactName(d),o=cleanName(d.owner&&(d.owner.name||d.owner.short));
  const h=avatar(n,d.chat_id||d.id)+`<div><b class="ell">${esc(n)}</b><small class="ell">${esc([login(d.peer),o&&'аккаунт '+o].filter(Boolean).join(' · ')||'ID '+d.chat_id)}</small></div>`;
  if($('who').innerHTML!==h)$('who').innerHTML=h;
  const can=d.business_connection_id&&d.connection_enabled;$('foot').hidden=!can;$('warn').hidden=canReply(d);
  $('warn').textContent=d.lastIncoming?'Собеседник не писал больше 24 часов, Telegram не даст ответить отсюда. Ответьте из приложения Telegram.':'Входящих сообщений здесь нет, поэтому Telegram может не дать ответить отсюда. Тогда напишите из приложения Telegram.';
 $('off').hidden=!!can;
  $('offT').textContent=d.business_connection_id?'Бот отключён от этого аккаунта, отвечать отсюда нельзя':'Это чат с самим ботом, отвечать отсюда нельзя';
}

/* ---------- messages ---------- */
const mime=a=>['image/jpeg','image/webp','video/mp4','video/webm','audio/ogg','audio/mpeg'].includes(a.mime_type)?'&type='+encodeURIComponent(a.mime_type):'';
const fileUrl=(fid,a)=>'/file?file_id='+encodeURIComponent(fid)+(a?mime(a):'')+'&'+KEY;
const fileName=m=>m.media.file_name||(m.media.label||'Файл')+'-'+m.id;
const saveUrl=m=>fileUrl(m.media.file_id)+'&download='+encodeURIComponent(fileName(m));
const kind=a=>!a||!a.file_id?'':a.original_type||a.type;
// "[🖼 фото]" is a stored placeholder for media without a caption.
const ownText=m=>{const t=m.text||(m.media?'':m.plain)||'';return m.media&&/^\[[^\]]*\]$/.test(t)?'':t};
function mark(s,q){if(!q)return esc(s);const l=s.toLowerCase(),n=q.toLowerCase();let o='',i=0,at;while((at=l.indexOf(n,i))>=0){o+=esc(s.slice(i,at))+'<mark>'+esc(s.slice(at,at+n.length))+'</mark>';i=at+n.length}return o+esc(s.slice(i))}
function rich(s,q){let o='',i=0;for(const m of s.matchAll(/https?:\/\/[^\s<>"]+/g)){const u=m[0].replace(/[.,!?;:)\]]+$/,'');o+=mark(s.slice(i,m.index),q)+`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${mark(u,q)}</a>`;i=m.index+u.length}return o+mark(s.slice(i),q)}
function ratio(a){const w=a.width||4,h=a.height||3,r=Math.max(.6,Math.min(2.2,w/h)),W=Math.min(430,430*Math.min(1,r*.95));return `width:${Math.round(W)}px;max-width:calc(100% + 19px);aspect-ratio:${r.toFixed(3)}`}
const fileCard=(m,note)=>`<a class="fl" href="${esc(saveUrl(m))}" download><span>${icon('file')}</span><span><b>${esc(m.media.file_name||m.media.label||'Файл')}</b><small>${esc(note||(m.media.file_size?size(m.media.file_size):'Скачать'))}</small></span></a>`;
function wave(id){let s=hash(id)||1,o='';for(let i=0;i<32;i++){s=(s*1103515245+12345)&0x7fffffff;o+=`<i style="height:${4+s%19}px"></i>`}return o}
function mediaHtml(m){
  const a=m.media,k=kind(a);if(!k)return '';
  if(k==='photo')return `<button class="md" data-view style="${ratio(a)}" aria-label="Открыть фото"><img src="${esc(fileUrl(a.thumb_id||a.file_id,a))}" loading="lazy" decoding="async" alt=""></button>`;
  if(k==='video'||k==='animation')return `<button class="md" data-view style="${ratio(a)}" aria-label="Смотреть видео">${a.thumb_id?`<img src="${esc(fileUrl(a.thumb_id))}" loading="lazy" alt="">`:`<video src="${esc(fileUrl(a.file_id,a))}#t=0.1" preload="metadata" muted playsinline></video>`}<span class="play">${icon('play')}</span>${a.duration?`<span class="len">${mmss(a.duration)}</span>`:''}</button>`;
  if(k==='sticker'&&a.mime_type!=='application/x-tgsticker')return `<img class="stk" src="${esc(fileUrl(a.file_id))}" loading="lazy" alt="${esc(a.label||'Стикер')}">`;
  if(k==='video_note')return `<video class="rnd" data-round src="${esc(fileUrl(a.file_id,a))}#t=0.1" preload="metadata" playsinline></video>`;
  if(k==='voice'||k==='audio')return `<div class="au" data-au="${esc(m.id)}"><button data-play aria-label="Слушать">${icon('play')}</button><div>${a.file_name?`<div class="ell">${esc(a.file_name)}</div>`:''}<div class="wave" data-seek>${wave(m.id)}</div><small>${a.duration?mmss(a.duration):'Голосовое'}</small></div></div>`;
  return fileCard(m);
}
// Building a message is the costly part of a redraw, so its markup is kept until the message changes.
const built=new WeakMap();
function msgItem(m,first,last,q,added){
  const sig=[m.text,m.old_text,m.edited,m.deleted,m.state,m.progress,q].join('\u0001');let b=built.get(m);if(!b||b.sig!==sig){b=buildMsg(m,q);b.sig=sig;built.set(m,b)}
  return {key:m.id,data:{m:m.id},cls:b.cls+(first?' first':'')+(last?' last':'')+(added&&added.has(m.id)?' new':''),html:b.html};
}
function buildMsg(m,q){
  const text=ownText(m),k=kind(m.media),bare=['sticker','video_note'].includes(k)&&!m.reply&&!text,pic=['photo','video','animation'].includes(k),lost=m.deleted&&text==='[сообщение удалено]';
  const emo=!m.media&&!m.reply&&/^(?:\p{Extended_Pictographic}[\u{1F3FB}-\u{1F3FF}\uFE0F\u200D]*){1,3}$/u.test(text);
  const state=m.state==='wait'?icon('clock'):m.state==='fail'?`<span class="bad">${icon('alert')}</span>`:m.side==='right'?icon('check'):'';
  const meta=`<span class="mt ${pic&&!text?'over':''}">${m.deleted?'<em>удалено</em>':''}${m.edited?'изменено ':''}<span title="${esc(fullFmt.format((m.date||0)*1000))}">${m.date?hm(m.date):''}</span>${state}</span>`;
  let h='';
  if(m.reply)h+=`<button class="rp" data-jump="${esc(m.reply.message_id||'')}"><b class="ell">${esc(cleanName(m.reply.author)||'Сообщение')}</b><span class="ell">${esc(m.reply.text||'')}</span></button>`;
  h+=m.upload?`<div class="fl"><span>${icon(m.state==='fail'?'alert':'file')}</span><span><b>${esc(m.upload.name)}</b><small>${m.state==='fail'?'Не отправлено':'Отправка… '+(m.progress||0)+'%'}</small></span></div>`:mediaHtml(m);
  if(m.edited&&m.old_text&&m.old_text!==text)h+=`<div class="was"><small>Было до изменения</small>${mark(m.old_text,q)}</div>`;
  h+=text?`<div class="t ${lost?'lost':''} ${emo?'big':''}">${lost?'Удалено раньше, чем бот сохранил текст':rich(text,q)}${meta}</div>`:meta;
  return {cls:'m'+(m.side==='right'?' out':'')+(m.deleted?' gone':'')+(bare?' bare':''),html:`<div class="b ${pic?'pic':''}">${h}</div>`};
}
function dayName(d){const n=new Date(),y=new Date(n);y.setDate(n.getDate()-1);return d.toDateString()===n.toDateString()?'Сегодня':d.toDateString()===y.toDateString()?'Вчера':d.toLocaleDateString('ru-RU',d.getFullYear()===n.getFullYear()?{day:'numeric',month:'long'}:{day:'numeric',month:'long',year:'numeric'})}
const dayKey=m=>m.day||(m.day=new Date((m.date||0)*1000).toDateString());
function firstVisible(){const l=inner.children;let a=0,b=l.length-1;while(a<b){const i=(a+b)>>1;if(l[i].offsetTop+l[i].offsetHeight>box.scrollTop)b=i;else a=i+1}let e=l[a];while(e&&!e.dataset.m)e=e.nextSibling;return e||null}
function draw(added){
  if(!cur)return;const c=chatOf(cur),s=view||c,q=view?view.q:'',msgs=view?s.msgs:c.msgs.concat(c.pend),items=[],fresh=drawnFor!==(view||cur);
  if(!view&&fresh&&c.wantUnread){const left=c.msgs.filter(m=>m.side!=='right');c.unreadFrom=(left[Math.max(0,left.length-c.wantUnread)]||{}).id;c.wantUnread=0}
  if(s.more)items.push({key:'#o',cls:'spin',html:''});
  let day='';msgs.forEach((m,i)=>{
    const d=dayKey(m),newDay=d!==day;if(newDay){day=d;items.push({key:'#d'+d,cls:'day',html:dayName(new Date(m.date*1000))})}
    if(!view&&m.id===c.unreadFrom)items.push({key:'#u',cls:'unr',html:'Непрочитанные сообщения'});
    const near=o=>o&&o.side===m.side&&Math.abs(o.date-m.date)<600&&dayKey(o)===d;
    items.push(msgItem(m,newDay||!near(msgs[i-1]),!near(msgs[i+1]),q,added));
  });
  if(!msgs.length)items.push({key:'#n',cls:'note',html:view?(view.busy?'Ищу…':'Ничего не найдено'):'Сообщений пока нет'});
  // Keep the visible message in place when history is added above it.
  const anchor=!fresh&&!stick?firstVisible():null,top=anchor?anchor.offsetTop:0;
  if(fresh){msgNodes=new Map();inner.textContent='';drawnFor=view||cur}
  sync(inner,msgNodes,items);
  if(fresh){const u=inner.querySelector('.unr');if(!view&&u){stick=false;box.scrollTop=u.offsetTop-60;onScroll()}else if(!view&&c.scroll!=null){stick=false;box.scrollTop=c.scroll}else{stick=true;toEnd()}}
  else if(stick)toEnd();else if(anchor&&anchor.isConnected)box.scrollTop+=anchor.offsetTop-top;
  paintAudio();updateDn();
}
function toEnd(){box.scrollTop=box.scrollHeight}
// Dates stick to the top; the earlier one hides once the next takes its place.
function stackDays(){const l=[...inner.querySelectorAll('.day')],y=l.map(d=>d.getBoundingClientRect().top);l.forEach((d,i)=>{d.style.visibility=i+1<l.length&&y[i+1]-y[i]<28?'hidden':''})}
function updateDn(){stackDays();$('dn').classList.toggle('hide',stick);$('dnN').textContent=missed||''}
function onScroll(){const was=stick;stick=box.scrollHeight-box.scrollTop-box.clientHeight<60;if(stick&&!was){missed=0;markRead()}updateDn();if(box.scrollTop<600&&!stick)older()}
box.addEventListener('scroll',onScroll,{passive:true});
const ro=new ResizeObserver(()=>{if(stick)toEnd()});ro.observe(inner);ro.observe(box);
$('dn').onclick=()=>{missed=0;if(box.scrollHeight-box.scrollTop>4000)toEnd();else box.scrollTo({top:box.scrollHeight,behavior:'smooth'});markRead()};
async function jump(id){
  if(view)stopFind();const me=cur,c=chatOf(cur);id=String(id);
  while(!c.msgs.some(m=>m.id===id)&&c.more){if(!await older(500,true)||cur!==me)break}
  if(cur!==me)return;stick=false;draw();const n=msgNodes.get(id);if(!n)return toast('Этого сообщения нет в сохранённой истории');
  stick=false;n.el.scrollIntoView({block:'center'});n.el.classList.remove('flash');void n.el.offsetWidth;n.el.classList.add('flash');setTimeout(()=>n.el.classList.remove('flash'),1500);
}
const msgOf=e=>{const el=e.target.closest('.m');if(!el||!cur)return null;const c=chatOf(cur);return (view?view.msgs:c.msgs.concat(c.pend)).find(m=>m.id===el.dataset.m)};
function msgMenu(m,x,y){
  const text=ownText(m),can=!$('foot').hidden;
  if(m.state==='wait')return;
  if(m.state==='fail')return openMenu([{icon:'send',label:'Отправить ещё раз',run:()=>retry(m)},{icon:'trash',red:true,label:'Убрать',run:()=>{const c=chatOf(cur);c.pend=c.pend.filter(p=>p!==m);draw()}}],x,y);
  const list=[can&&!m.deleted&&{icon:'reply',label:'Ответить',run:()=>setMode('reply',m)},can&&m.side==='right'&&!m.deleted&&text&&!m.media&&{icon:'edit',label:'Изменить',run:()=>setMode('edit',m)},text&&{icon:'copy',label:'Копировать',run:()=>copy(text,'Текст скопирован')},view&&{icon:'chat',label:'Показать в чате',run:()=>jump(m.id)},m.media&&m.media.file_id&&{icon:'save',label:'Скачать',run:()=>{location.href=saveUrl(m)}},m.media&&m.media.file_id&&{icon:'copy',label:'Копировать Media ID',run:()=>copy(m.id,'Media ID скопирован')},can&&m.side==='right'&&!m.deleted&&{icon:'trash',red:true,label:'Удалить',run:()=>askDelete(m)}].filter(Boolean);
  if(list.length)openMenu(list,x,y);
}
inner.addEventListener('contextmenu',e=>{const m=msgOf(e);if(m&&!e.target.closest('a')&&!String(getSelection())){e.preventDefault();msgMenu(m,e.clientX,e.clientY)}});
inner.addEventListener('dblclick',e=>{const m=msgOf(e);if(m&&!touch.matches&&!m.deleted&&!m.state&&!$('foot').hidden&&!e.target.closest('button,a,video')){getSelection().removeAllRanges();setMode('reply',m)}});
inner.addEventListener('click',e=>{
  const m=msgOf(e);if(!m)return;const t=e.target;
  if(t.closest('[data-view]'))return openView(m);
  if(t.closest('[data-play]'))return playAudio(m);
  if(t.closest('[data-seek]')){if(audioId===m.id&&audio.duration){const r=t.closest('[data-seek]').getBoundingClientRect();audio.currentTime=audio.duration*(e.clientX-r.left)/r.width}else playAudio(m);return}
  const v=t.closest('[data-round]');if(v){if(v.paused){audio.pause();v.play()}else v.pause();return}
  const j=t.closest('[data-jump]');if(j)return jump(j.dataset.jump);
  if(m.state==='fail'||touch.matches&&t.closest('.b')&&!t.closest('a')&&!String(getSelection()))msgMenu(m,e.clientX,e.clientY);
});
inner.addEventListener('error',e=>{const m=msgOf(e),el=e.target;if(!m||!m.media||!el.matches('img,video'))return;const w=document.createElement('div');w.innerHTML=fileCard(m,'Не открывается, скачать');(el.closest('.md')||el).replaceWith(w.firstChild)},true);
function askDelete(m){const id=cur;dialog('Удалить сообщение?','Оно исчезнет у вас и у собеседника в Telegram. Здесь останется копия с пометкой «удалено».',[{label:'Отмена'},{label:'Удалить',red:true,run:async b=>{b.disabled=true;try{await api('/api/chat/delete',{id,message_id:m.id});m.deleted=true;if(cur===id)draw()}catch(e){toast('Не удалено: '+e.message)}$('dlg').close()}}])}

/* ---------- audio and viewer ---------- */
const audio=new Audio();let audioId=null;
function playAudio(m){if(audioId===m.id){if(audio.paused)audio.play().catch(()=>{});else audio.pause();return}audioId=m.id;audio.src=fileUrl(m.media.file_id,m.media);audio.play().catch(e=>{if(e.name!=='AbortError')toast('Не удалось воспроизвести. Попробуйте скачать файл.')});paintAudio()}
function paintAudio(){for(const el of inner.querySelectorAll('[data-au]')){const on=el.dataset.au===audioId;if(!on&&!el.dataset.was)continue;el.dataset.was=on?'1':'';const b=el.querySelector('[data-play]'),s=on&&!audio.paused?'pause':'play';if(b.dataset.s!==s){b.dataset.s=s;b.innerHTML=icon(s);b.setAttribute('aria-label',s==='pause'?'Пауза':'Слушать')}const p=on&&audio.duration?audio.currentTime/audio.duration:0,bars=el.querySelectorAll('.wave i');bars.forEach((x,i)=>x.classList.toggle('f',p>0&&i/bars.length<=p));if(on&&audio.duration)el.querySelector('small').textContent=mmss(audio.currentTime)+' / '+mmss(audio.duration)}}
for(const n of ['play','pause','timeupdate','ended'])audio.addEventListener(n,paintAudio);
const isPic=m=>['photo','video','animation'].includes(kind(m.media));
function openView(m,list){
  list=list||(view?view.msgs:chatOf(cur).msgs).filter(isPic);const i=list.indexOf(m),v=$('view'),u=esc(fileUrl(m.media.file_id,m.media));audio.pause();
  v.innerHTML=(kind(m.media)==='photo'?`<img src="${u}" alt="Фото">`:`<video src="${u}" controls autoplay playsinline ${kind(m.media)==='animation'?'loop muted':''}></video>`)+`<div class="bar"><div class="ell">${esc(new Date(m.date*1000).toLocaleString('ru-RU',{day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'}))}${ownText(m)?' · '+esc(ownText(m)):''}</div><a class="ib" href="${esc(saveUrl(m))}" download aria-label="Скачать">${icon('save')}</a><button class="ib" data-x aria-label="Закрыть">${icon('close')}</button></div>${i>0?`<button class="ib nav" data-go="-1" aria-label="Предыдущее">${icon('back')}</button>`:''}${i<list.length-1?`<button class="ib nav r" data-go="1" aria-label="Следующее">${icon('back')}</button>`:''}`;
  const go=n=>{if(list[i+n])openView(list[i+n],list)};v.onclick=e=>{if(e.target.closest('[data-x]'))v.close();const g=e.target.closest('[data-go]');if(g)go(Number(g.dataset.go))};v.onkeydown=e=>{if(e.key==='ArrowLeft')go(-1);if(e.key==='ArrowRight')go(1)};v.onclose=()=>{v.textContent=''};
  if(!v.open)v.showModal();
}

/* ---------- search inside a chat ---------- */
$('findBtn').onclick=()=>{if(!$('find').hidden)return stopFind();$('find').hidden=false;$('fq').focus()};
function startView(){
  const q=$('fq').value.trim(),only=($('find').querySelector('.chip.on')||{dataset:{}}).dataset.only||'';
  if(!q&&!only){if(view){view=null;stick=true;draw()}return}
  saveScroll();view={q,msgs:[],more:true,busy:false,since:0,query:(q?'&q='+encodeURIComponent(q):'')+(only?'&only='+only:'')};stick=true;older(100);
}
function stopFind(quiet){$('find').hidden=true;$('fq').value='';for(const c of $('find').querySelectorAll('.chip'))c.classList.remove('on');if(view){view=null;if(!quiet){stick=true;draw()}}}
$('fq').oninput=debounce(startView,300);$('fx').onclick=()=>stopFind();
$('find').addEventListener('click',e=>{const c=e.target.closest('.chip');if(!c)return;for(const x of $('find').querySelectorAll('.chip'))x.classList.toggle('on',x===c&&!c.classList.contains('on'));startView()});

/* ---------- composer ---------- */
const inp=$('inp');let mode=null,recorder=null,recT,recSend=false,queue=Promise.resolve(),tmp=0;
function sizeInput(){inp.style.height='46px';if(inp.value)inp.style.height=Math.min(inp.scrollHeight,220)+'px';const s=recorder||inp.value.trim()?'send':'mic';if($('go').dataset.s!==s){$('go').dataset.s=s;$('go').innerHTML=icon(s);$('go').setAttribute('aria-label',s==='send'?'Отправить':'Записать голосовое')}}
function loadDraft(){inp.value=cur&&store.getItem('draft:'+cur)||'';sizeInput()}
inp.oninput=()=>{sizeInput();if(cur&&!(mode&&mode.type==='edit')){if(inp.value.trim())store.setItem('draft:'+cur,inp.value);else store.removeItem('draft:'+cur)}};
function setMode(type,m){mode={type,m};$('modeI').innerHTML=icon(type);$('modeT').textContent=type==='edit'?'Изменение':m.side==='right'?'Ответ себе':'Ответ: '+contactName(byId(cur));$('modeS').textContent=ownText(m)||m.plain||'';$('mode').hidden=false;if(type==='edit')inp.value=ownText(m);sizeInput();inp.focus()}
function clearMode(quiet){const e=mode&&mode.type==='edit';mode=null;$('mode').hidden=true;if(e&&!quiet)loadDraft()}
$('modeX').onclick=()=>clearMode();
const now=()=>Math.floor(Date.now()/1000);
function addPending(id,extra){const p=Object.assign({id:'tmp'+(++tmp),side:'right',date:now(),state:'wait'},extra);chatOf(id).pend.push(p);if(view)stopFind(true);stick=true;missed=0;draw(new Set([p.id]));return p}
const replyInfo=m=>({message_id:m.id,author:m.side==='right'?'Вы':contactName(byId(cur)),text:ownText(m)||m.plain||''});
// The message is shown at once; requests run one by one so the order is kept.
function deliver(id,p,job){p.state='wait';queue=queue.then(async()=>{try{const j=await job(p);p.state='';p.sentId=String(j.message_id||'');await fetchChat(id).catch(()=>{})}catch(e){p.state='fail';toast('Не отправлено: '+e.message)}if(cur===id&&!view)draw();refreshList(id)})}
function retry(p){deliver(cur,p,p.job);draw()}
async function submit(){
  if(recorder)return stopRecord(true);const text=inp.value.trim(),id=cur;if(!text)return startRecord();
  if(text.length>4096)return toast('Сообщение длиннее 4096 символов, разделите его на части');
  if(mode&&mode.type==='edit'){const m=mode.m;if(text===ownText(m))return clearMode();const before={text:m.text,plain:m.plain,old_text:m.old_text,edited:m.edited};Object.assign(m,{old_text:m.old_text||ownText(m),text,plain:text,edited:true});clearMode();draw();try{await api('/api/chat/edit',{id,message_id:m.id,text})}catch(e){Object.assign(m,before);if(cur===id)draw();toast('Не изменено: '+e.message)}return}
  const r=mode&&mode.m,reply=r?replyInfo(r):null;inp.value='';store.removeItem('draft:'+id);clearMode();sizeInput();
  const job=()=>api('/api/chat/send',{id,text,reply_to_message_id:r?r.id:null});deliver(id,addPending(id,{text,reply,job}),job);
}
$('go').onclick=submit;inp.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&!touch.matches){e.preventDefault();if(inp.value.trim())submit()}};
function sendFile(file,type,caption){
  const id=cur,r=mode&&mode.type==='reply'?mode.m:null;if(r)clearMode();
  const job=p=>new Promise((ok,no)=>{const f=new FormData();f.append('id',id);f.append('kind',type);f.append('caption',caption||'');if(r)f.append('reply_to_message_id',r.id);f.append('file',file,file.name);const x=new XMLHttpRequest();x.open('POST','/api/chat/media?'+KEY);x.upload.onprogress=e=>{p.progress=Math.round(e.loaded/e.total*100);if(cur===id&&!view)draw()};x.onload=()=>{let j={};try{j=JSON.parse(x.responseText)}catch(_){}j.ok?ok(j):no(new Error(readable(j.error||'сервер не ответил')))};x.onerror=()=>no(new Error('нет связи с сервером'));x.send(f)});
  deliver(id,addPending(id,{text:caption||'',upload:{name:file.name},reply:r?replyInfo(r):null,job}),job);
}
function chooseFile(f){
  if(!f||!cur||$('foot').hidden)return;if(f.size>MAX_FILE)return toast('Файл больше 20 МБ, отправить его нельзя');if(mode&&mode.type==='edit')clearMode();
  const t=f.type||'',k=/^image\/(jpeg|png|webp)$/.test(t)?'photo':t.startsWith('video/')?'video':t.startsWith('audio/')?'audio':'document',u=k==='photo'?URL.createObjectURL(f):'';
  const go=()=>{const raw=$('raw')&&$('raw').checked,c=$('cap').value.trim();$('dlg').close();sendFile(f,raw?'document':k,c)};
  dialog(k==='photo'?'Отправить фото':'Отправить файл',(u?`<img class="pvw" src="${u}" alt="">`:`<p>${esc(f.name)} · ${size(f.size)}</p>`)+'<input class="cap" id="cap" maxlength="1024" placeholder="Подпись" aria-label="Подпись">'+(u?'<label class="opt"><input type="checkbox" id="raw">Отправить файлом, без сжатия</label>':''),[{label:'Отмена'},{label:'Отправить',run:go}]);
  $('dlg').addEventListener('close',()=>u&&URL.revokeObjectURL(u),{once:true});$('cap').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();go()}};$('cap').focus();
}
$('attBtn').onclick=()=>$('file').click();$('file').onchange=e=>{chooseFile(e.target.files[0]);e.target.value=''};
inp.addEventListener('paste',e=>{const f=e.clipboardData.files[0];if(f){e.preventDefault();chooseFile(f)}});
let drag=0;const files=e=>e.dataTransfer&&[...e.dataTransfer.types].includes('Files');
addEventListener('dragenter',e=>{if(files(e)&&cur){drag++;document.body.classList.add('drop')}});addEventListener('dragleave',e=>{if(files(e)&&--drag<=0){drag=0;document.body.classList.remove('drop')}});addEventListener('dragover',e=>{if(files(e))e.preventDefault()});addEventListener('drop',e=>{if(!files(e))return;e.preventDefault();drag=0;document.body.classList.remove('drop');chooseFile(e.dataTransfer.files[0])});
const EMOJI='😀 😁 😂 🤣 😊 😇 🙂 😉 😍 😘 😋 😜 🤔 🤨 😐 😏 🙄 😬 😌 😴 😎 🤓 😕 😮 😳 🥺 😢 😭 😱 😤 😡 🤯 🥳 🤗 🤝 👍 👎 👌 ✌️ 🤞 👏 🙌 🙏 💪 👋 👉 👀 ❤️ 🧡 💛 💚 💙 💜 🖤 💔 🔥 ✨ ⭐ 🎉 🎁 🎂 🌹 🌸 ☀️ 🌙 ⚡ ✅ ❌ ❗ ❓ 💯 💰 💳 📦 🚚 📍 📞 📅 ⏰ 📎 📷 🏠 🚗 ✈️ ☕ 🍕'.split(' ');
$('emoBtn').onclick=()=>{if(closePop())return;const p=document.createElement('div');p.className='emo scroll';p.innerHTML=EMOJI.map(x=>`<button>${x}</button>`).join('');document.body.append(p);const r=$('emoBtn').getBoundingClientRect();p.style.left=Math.max(8,Math.min(r.left,innerWidth-p.offsetWidth-8))+'px';p.style.top=Math.max(8,r.top-p.offsetHeight-8)+'px';p.onclick=e=>{const b=e.target.closest('button');if(b){inp.setRangeText(b.textContent,inp.selectionStart,inp.selectionEnd,'end');inp.oninput()}}};
async function startRecord(){
  if(recorder)return;try{
    const st=await navigator.mediaDevices.getUserMedia({audio:true}),chunks=[],type=['audio/ogg;codecs=opus','audio/webm;codecs=opus','audio/mp4'].find(t=>MediaRecorder.isTypeSupported(t)),r=new MediaRecorder(st,type?{mimeType:type}:{});
    recorder=r;r.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
    r.onstop=()=>{st.getTracks().forEach(t=>t.stop());clearInterval(recT);recorder=null;recUi(false);if(recSend&&chunks.length){const t=r.mimeType||'audio/webm';sendFile(new File(chunks,'voice-'+Date.now()+(t.includes('ogg')?'.ogg':t.includes('mp4')?'.m4a':'.webm'),{type:t}),'voice')}};
    const from=Date.now();$('rcT').textContent='0:00';recT=setInterval(()=>$('rcT').textContent=mmss((Date.now()-from)/1000),500);r.start();recUi(true);
  }catch(_){recorder=null;toast('Нет доступа к микрофону. Разрешите его в браузере.')}
}
function recUi(on){$('rc').hidden=!on;$('cr').hidden=on;$('go').classList.toggle('rec',on);sizeInput()}
function stopRecord(send){recSend=send;if(recorder&&recorder.state!=='inactive')recorder.stop()}
$('rcX').onclick=()=>stopRecord(false);

/* ---------- info ---------- */
$('who').onclick=()=>{if($('info').hidden)showInfo();else $('info').hidden=true};$('back').onclick=leave;
$('chatMenu').onclick=()=>{const r=$('chatMenu').getBoundingClientRect(),d=byId(cur);openMenu([{icon:'info',label:'О чате',run:showInfo},...dialogMenu(d),{icon:'close',label:'Закрыть чат',run:leave}],r.right-210,r.bottom+4)};
async function showInfo(){
  const id=cur,d=byId(id),n=contactName(d),el=$('info'),lg=login(d.peer),fact=(v,k,c)=>v===''||v==null?'':c?`<button class="fact" data-copy="${esc(v)}"><b>${esc(v)}</b><small>${k}</small></button>`:`<div class="fact"><b>${esc(v)}</b><small>${k}</small></div>`;
  el.hidden=false;el.scrollTop=0;el.innerHTML=`<div class="infoTop"><button class="ib" data-x aria-label="Закрыть">${icon('close')}</button>О чате</div><div class="card">${avatar(n,d.chat_id||d.id)}<h2>${esc(n)}</h2><p id="inS">&nbsp;</p></div><div class="facts">${fact(lg,'Имя пользователя',1)}${fact(d.chat_id,'ID чата',1)}${fact(d.owner&&d.owner.name,'Подключённый аккаунт')}</div><div id="inM"></div>`;
  try{
    const u='/api/chat?id='+encodeURIComponent(id),[s,j]=await Promise.all([api(u+'&stats=1'),api(u+'&only=media&limit=100')]);if(cur!==id||el.hidden)return;
    $('inS').textContent=[plural(s.stats.total,'сообщение','сообщения','сообщений'),'изменено '+s.stats.edited,'удалено '+s.stats.deleted].join(' · ');
    const ms=j.dialog.messages.reverse().filter(m=>m.media&&m.media.file_id),pics=ms.filter(isPic),fs=ms.filter(m=>kind(m.media)==='document');
    $('inM').innerHTML=(pics.length?`<div class="sec" style="padding-left:20px">Фото и видео</div><div class="grid">${pics.map((m,i)=>`<button data-pic="${i}" aria-label="Открыть">${kind(m.media)==='photo'||m.media.thumb_id?`<img src="${esc(fileUrl(m.media.thumb_id||m.media.file_id))}" loading="lazy" alt="">`:icon('play')}</button>`).join('')}</div>`:'')+(fs.length?`<div class="sec" style="padding-left:20px">Файлы</div><div class="files">${fs.map(m=>fileCard(m)).join('')}</div>`:'')||'<div class="none">Файлов в этом чате нет</div>';
    $('inM').onclick=e=>{const b=e.target.closest('[data-pic]');if(b)openView(pics[Number(b.dataset.pic)],pics)};
  }catch(e){toast('Данные о чате не загрузились: '+e.message)}
}
$('info').addEventListener('click',e=>{if(e.target.closest('[data-x]'))$('info').hidden=true;const c=e.target.closest('[data-copy]');if(c)copy(c.dataset.copy,'Скопировано')});

/* ---------- keyboard, live updates, start ---------- */
addEventListener('keydown',e=>{
  if((e.ctrlKey||e.metaKey)&&e.code==='KeyF'&&cur){e.preventDefault();$('find').hidden=false;$('fq').focus();return}
  if(e.key!=='Escape'||$('dlg').open||$('view').open)return;
  if(closePop())return;if(recorder)stopRecord(false);else if(mode)clearMode();else if(!$('info').hidden)$('info').hidden=true;else if(!$('find').hidden)stopFind();else if($('q').value){$('q').value='';$('q').oninput()}else if(cur)leave();
});
let es=null,live=false,hideT;
function refreshAll(){refreshList();if(cur)fetchChat(cur).then(markRead,()=>{})}
function connect(){
  if(es)return;es=new EventSource('/api/events?'+KEY);
  es.onopen=()=>{live=true;$('net').classList.remove('show');refreshAll()};
  es.onerror=()=>{live=false;$('net').classList.add('show');if(es&&es.readyState===2){es=null;setTimeout(()=>{if(!document.hidden)connect()},5000)}};
  es.onmessage=e=>{if(e.data[0]==='~')return refreshList(e.data.slice(1));refreshList(e.data);if(e.data===cur)fetchChat(cur).then(markRead,()=>{});else{const c=chats.get(e.data);if(c&&c.ready)fetchChat(e.data).catch(()=>{})}};
}
// A tab left in the background disconnects after a minute, so it does not keep the server busy.
document.addEventListener('visibilitychange',()=>{clearTimeout(hideT);if(document.hidden)hideT=setTimeout(()=>{if(es){es.close();es=null;live=false}},60000);else if(es)refreshAll();else connect()});
setInterval(()=>{if(!document.hidden&&!live)refreshAll()},10000);
setInterval(()=>{if(cur)renderHead()},60000);
if(history.state&&history.state.chat)history.replaceState(null,'');
sizeInput();
(async function start(){
  try{await loadList()}catch(e){$('list').innerHTML=`<div class="none">Не удалось загрузить чаты: ${esc(e.message)}</div>`;setTimeout(start,4000);return}
  connect();const want=CFG.s||CFG.id,d=want?dialogs.find(x=>x.short_id===CFG.s&&CFG.s||x.id===CFG.id&&CFG.id):!mobile.matches&&byId(store.getItem('last_chat'));
  if(d)openChat(d.id);else if(want)toast('Чат не найден');
})();
