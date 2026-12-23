// Preloaded into the server under test: replaces Telegram and Postgres.
import pg from 'pg';


pg.Pool.prototype.query=async function(sql,params=[]){
  if(process.env.STUB_DB==='down'&&!/^\s*(create|alter)/i.test(sql))throw new Error('stub database down');
  if(process.env.STUB_DB==='invalid'&&/insert into dialogs/.test(sql))throw Object.assign(new Error('stub invalid data'),{code:'22P02'});
  if(process.env.STUB_DB==='flaky'&&/insert into messages/.test(sql)){
    console.log('SAVE_MESSAGE');
    if(!globalThis.stubFailed){globalThis.stubFailed=true;throw new Error('Connection terminated unexpectedly')}
  }
  if(/connection_user_id/.test(sql))console.log('CHAT_LIST '+JSON.stringify({sql,params}));
  if(/m\.media is not null/.test(sql))console.log('GET_MEDIA '+JSON.stringify({sql,params}));
  if(/insert into restored_media_events/.test(sql))return{rows:[{}],rowCount:1};
  return{rows:[],rowCount:0};
};
globalThis.fetch=async(url,init)=>{
  if(String(url).endsWith('/health')){console.log('WAKE '+url);return new Response('ok')}
  console.log('TELEGRAM '+String(url).split('/').pop());
  if(process.env.STUB_TELEGRAM==='down')throw new TypeError('fetch failed',{cause:{code:'UND_ERR_CONNECT_TIMEOUT'}});
  let body={};try{body=JSON.parse(init?.body)}catch{}
  if(body.chat_id)console.log('SENT '+JSON.stringify(body));
  if(process.env.STUB_OFFLINE&&body.chat_id&&(globalThis.stubTries=(globalThis.stubTries||0)+1)<=Number(process.env.STUB_OFFLINE)){
    console.log('OFFLINE');
    throw new TypeError('fetch failed',{cause:{code:'UND_ERR_CONNECT_TIMEOUT'}});
  }
  if(process.env.STUB_LIMIT&&body.chat_id&&(globalThis.stubSends=(globalThis.stubSends||0)+1)<=Number(process.env.STUB_LIMIT)){
    console.log('LIMITED');
    return new Response(JSON.stringify({ok:false,error_code:429,description:'Too Many Requests: retry after 1',parameters:{retry_after:1}}),{status:429});
  }
  if(body.chat_id)console.log('DELIVERED '+JSON.stringify(body));
  if(process.env.STUB_NOT_STARTED&&String(body.chat_id)===process.env.STUB_NOT_STARTED)return new Response(JSON.stringify({ok:false,error_code:403,description:"Forbidden: bot can't initiate conversation with a user"}),{status:403});
  return new Response(JSON.stringify({ok:true,result:{file_path:'stub'}}));
};
if(process.env.STUB_POOL_ERROR){
  const on=pg.Pool.prototype.on;
  pg.Pool.prototype.on=function(name,fn){
    if(name==='error')setTimeout(()=>this.emit('error',new Error('stub idle disconnect')),50);
    return on.call(this,name,fn);
  };
}
