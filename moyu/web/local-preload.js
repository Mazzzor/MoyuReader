'use strict'

// Count is the number of FOLLOWING sentences; manual warming also includes
// the current sentence. Memory accounting is deliberately conservative
// (two bytes per code unit of the base64 data URL, not just decoded PCM).
const LocalPreload=(()=>{
 const DEFAULT=3,MAX=12,MAX_ENTRIES=32,MAX_BYTES=48*1024*1024
 function normalizeCount(value){
  if(typeof value!=='number'&&(typeof value!=='string'||!value.trim()))return DEFAULT
  const n=Number(value)
  return Number.isFinite(n)?Math.max(0,Math.min(MAX,Math.round(n))):DEFAULT
 }
 function createBudget(cache,{maxBytes=MAX_BYTES,maxEntries=MAX_ENTRIES}={}){
  const sizes=new WeakMap()
  const bytes=()=>[...cache.values()].reduce((n,p)=>n+(sizes.get(p)||0),0)
  function trim(extraBytes,extraEntries,keep){
   let total=bytes()
   while(total+extraBytes>maxBytes||cache.size+extraEntries>maxEntries){
    const candidate=[...cache.entries()].find(([key])=>!keep.has(key))
    if(!candidate)return false
    total-=sizes.get(candidate[1])||0
    cache.delete(candidate[0])
   }
   return true
  }
  function reserve(keep){return trim(0,1,keep)}
  function admit(key,promise,data,keep){
   if(cache.get(key)!==promise)return true
   keep=new Set(keep);keep.add(key)
   const size=typeof data==='string'?data.length*2:0
   // Do not evict anything for a response which individually cannot fit.
   if(size>maxBytes||!trim(size,0,keep))return false
   sizes.set(promise,size)
   return true
  }
  return {reserve,admit,bytes}
 }
 return {normalizeCount,createBudget,DEFAULT,MAX,MAX_ENTRIES,MAX_BYTES}
})()
if(typeof module!=='undefined'&&module.exports)module.exports=LocalPreload
