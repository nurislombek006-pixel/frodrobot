const pause=ms=>new Promise(r=>setTimeout(r,ms));
const chats=new Map();

// Telegram answers 429 with the number of seconds to wait. Such a message was
// not delivered, so it is sent again instead of being dropped.
export async function withRetry(sendOnce,onLimit=()=>{}){
  for(let attempt=1;;attempt++){
    const result=await sendOnce();
    const wait=Number(result?.parameters?.retry_after);
    if(result?.ok||result?.error_code!==429||!(wait>=0)||attempt>=10)return result;
    onLimit();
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
