'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const {upcoming,createQueue,LIMIT,retryable}=require('./web/edge-preload.js')
const {indexParagraphs}=require('./web/reader-core.js')
const chapters=[{title:'第一章',lines:['甲。乙。']},{title:'第二章',lines:['丙。丁。戊。']},{title:'第三章',lines:['己。']}]
const tick=()=>new Promise(r=>setImmediate(r))
test('lookahead is bounded, includes next chapter only when enabled, and uses matching sentence boundaries',()=>{
 const p=['甲。','乙。']
 assert.equal(LIMIT,3)
 assert.deepEqual(upcoming(p,0,chapters,0,false,true,indexParagraphs),['乙。','丙。','丁。'])
 assert.deepEqual(upcoming(p,1,chapters,0,true,true,indexParagraphs),['乙。','丙。','丁。'])
 assert.deepEqual(upcoming(p,0,chapters,0,true,false,indexParagraphs),p)
 assert.deepEqual(upcoming(p,1,chapters,0,false,false,indexParagraphs),[])
 assert.deepEqual(upcoming(['丙。','丁。','戊。'],2,chapters,1,false,true,indexParagraphs),['己。'])
})
test('a replaced/cancelled plan cannot dispatch stale requests or report stale success',async()=>{
 let resolve,finishes=[]
 const started=[]
 const q=createQueue(text=>{started.push(text);return new Promise(r=>{resolve=r})})
 q.replace(['a','b','c'],()=>true,x=>finishes.push(['old',x]))
 assert.deepEqual(started,['a'])
 q.replace(['d','e'],()=>true,x=>finishes.push(['new',x]))
 assert.deepEqual(started,['a'])
 resolve('cached');await tick();assert.deepEqual(started,['a','d'])
 q.cancel();resolve('cached');await tick()
 assert.deepEqual(started,['a','d'])
 assert.deepEqual(finishes,[])
})
test('a permanent prefetch failure stops the speculative chain without retrying',async()=>{
 const started=[];let result
 const q=createQueue(async text=>{started.push(text);if(text==='b')throw Error('HTTP 403 Forbidden');return 'audio'})
 q.replace(['a','b','c','d'],()=>true,x=>result=x)
 await tick()
 assert.deepEqual(started,['a','b'])
 assert.equal(result.complete,1)
 assert.match(String(result.error),/403/)
 q.replace(['fresh'],()=>true,x=>result=x);await tick()
 assert.equal(result.complete,1)
})
test('logical timeout reports failure without releasing the native background slot',async()=>{
 let settle,reported
 const started=[]
 const q=createQueue(text=>{
  started.push(text)
  if(text==='slow')return {result:Promise.reject(Error('timeout')),settled:new Promise(r=>settle=r)}
  return Promise.resolve('audio')
 },{retryDelays:[]})
 q.replace(['slow','unused'],()=>true,x=>reported=x)
 await tick()
 assert.match(String(reported.error),/timeout/)
 q.replace(['fresh'],()=>true,()=>{})
 await tick()
 assert.deepEqual(started,['slow'])
 settle();await tick()
 assert.deepEqual(started,['slow','fresh'])
})
const wait=ms=>new Promise(r=>setTimeout(r,ms))
async function until(f){for(let n=0;n<100;n++){if(f())return;await wait(5)}throw Error('test condition timed out')}
test('transient failure retries the same sentence, then continues',async()=>{
 const started=[];let result,retries=[]
 const q=createQueue(async text=>{
  started.push(text)
  if(text==='a'&&started.length===1)throw Error('网络超时')
  return 'audio'
 },{retryDelays:[1,2]})
 q.replace(['a','b'],()=>true,x=>result=x,x=>retries.push(x.retry))
 await until(()=>result)
 assert.deepEqual(started,['a','a','b'])
 assert.deepEqual(retries,[1])
 assert.equal(result.complete,2)
})
test('continuous transient error makes no more than two retries',async()=>{
 const started=[];let result
 const q=createQueue(async text=>{started.push(text);throw Error('network connection lost')},{retryDelays:[1,2]})
 q.replace(['a','b'],()=>true,x=>result=x)
 await until(()=>result)
 assert.deepEqual(started,['a','a','a'])
 assert.equal(result.complete,0)
 assert.match(String(result.error),/network/)
})
test('cancel or replace interrupts backoff without dispatching another stale request',async()=>{
 const started=[];let retrying=false,done=false
 const q=createQueue(async text=>{started.push(text);if(text==='old')throw Error('timeout');return 'audio'},{retryDelays:[50,100]})
 q.replace(['old'],()=>true,()=>done=true,()=>retrying=true)
 await until(()=>retrying);q.cancel();await wait(70)
 assert.deepEqual(started,['old']);assert.equal(done,false)
 retrying=false
 q.replace(['old'],()=>true,()=>done=true,()=>retrying=true)
 await until(()=>retrying)
 let fresh=false
 q.replace(['fresh'],()=>true,()=>fresh=true)
 await until(()=>fresh);await wait(70)
 assert.deepEqual(started,['old','old','fresh']);assert.equal(done,false)
})
test('a logical transient timeout cannot dispatch a retry until the native request settles',async()=>{
 const started=[];let settle,retrying=false,result
 const q=createQueue(text=>{
  started.push(text)
  if(started.length===1)return {result:Promise.reject(Error('timeout')),settled:new Promise(r=>settle=r)}
  return 'audio'
 },{retryDelays:[1,2]})
 q.replace(['a'],()=>true,x=>result=x,()=>retrying=true)
 await until(()=>retrying);await wait(20)
 assert.deepEqual(started,['a'])
 settle();await until(()=>result)
 assert.deepEqual(started,['a','a']);assert.equal(result.complete,1)
})
test('only recognizable transient failures are retryable',()=>{
 for(const e of ['连接中断','网络超时','HTTP 503','IO error: broken pipe','未收到音频'])assert.ok(retryable(e),e)
 for(const e of ['HTTP 403 Forbidden','HTTP 429','音色无效','invalid configuration','certificate error','unknown failure'])assert.equal(retryable(e),false,e)
})
test('invalidating a live plan prevents all later dispatch and notification',async()=>{
 let current=true,resolve,done=false
 const started=[]
 const q=createQueue(s=>{started.push(s);return new Promise(r=>resolve=r)})
 q.replace(['a','b'],()=>current,()=>done=true)
 current=false;resolve('audio');await tick()
 assert.deepEqual(started,['a'])
 assert.equal(done,false)
})
