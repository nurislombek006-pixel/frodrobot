// With these errors the request never reached Telegram, so repeating it cannot
// deliver the same message twice.
const notConnected=new Set(['UND_ERR_CONNECT_TIMEOUT','ECONNREFUSED','ENOTFOUND','EAI_AGAIN','ENETUNREACH','EHOSTUNREACH']);
// Network failures are returned like Telegram errors, so callers handle both the
// same way and reporting an error to Telegram can never throw a second one.
export function networkError(error){
  const reason=error?.cause?.code||error?.cause?.message||error?.message||String(error);
  return{ok:false,network_error:true,not_connected:notConnected.has(error?.cause?.code),description:`Нет связи с Telegram: ${reason}`};
}

export async function telegramJson(token,method,payload){
  const result=await requestJson(token,method,payload);
  return result?.not_connected?requestJson(token,method,payload):result;
}

async function requestJson(token,method,payload){
  let response,raw;
  try{
    response=await fetch(`https://api.telegram.org/bot${token}/${method}`,{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify(payload)
  });
    raw=await response.text();
  }catch(e){return networkError(e)}
  try{return JSON.parse(raw)}catch{return{ok:false,description:raw||`HTTP ${response.status}`}}
}

export async function telegramFile(token,method,fields,file){
  const form=new FormData();
  for(const [key,value] of Object.entries(fields||{})){
    if(value!==undefined&&value!==null&&value!=='')form.append(key,typeof value==='object'?JSON.stringify(value):String(value));
  }
  form.append(file.field,new Blob([file.buffer],{type:file.mimeType||'application/octet-stream'}),file.fileName||'file');
  let response,raw;
  try{
    response=await fetch(`https://api.telegram.org/bot${token}/${method}`,{method:'POST',body:form});
    raw=await response.text();
  }catch(e){return networkError(e)}
  try{return JSON.parse(raw)}catch{return{ok:false,description:raw||`HTTP ${response.status}`}}
}
