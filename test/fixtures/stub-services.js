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
  return{rows:[],rowCount:0};
};
globalThis.fetch=async url=>{
  console.log('TELEGRAM '+String(url).split('/').pop());
  if(process.env.STUB_TELEGRAM==='down')throw new TypeError('fetch failed',{cause:{code:'UND_ERR_CONNECT_TIMEOUT'}});
  return new Response(JSON.stringify({ok:true,result:{file_path:'stub'}}));
};
if(process.env.STUB_POOL_ERROR){
  const on=pg.Pool.prototype.on;
  pg.Pool.prototype.on=function(name,fn){
    if(name==='error')setTimeout(()=>this.emit('error',new Error('stub idle disconnect')),50);
    return on.call(this,name,fn);
  };
}
