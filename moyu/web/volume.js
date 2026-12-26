'use strict'

// Shared application volume. Keep the user's existing linear 0–100 scale,
// never amplify past unity or touch OS mixer settings.
const ReaderVolume=(()=>{
 const DEFAULT=85
 function numeric(value){
  return typeof value==='number'||typeof value==='string'&&value.trim()!==''?Number(value):NaN
 }
 function normalizeLevel(value,fallback=DEFAULT){
  const n=numeric(value),f=numeric(fallback)
  return Math.round(Math.min(100,Math.max(0,Number.isFinite(n)?n:(Number.isFinite(f)?f:DEFAULT))))
 }
 function toggleLevel(current,previous){
  return normalizeLevel(current)>0?0:(normalizeLevel(previous)||DEFAULT)
 }
 function createController(initial,{now=()=>performance.now(),schedule=fn=>setTimeout(fn,16),cancel=id=>clearTimeout(id),duration=100}={}){
  let level=normalizeLevel(initial)
  const players=new Map()
  function clear(entry){
   entry.generation++
   if(entry.timer!==null)cancel(entry.timer)
   entry.timer=null
  }
  function detach(player){
   const entry=players.get(player)
   if(entry){clear(entry);players.delete(player)}
  }
  function attach(player){
   detach(player)
   player.volume=level/100 // set before assigning the source or calling play()
   players.set(player,{generation:0,timer:null})
  }
  function setLevel(value){
   const next=normalizeLevel(value,level)
   if(next===level)return
   level=next
   const target=level/100
   for(const [player,entry] of players){
    clear(entry)
    const from=player.volume
    // Mute immediately. Paused tracks and newly attached tracks use the
    // exact target so they cannot resume briefly at the previous level.
    if(target===0||player.paused||duration<=0||!Number.isFinite(from)||from===target){
     player.volume=target;continue
    }
    const start=now(),generation=entry.generation
    const step=()=>{
     if(players.get(player)!==entry||entry.generation!==generation)return
     const progress=player.paused?1:Math.min(1,Math.max(0,(now()-start)/duration))
     player.volume=progress===1?target:from+(target-from)*progress
     entry.timer=progress<1?schedule(step):null
    }
    entry.timer=schedule(step)
   }
  }
  // Apply a pending level immediately when an existing paused track resumes.
  function sync(player){
   const entry=players.get(player)
   if(entry){clear(entry);player.volume=level/100}
  }
  return {attach,detach,setLevel,sync}
 }
 return {normalizeLevel,toggleLevel,createController}
})()
if(typeof module!=='undefined'&&module.exports)module.exports=ReaderVolume
