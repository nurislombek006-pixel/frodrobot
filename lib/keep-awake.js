// Render's free plan stops a service after 15 minutes without incoming requests.
// A request to the public address counts as incoming, one to localhost does not.
export function keepAwake(url=process.env.KEEP_AWAKE_URL||process.env.RENDER_EXTERNAL_URL,every=Number(process.env.KEEP_AWAKE_MS)||10*60*1000){
  if(!url)return;
  const target=new URL('/health',url);
  setInterval(async()=>{
    try{
      const r=await fetch(target,{signal:AbortSignal.timeout(30000)});
      await r.text();
      if(!r.ok)console.error('Keep-awake request failed:',r.status);
    }catch(e){console.error('Keep-awake request failed:',e?.cause?.code||e?.message)}
  },every).unref();
  console.log('Keep-awake is on');
}
