const pause=ms=>new Promise(r=>setTimeout(r,ms));
const chats=new Map();

// Telegram answers 429 with the number of seconds to wait. After that, or when
// Telegram could not be reached, the message was not delivered: send it again.
export async function withRetry(sendOnce,onLimit=()=>{}){
  for(let attempt=1;;attempt++){
    const result=await sendOnce();
    if(result?.ok||attempt>=10)return result;
    let wait;
    if(result?.not_connected)wait=Math.min(2**attempt,60);
    else if(result?.error_code===429){wait=Number(result.parameters?.retry_after);onLimit()}
    if(!(wait>=0))return result;
    await pause(wait*1000+250);
  }
}

// One message at a time per chat keeps the order. After hitting the limit, the
// rest of the backlog goes out at Telegram's pace of about one per second.
export function enqueue(chatId,sendOnce){
  const key=String(chatId);
  const chat=chats.get(key)||{tail:Promise.resolve(),size:0,slow:false};
  chats.set(key,chat);
  chat.size++;
  const run=async()=>{
    try{
      if(chat.slow)await pause(1000);
      return await withRetry(sendOnce,()=>{chat.slow=true});
    }finally{if(--chat.size===0)chats.delete(key)}
  };
  const result=chat.tail.then(run);
  chat.tail=result.catch(()=>{});
  return result;
}

export async function drain(ms){
  const end=Date.now()+ms;
  while(chats.size&&Date.now()<end)await pause(100);
}
