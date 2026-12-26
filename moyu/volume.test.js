'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const {normalizeLevel,toggleLevel,createController}=require('./web/volume.js')
function clock(){
 let t=0,id=0;const jobs=new Map()
 return {now:()=>t,schedule(fn){jobs.set(++id,fn);return id},cancel(key){jobs.delete(key)},tick(ms){t+=ms;const run=[...jobs.values()];jobs.clear();for(const fn of run)fn()}}
}
test('legacy numeric/string configuration, invalid values and mute restoration',()=>{
 assert.equal(normalizeLevel('85'),85)
 assert.equal(normalizeLevel(0),0)
 assert.equal(normalizeLevel(''),85)
 assert.equal(normalizeLevel(null),85)
 assert.equal(normalizeLevel(NaN,40),40)
 assert.equal(normalizeLevel(140),100)
 assert.equal(normalizeLevel(-5),0)
 assert.equal(normalizeLevel(14.7),15)
 assert.equal(toggleLevel(27,27),0)
 assert.equal(toggleLevel(0,'27'),27)
 assert.equal(toggleLevel(0,0),85)
})
test('playing track ramps smoothly, mute is immediate and unmute ramps',()=>{
 const c=clock(),ctl=createController(85,{...c,duration:100})
 const player={paused:false,volume:1}
 ctl.attach(player);assert.equal(player.volume,.85)
 ctl.setLevel(35);assert.equal(player.volume,.85)
 c.tick(50);assert.equal(player.volume,.6)
 c.tick(50);assert.equal(player.volume,.35)
 ctl.setLevel(0);assert.equal(player.volume,0)
 ctl.setLevel(35);assert.equal(player.volume,0)
 c.tick(100);assert.equal(player.volume,.35)
})
test('retarget and detach cancel stale ramps; new and paused players get exact volume',()=>{
 const c=clock(),ctl=createController(85,{...c,duration:100})
 const player={paused:false},preview={paused:true}
 ctl.attach(player);ctl.attach(preview)
 ctl.setLevel(25);assert.equal(preview.volume,.25)
 c.tick(40);assert.ok(player.volume>.25&&player.volume<.85)
 ctl.setLevel(75)
 const moving=player.volume;c.tick(30);assert.ok(player.volume>moving&&player.volume<.75)
 ctl.detach(player);const detached=player.volume;c.tick(200);assert.equal(player.volume,detached)
 const next={paused:false,volume:1};ctl.attach(next);assert.equal(next.volume,.75)
 ctl.setLevel(15);next.paused=true;ctl.sync(next);assert.equal(next.volume,.15)
 c.tick(100);assert.equal(next.volume,.15)
 assert.equal(preview.volume,.15)
})
