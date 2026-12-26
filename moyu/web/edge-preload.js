'use strict'

// At most one speculative fetch at a time, with a replaceable bounded plan.
// An in-flight fetch may complete and populate its own cache, but it can never
// dispatch a stale plan, invoke its completion callback or control playback.
const EdgePreload=(()=>{
 const LIMIT=3,MAX_LIMIT=13
 const bounded=n=>Number.isInteger(n)?Math.min(MAX_LIMIT,Math.max(0,n)):LIMIT
 function upcoming(parts,at,chapters,chapter,includeCurrent,crossChapter,indexParagraphs,limit=LIMIT){
  limit=bounded(limit)
  const start=at+(includeCurrent?0:1)
  const result=parts.slice(start,start+limit)
  if(crossChapter){
   for(let n=chapter+1;n<chapters.length&&result.length<limit;n++){
    const a=chapters[n]
    for(const paragraph of indexParagraphs(a.lines.length?a.lines:[a.title])){
     for(const text of paragraph.parts){
      result.push(text)
      if(result.length===limit)return result
     }
    }
   }
  }
  return result
 }
 const RETRY_DELAYS=[500,1200]
 function retryable(error){
  const s=String(error).toLowerCase()
  // Do not compound an authorization, configuration, quota or certificate error.
  if(/\b(?:400|401|403|404|405|407|410|422|429)\b|invalid|unauthori[sz]ed|forbidden|permission|authentication|credential|certificate|quota|rate.?limit|denied|无效|不支持|认证|授权|权限|密钥|证书|配额|限流/.test(s))return false
  return /\b(?:408|500|502|503|504)\b|timed?\s*out|timeout|network|offline|connection|socket|io error|broken pipe|temporar|unavailable|dns|超时|网络|连接|断开|中断|未收到音频|空音频/.test(s)
 }
 function createQueue(fetch,{retryDelays=RETRY_DELAYS,limit=LIMIT}={}){
  limit=bounded(limit)
  let plan=null,running=false,wakeDelay=null
  function interruptDelay(){if(wakeDelay)wakeDelay()}
  function cancel(){plan=null;interruptDelay()}
  function replace(items,valid,done=()=>{},retry=()=>{},progress=()=>{}){
   plan={items:items.slice(0,limit).map(text=>({text,retries:0})),valid,done,retry,progress,complete:0}
   interruptDelay();void pump()
  }
  function delay(ms){
   return new Promise(resolve=>{
    function finish(){clearTimeout(timer);if(wakeDelay===finish)wakeDelay=null;resolve()}
    const timer=setTimeout(finish,ms)
    wakeDelay=finish
   })
  }
  async function pump(){
   if(running)return
   running=true
   try{
    while(plan){
     const p=plan
     if(!p.valid()){plan=null;continue}
     if(!p.items.length){plan=null;p.done({complete:p.complete});continue}
     const item=p.items[0]
     let settled,retryMs=null
     try{
      // Even a logical timeout cannot release a native request's single
      // speculative slot: wait for the old invocation before dispatching more.
      const request=fetch(item.text)
      settled=request?.settled
      if(!await (request?.result??request))throw Error('未收到音频')
      if(plan===p){p.items.shift();p.complete++;if(p.valid())p.progress({complete:p.complete})}
     }catch(error){
      if(plan===p){
       if(p.valid()&&retryable(error)&&item.retries<retryDelays.length){
        retryMs=retryDelays[item.retries++]
        p.retry({complete:p.complete,retry:item.retries,max:retryDelays.length,error})
       }else{plan=null;if(p.valid())p.done({complete:p.complete,error})}
      }
     }finally{if(settled)await Promise.resolve(settled).catch(()=>{})}
     if(plan===p&&retryMs!==null&&p.valid())await delay(retryMs)
    }
   }finally{running=false}
  }
  return {replace,cancel}
 }
 return {LIMIT,upcoming,createQueue,retryable}
})()
if(typeof module!=='undefined'&&module.exports)module.exports=EdgePreload
