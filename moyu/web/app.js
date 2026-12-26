'use strict'
const $=id=>document.getElementById(id),call=window.__TAURI__.core.invoke
const {indexParagraphs,matchesInParagraphs,nextMatch}=ReaderCore
const {upcoming,createQueue}=EdgePreload
const {normalizeLevel,toggleLevel,createController}=ReaderVolume
const state=JSON.parse(localStorage.moyu||'{}'), cfg=state.cfg??={theme:'light',size:23,spacing:1.9,auto:true,follow:true,volume:85,voice:'zh-CN-XiaoxiaoNeural',rate:1}
state.marks??={};state.books??=[];state.progress??={};state.hidden??=[]
const migratedZip=state.provider==='zipvoice'
if(migratedZip){state.provider='omnivoice';state.omni??={preload:state.zip?.preload??3};localStorage.moyu=JSON.stringify(state)}
cfg.volume=normalizeLevel(cfg.volume)
state.volumeBeforeMute=cfg.volume||normalizeLevel(state.volumeBeforeMute)||85
const appVolume=createController(cfg.volume)
let volumeSaveTimer
const save=()=>{clearTimeout(volumeSaveTimer);volumeSaveTimer=undefined;localStorage.moyu=JSON.stringify(state)},msg=s=>{const el=$('status');el.textContent=String(s);el.title=String(s)}
window.addEventListener('pagehide',()=>{if(volumeSaveTimer!==undefined)save()})
const click=(id,fn)=>$(id).onclick=()=>Promise.resolve().then(fn).catch(e=>msg(String(e)))
let multi=false,paused=false,chosen=new Set()
let deadline=0,clockId,chapterStop=false
const trail=[]
function resetTrail(){trail.length=0;$('return').hidden=true}
function remember(){
 if(!book)return
 if(!trail.length||trail.at(-1).c!==c||trail.at(-1).i!==i)trail.push({c,i})
 if(trail.length>30)trail.shift()
 $('return').hidden=false
}
click('return',()=>{
 const last=trail.pop()
 if(last)render(last.c,last.i)
 $('return').hidden=!trail.length
})
function clearSleep(){
 clearInterval(clockId);deadline=0;chapterStop=false
 $('sleep').textContent='定时停止';$('sleep').classList.remove('running')
}
function expired(){
 if(!deadline||Date.now()<deadline)return false
 stop();clearSleep();msg('定时结束，已停止朗读');return true
}
function tick(){
 if(!deadline||expired())return
 const sec=Math.ceil((deadline-Date.now())/1000)
 $('sleep').textContent=Math.floor(sec/60)+' 分 '+String(sec%60).padStart(2,'0')+' 秒后停止'
}
function schedule(min){
 clearSleep();$('clock').close()
 if(!min){if(usingLocal())replanOmniPreload();return}
 $('sleep').classList.add('running')
 if(min===-1){chapterStop=true;$('sleep').textContent='读完本章停止';if(usingLocal())replanOmniPreload();return}
 deadline=Date.now()+min*60000;tick();clockId=setInterval(tick,500);if(usingLocal())replanOmniPreload()
}
click('sleep',()=>$('clock').showModal())
click('cancelClock',()=>$('clock').close())
for(const el of document.querySelectorAll('[data-min]'))el.onclick=()=>schedule(+el.dataset.min)
$('custom').onsubmit=e=>{e.preventDefault();schedule(+$('minutes').value)}
let stack=[],rows=[],book,chap=[],c=0,i=0,parts=[],nodes=[],paragraphs=[],endOffsets=[],version=0,listing=0,playing=false,token=0
let audio=new Audio(),watchdog,skipTimer
appVolume.attach(audio)
const cache=new Map(),edgeRaw=new WeakMap()
const edgeQueue=createQueue(prefetchLoad)
const omniQueue=createQueue(prefetchLoad,{limit:LocalPreload.MAX+1,retryDelays:[]})
const omniBudget=LocalPreload.createBudget(cache)
let manualWarm=false
let omniSerial=Date.now()*1000,omniActive=null,omniPending=null,omniDataReadyToken=-1,omniBudgetLimited=false
const omniReady=new WeakSet()
const omniCfg=()=>({directory:String(state.omni?.directory||''),gpuMode:state.omni?.gpuMode==='eco'?'eco':'resident',voice:String(state.omni?.voice||''),signature:String(state.omni?.signature||''),preload:LocalPreload.normalizeCount(state.omni?.preload)})
const localCount=()=>omniCfg().preload
const localQueue=()=>omniQueue
function cancelLocal(release=false,keepKey=null){
 const active=omniActive,pending=omniPending
 const kept=key=>keepKey instanceof Set?keepKey.has(key):key===keepKey
 if(pending&&(release||!kept(pending.key))){
  omniPending=null;pending.reject(Error('OmniVoice 已取消'))
  if(cache.get(pending.key)===pending.result)cache.delete(pending.key)
 }
 const cancelActive=active&&(release||!kept(active.key))
 if(cancelActive){active.cancelled=true;if(cache.get(active.key)===active.result)cache.delete(active.key)}
 if(cancelActive||release)call('omnivoice_cancel',{requestId:omniSerial}).catch(()=>{})
 updateOmniPreloadStatus()
}
function pumpLocal(){
 if(omniActive||!omniPending)return
 const job=omniActive=omniPending;omniPending=null
 const requestId=++omniSerial
 call('omnivoice_speak',{text:job.text,voice:job.settings.voice,directory:job.settings.directory||'',requestId,resident:job.settings.gpuMode!=='eco'}).then(reply=>{
  if(job.cancelled)throw Error('OmniVoice 已取消')
  const data=typeof reply==='string'?reply:reply?.audio
  if(reply?.fallback){
   if(usingOmni()&&job.settings.directory===omniCfg().directory&&job.settings.voice===omniCfg().voice&&omniCfg().gpuMode!=='eco'){state.omni={...omniCfg(),gpuMode:'eco'};save();syncProvider()}
   if($('speechPanel').open){$('omniGpuMode').value='eco';$('omniStatus').textContent='高速模式失败，已回退低显存模式'}
   if(omniDemoSettings)omniDemoSettings.gpuMode='eco'
   msg('OmniVoice 已回退低显存模式')
  }
  if(typeof data!=='string'||!data.startsWith('data:audio/wav;base64,'))throw Error('OmniVoice 无效音频')
  if(cache.get(job.key)===job.result&&!omniBudget.admit(job.key,job.result,data,localCacheProtected(job.key,job.foreground))){
   cache.delete(job.key)
   if(!job.foreground){omniBudgetLimited=true;updateOmniPreloadStatus();throw Error('OmniVoice 缓存已达 48 MiB 上限')}
  }
  omniReady.add(job.result);job.resolve(data);updateOmniPreloadStatus()
 }).catch(error=>{
  if(String(error).includes('超时')){
   omniQueue.cancel()
   const pending=omniPending
   if(pending){omniPending=null;pending.reject(error);if(cache.get(pending.key)===pending.result)cache.delete(pending.key)}
  }
  job.reject(error)
 }).finally(()=>{omniActive=null;updateOmniPreloadStatus();pumpLocal()})
}
function requestLocal(text,settings,key,foreground){
 if(omniActive&&foreground&&omniActive.key!==key)cancelLocal()
 if(omniPending){
  const old=omniPending;omniPending=null;old.reject(Error('OmniVoice 已取消'));if(cache.get(old.key)===old.result)cache.delete(old.key)
 }
 let resolve,reject
 const result=new Promise((a,b)=>{resolve=a;reject=b})
 omniPending={text,settings,key,result,resolve,reject,cancelled:false,foreground}
 pumpLocal()
 return result
}

function add(items){
 for(const x of items){
 state.hidden=state.hidden.filter(p=>p!==x.path)
 if(!state.books.some(y=>y.path===x.path))state.books.push(x)
 }
 stack=[];save();refresh()
}
async function choose(folder){let paths=await call('pick',{folder});if(paths.length)add(await call('entries',{paths,expand:false}))}
click('add',()=>choose(false));click('start',()=>choose(false));click('folder',()=>choose(true))
window.__TAURI__.event.listen('tauri://drag-drop',async e=>{try{add(await call('entries',{paths:e.payload.paths,expand:false}))}catch(e){msg(String(e))}})
async function refresh(){
 const id=++listing,dir=stack.at(-1)
 try{
 const items=dir?await call('entries',{paths:[dir.path],expand:true}):state.books.slice()
 if(id!==listing)return
 chosen.clear();rows=items.filter(x=>!state.hidden.includes(x.path)).sort((a,b)=>Number(!!b.dir)-Number(!!a.dir)||a.title.localeCompare(b.title,'zh',{numeric:true}))
 $('path').textContent=dir?.title||'我的书架';$('back').disabled=!dir;$('filter').value='';list()
 }catch(e){msg(String(e))}
}
click('refresh',refresh);click('back',()=>{stack.pop();refresh()})
function removeBooks(paths){
 if(!paths.length||!confirm('将 '+paths.length+' 项从书架移除？不会删除原文件。'))return
 const set=new Set(paths)
 state.books=state.books.filter(y=>!set.has(y.path))
 state.hidden=[...new Set([...state.hidden,...paths])]
 version++
 if(paths.some(path=>state.last?.path===path||state.last?.path.startsWith(path+'\\'))){
 stop();clearSleep();resetTrail();clearTimeout(timer);delete state.last;book=null;chap=[];parts=[];nodes=[];paragraphs=[];endOffsets=[]
 $('text').replaceChildren();$('title').textContent='我的阅读空间';$('title').title='我的阅读空间';$('toc').replaceChildren(new Option('章节目录'))
 controls(false);msg('已移出书架，原文件和阅读记录仍保留')
 }
 chosen.clear();save();refresh()
}
click('batch',()=>{multi=!multi;chosen.clear();$('all').hidden=$('remove').hidden=!multi;$('batch').textContent=multi?'取消':'多选';list()})
click('all',()=>{for(const b of $('list').querySelectorAll('input')){b.checked=true;chosen.add(b.value)}})
click('remove',()=>removeBooks([...chosen]))
function list(){
 $('list').replaceChildren()
 for(const x of rows){
 if(!x.title.toLowerCase().includes($('filter').value.toLowerCase()))continue
 const row=document.createElement('div'),btn=document.createElement('button'),del=document.createElement('button')
 row.className='item';btn.title=x.path;btn.textContent=(x.dir?'▸  ':'')+x.title.replace(/\.txt$/i,'')
 if(x.path===book?.path)btn.className='selected'
 const p=state.progress[x.path]
 if(p&&!x.dir){const s=document.createElement('small');s.textContent=summary(p);btn.append(s)}
 btn.onclick=()=>{if(x.dir){stack.push(x);refresh()}else openBook(x)}
 del.textContent='×';del.title='从书架移除，不删除文件';del.onclick=()=>removeBooks([x.path])
 if(multi){
 const box=document.createElement('input');box.type='checkbox';box.value=x.path;box.checked=chosen.has(x.path)
 box.onchange=()=>box.checked?chosen.add(x.path):chosen.delete(x.path)
 btn.onclick=()=>box.click();row.append(box,btn)
 }else row.append(btn,del);$('list').append(row)
 }
}
$('filter').oninput=list
click('migrate',async()=>{
 const old=await call('legacy');if(!old)return msg('未找到旧版 library.db')
 for(const b of old.books)state.progress[b.path]??={c:b.c,i:b.i}
 const dir=old.settings.novel_dir
 add(dir?[{path:dir,title:dir.split(/[\\/]/).pop()||dir,dir:true},...old.books]:old.books)
 msg('已合并旧版书架：'+old.books.length+' 本，保留新版已有进度')
})
function parse(s){
 const lines=s.split(/\r\n?|\n/).map(x=>x.trim()).filter(Boolean),out=[]
 const heads=lines.flatMap((x,j)=>/^(第[零〇一二三四五六七八九十百千万两0-9]+[章节回卷集部篇]|序章|楔子|引子|前言|后记|尾声|番外)/.test(x)?[j]:[])
 if(heads.length>=2){
 if(heads[0])out.push({title:'开篇',lines:lines.slice(0,heads[0])})
 heads.forEach((n,k)=>out.push({title:lines[n].slice(0,60),lines:lines.slice(n+1,heads[k+1]??lines.length)}))
 }else{
 let len=0
 for(const line of lines)for(const piece of line.match(/.{1,3000}/gsu)||[]){
 if(!len||len+piece.length>3000){out.push({title:'第 '+(out.length+1)+' 节',lines:[]});len=0}
 out.at(-1).lines.push(piece);len+=piece.length+1
 }}
 return out
}
async function openBook(x){
 const v=++version;clearTimeout(timer);stop();msg('正在打开…')
 try{
 const data=await call('read_book',{path:x.path});if(v!==version)return
 const result=parse(data);if(!result.length)throw Error('文件没有可读正文')
 let total=0
 for(const a of result){a.start=total;total+=a.lines.length?a.lines.reduce((n,t)=>n+t.length,0):a.title.length}
 result.total=total
 clearSleep();resetTrail();book=x;chap=result;state.last=x;controls(true);$('title').textContent=x.title.replace(/\.txt$/i,'');$('title').title=$('title').textContent
 $('toc').replaceChildren(...chap.map((a,n)=>new Option(a.title,n)))
 const p=state.progress[x.path];render(p?.c||0,p?.i||0);list()
 }catch(e){if(v===version)msg(String(e))}
}
function render(n,pos=0,preserveLocal=false,resumeLocal=false){
 if(!chap[n])n=0;clearTimeout(timer);pos=Math.max(0,pos)
 if(chapterStop&&n!==c)clearSleep()
 const a=chap[n],indexed=[...indexParagraphs(a.lines.length?a.lines:[a.title])]
 if(preserveLocal)stop(false)
 else if(usingLocal()){
  const target=indexed.find(p=>pos<p.offset+p.parts.length)
  stopForNavigation(target?.parts[Math.max(0,pos-target.offset)]??indexed.at(-1)?.parts.at(-1),resumeLocal)
 }else stop()
 c=n;$('toc').value=n;parts=[];nodes=[];endOffsets=[]
 const h=document.createElement('h2');h.textContent=a.title;$('text').replaceChildren(h)
 paragraphs=indexed
 for(const paragraph of paragraphs){
 const p=document.createElement('p')
 for(const t of paragraph.parts){
 const span=document.createElement('span'),at=parts.length;span.textContent=t;parts.push(t);nodes.push(span);p.append(span)
 endOffsets.push((endOffsets.at(-1)||0)+t.length)
 span.onclick=()=>{stopForNavigation(t);mark(at,false)};span.ondblclick=()=>play()
 }
 $('text').append(p)
 }
 $('prev').disabled=!n;$('next').disabled=n===chap.length-1;programScroll(()=>$('page').scrollTop=0);mark(Math.min(pos,parts.length-1),pos>0)
}
function mark(n,scroll=true){
 if(!nodes[n])return
 nodes[i]?.classList.remove('active');i=n;nodes[i].classList.add('active')
 if(scroll){const r=nodes[i].getBoundingClientRect(),v=$('page').getBoundingClientRect();if(r.top<v.top+12||r.bottom>v.bottom-12)programScroll(()=>nodes[i].scrollIntoView({block:'center'}))}
 clearTimeout(timer)
 const pct=Math.floor(1000*(chap[c].start+endOffsets[i])/chap.total)/10
 $('progress').value=pct;$('percent').textContent='全书 '+pct+'%  ·  '+(c+1)+' / '+chap.length+' 章'
 state.progress[book.path]={c,i,pct};save();pinLabel()
 const brief=document.querySelector('#list .selected small')
 if(brief&&brief.parentElement.title===book.path)brief.textContent=summary(state.progress[book.path])
 msg(chap[c].title+'  ·  '+(c+1)+' / '+chap.length+' 章  ·  '+(i+1)+' / '+parts.length+' 句')
 updateOmniPreloadStatus()
}
function jump(n,failed=false,automatic=false){if(!chap[n])return;const resume=playing;render(n,0,automatic,resume);if(resume)play(0,failed,true)}
$('toc').onchange=()=>{remember();jump(+$('toc').value)}
click('prev',()=>jump(c-1));click('next',()=>jump(c+1))
function move(delta){const resume=playing,at=Math.min(parts.length-1,Math.max(0,i+delta));stopForNavigation(parts[at],resume);mark(at);if(resume)play(0,false,true)}
click('before',()=>move(-1));click('after',()=>move(1))
function stopForNavigation(target,resume=false){
 if(!usingLocal())return stop()
 stop(false)
 cancelLocal(false,resume&&target!==undefined?audioKey(target):null)
}
function stop(releaseLocal=true){
 omniDataReadyToken=-1
 stopPreload();if(releaseLocal&&usingLocal())cancelLocal(true)
 clearTimeout(watchdog);clearTimeout(skipTimer)
 audio.onended=audio.onerror=audio.ontimeupdate=null
 clearTimeout(timer);paused=false;token++;playing=false;audio.pause();$('play').textContent='▶ 朗读'}
function audioKey(t){return usingOmni()?JSON.stringify(['omnivoice','http://127.0.0.1:7861','omnivoice',omniCfg().directory,omniCfg().voice,omniCfg().signature,t]):usingApi()?JSON.stringify(['api',state.api.endpoint,state.api.model,state.api.voice,state.api.format,t]):JSON.stringify([t,cfg.voice,cfg.rate])}
function localCacheProtected(key,foreground){
 const keep=new Set([key,omniActive?.key,omniPending?.key].filter(x=>x!==undefined))
 if(!foreground&&usingLocal()){
  const ranked=preloadPlan(true).map(audioKey),at=ranked.indexOf(key)
  for(const k of ranked.slice(0,at<0?1:at))keep.add(k)
 }
 return keep
}
function load(t,foreground=true){
 const key=audioKey(t),local=usingLocal()
 if(!cache.has(key)){
 let retain=true
 if(local){
  retain=omniBudget.reserve(localCacheProtected(key,foreground))
  if(!retain&&!foreground){omniBudgetLimited=true;updateOmniPreloadStatus();return Promise.reject(Error('本地语音预加载缓存已达上限'))}
 }else if(cache.size>=32)cache.delete(cache.keys().next().value)
 const text=t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
 let timeout
 let req
 if(usingLocal())req=requestLocal(t,omniCfg(),key,foreground)
 else if(usingApi())req=modelAudio(state.api,t,sessionKey)
 else{
 const raw=call('speak',{text,voice:cfg.voice,rate:Math.round((cfg.rate-1)*100)})
 req=Promise.race([raw,
 new Promise((_,reject)=>{timeout=setTimeout(()=>reject('网络超时，请检查连接后重试'),20000)})
 ]).then(data=>{if(!data)throw Error('未收到音频');return data}).finally(()=>clearTimeout(timeout))
 edgeRaw.set(req,raw)
 }
 if(retain)cache.set(key,req)
 req.catch(()=>{if(cache.get(key)===req)cache.delete(key);if(local)updateOmniPreloadStatus()})
 if(!retain)return req
 }
 const req=cache.get(key)
 if(local&&foreground){
  for(const job of [omniActive,omniPending])if(job?.key===key&&job.result===req)job.foreground=true
 }
 return req
}
// A JS timeout does not cancel a native invocation. Keep the speculative slot
// occupied until that invocation actually finishes; never pile up timed-out
// background requests. Foreground playback retains its own timeout/retry path.
function prefetchLoad(text){
 const req=load(text,false)
 return {result:req,settled:edgeRaw.get(req)}
}
function canCross(){return !!cfg.auto&&!chapterStop}
function allowPreload(){return !deadline||deadline-Date.now()>1500}
function preloadPlan(includeCurrent){
 const limit=usingLocal()?localCount()+(includeCurrent?1:0):3
 return upcoming(parts,i,chap,c,includeCurrent,canCross(),indexParagraphs,limit)
}
function updateOmniPreloadStatus(){
 const label=$('omniPreloadProgress')
 if(!usingLocal()||!parts.length){label.hidden=true;return}
 label.hidden=false
 const count=localCount(),items=preloadPlan(false)
 const ready=items.filter(t=>{const req=cache.get(audioKey(t));return req&&omniReady.has(req)}).length
 label.textContent=count?'预载 '+ready+'/'+items.length+(omniBudgetLimited?' · 缓存满':''):'预载 关闭'
 label.title='已缓存 '+ready+' / 本位置后续 '+items.length+' 句；设置 '+count+' 句。单路合成，缓存最多32条/预计48 MiB。'+(omniBudgetLimited?' 预算已满，滚动朗读后继续补充。':'')
}
function autoPreload(id){
 if(usingApi()||!playing||!allowPreload())return
 const local=usingLocal(),count=local?localCount():3,items=preloadPlan(false)
 const queue=local?localQueue():edgeQueue
 if(local)omniBudgetLimited=false
 if(!count||!items.length){queue.cancel();if(local)updateOmniPreloadStatus();return}
 const cross=canCross(),key=audioKey(parts[i])
 queue.replace(items,()=>id===token&&playing&&!usingApi()&&usingLocal()===local&&(!local||localCount()===count)&&canCross()===cross&&audioKey(parts[i])===key&&allowPreload())
 if(local)updateOmniPreloadStatus()
}
function replanOmniPreload(){
 if(!usingLocal())return
 const warming=manualWarm
 omniBudgetLimited=false;omniQueue.cancel()
 if(warming){manualWarm=false;updateWarmButton()}
 const keep=new Set()
 if(parts.length&&(playing||paused||warming)){
  keep.add(audioKey(parts[i]))
  if(playing||warming)for(const t of preloadPlan(false))keep.add(audioKey(t))
 }
 // Matching in-flight jobs remain valid; a larger window resumes the same
 // promise instead of stopping or restarting the native model.
 cancelLocal(false,keep)
 if(playing&&omniDataReadyToken===token)autoPreload(token)
 updateOmniPreloadStatus()
}
function updateWarmButton(){
 $('warmEdge').disabled=$('provider').value!=='edge'||usingApi()||usingLocal()||!parts.length||playing||paused||manualWarm||speechApplying!==null
 $('warmOmni').disabled=$('provider').value!=='omnivoice'||!usingOmni()||!parts.length||playing||paused||manualWarm||speechApplying!==null
 $('warmOmni').textContent=LocalPreload.normalizeCount($('omniPreloadCount').value)?'提前加载当前及后续':'提前加载当前位置'
}
function cancelManualWarm(){
 if(!manualWarm)return
 edgeQueue.cancel();omniQueue.cancel();if(usingLocal())cancelLocal();manualWarm=false;updateWarmButton()
 $('speechHint').textContent='已停止提前加载'
}
function stopPreload(){
 edgeQueue.cancel();omniQueue.cancel()
 cancelManualWarm()
}
function advance(id,failed=false){
 if(id!==token||!playing||expired())return
 if(i+1<parts.length){mark(i+1,cfg.follow);play(0,failed,true)}
 else if(!chapterStop&&cfg.auto&&chap[c+1])jump(c+1,failed,true)
 else{stop();clearSleep();msg(failed?'末句朗读失败，已到本章结尾':'已读完本章')}
}
let attempt=0,previousFailed=false
function skipFailed(id,error){
 if(id!==token||!playing||expired())return
 // Invalidate both the media error and its matching rejected play promise.
 stop()
 const pending=token,why=String(error)
 cache.delete(audioKey(parts[i]))
 if(usingApi()||usingLocal()){
  msg('模型朗读失败，已保留当前句：'+why)
  return
 }
 playing=true
 $('play').textContent='■ 取消'
 const current=()=>pending===token&&playing&&!expired()
 const retry=(delay,n)=>{skipTimer=setTimeout(()=>{if(current())play(n,previousFailed)},delay)}
 if(attempt<2){
  msg('第 '+(i+1)+' 句重试 '+(attempt+1)+'/2 · '+why)
  retry([600,1600][attempt],attempt+1)
  return
 }
 // A second consecutive failure is more likely an outage than a bad sentence.
 const waitForService=()=>{
  msg('连续失败，保留当前句，10 秒后重试 · '+why)
  retry(10000,2)
 }
 if(previousFailed)return waitForService()
 skipTimer=setTimeout(async()=>{
  if(!current())return
  const next=parts[i+1]
  if(next){
   msg('正在检查下一句能否朗读…')
   try{
    if(!await load(next))throw Error('空音频')
   }catch{
    if(current())waitForService()
    return
   }
  }
  if(current())advance(pending,true)
 },400)
}
function watch(id){
 if(id!==token||!playing)return
 clearTimeout(watchdog)
 watchdog=setTimeout(()=>skipFailed(id,'音频播放无响应'),12000)
}
async function play(n=0,afterFailure=false,continuing=false){
 attempt=n;previousFailed=afterFailure
 if(!parts.length)return msg('请先打开小说')
 stop(false);const id=token,local=usingLocal();playing=true;$('play').textContent=local?'■ 取消':'Ⅱ 暂停';msg(usingOmni()?'正在加载或合成 OmniVoice 语音…':'正在合成语音…')
 try{
 const data=await load(parts[i]);if(token!==id||expired())return
 if(!data)throw Error('未收到音频')
 if(local){
  omniDataReadyToken=id
  // Start the bounded window immediately, overlapping media setup. Only an
  // explicit short start may reserve the next audio; automatic advancing must
  // never introduce artificial per-sentence delays.
  autoPreload(id)

 }
 $('play').textContent='Ⅱ 暂停'
 appVolume.detach(audio)
 const player=audio=new Audio()
 appVolume.attach(player)
 player.onended=()=>advance(id)
 player.onerror=()=>skipFailed(id,player.error?.message||'音频解码失败')
 let lastTime=0
 player.ontimeupdate=()=>{if(player.currentTime>lastTime){lastTime=player.currentTime;watch(id)}}
 watch(id)
 player.src=usingApi()||usingLocal()?data:'data:audio/mpeg;base64,'+data
 player.playbackRate=usingApi()||usingLocal()?Number(cfg.rate):1
 await player.play();if(id!==token||!playing||expired())return
 mark(i,cfg.follow)
 if(!usingApi()&&!local)autoPreload(id)
 else if(usingApi()&&state.api.prefetch&&parts[i+1]&&allowPreload())load(parts[i+1])
 }catch(e){skipFailed(id,e)}
}
click('play',async()=>{
 if(expired())return
 if(playing&&!audio.paused){clearTimeout(watchdog);playing=false;paused=true;stopPreload();if(usingLocal())cancelLocal();audio.pause();$('play').textContent='▶ 继续';return}
 if(paused){
 const id=token;paused=false;playing=true;$('play').textContent='Ⅱ 暂停'
 watch(id)
 try{appVolume.sync(audio);await audio.play();if(id===token&&playing&&!usingApi())autoPreload(id)}catch(e){skipFailed(id,e)}
 return
 }
 if(playing){stop();msg('已取消本次朗读')}else await play()
})
function setVoices(extra=[]){
 const map={Xiaoxiao:'晓晓',Yunxi:'云希',Xiaoyi:'晓伊',Yunjian:'云健',Yunyang:'云扬',Yunxia:'云夏'}
 const names=new Set([...Object.keys(map).map(x=>'zh-CN-'+x+'Neural'),cfg.voice,...extra])
 $('voice').replaceChildren(...Array.from(names,x=>new Option(map[x.slice(6,-6)]||x.replace('Neural',''),x)));$('voice').value=cfg.voice
}
setVoices();$('voice').onfocus=()=>call('voices').then(setVoices).catch(()=>{})
for(const x of [.5,.75,1,1.1,1.25,1.5,1.75,2])$('rate').add(new Option(x+'×',x))
function syncVolumeUI(){
 const label=cfg.volume+'%',muted=cfg.volume===0
 for(const [rangeId,outId,muteId] of [['volume','volumeValue','mute'],['previewVolume','previewVolumeValue','previewMute']]){
  const range=$(rangeId),button=$(muteId)
  range.value=cfg.volume;range.setAttribute('aria-valuetext',label)
  $(outId).textContent=label
  button.textContent=muted?'恢复':'静音'
  button.setAttribute('aria-pressed',String(muted))
  button.setAttribute('aria-label',muted?'恢复音量':'静音')
  button.title=muted?'恢复上次音量':'静音'
 }
}
function setVolume(value,commit=true){
 const level=normalizeLevel(value,cfg.volume),changed=level!==cfg.volume
 if(changed){
  cfg.volume=level
  if(level>0)state.volumeBeforeMute=level
  appVolume.setLevel(level);syncVolumeUI()
 }
 if(commit){if(changed||volumeSaveTimer!==undefined)save()}
 else if(changed){clearTimeout(volumeSaveTimer);volumeSaveTimer=setTimeout(save,150)}
}
function toggleVolume(){setVolume(toggleLevel(cfg.volume,state.volumeBeforeMute))}
for(const id of ['volume','previewVolume']){
 const el=$(id)
 el.oninput=()=>setVolume(el.value,false)
 el.onchange=()=>setVolume(el.value)
}
click('mute',toggleVolume);click('previewMute',toggleVolume);syncVolumeUI()
function style(){programScroll(()=>{document.body.dataset.theme=cfg.theme;$('text').style.fontSize=cfg.size+'px';$('text').style.lineHeight=cfg.spacing;void $('page').offsetHeight})}
for(const k of Object.keys(cfg)){
 if(k==='volume')continue
 const el=$(k);if(!el)continue
 const prop=el.type==='checkbox'?'checked':'value';el[prop]=cfg[k]
 el.oninput=()=>{cfg[k]=el[prop];style();save();if(k==='auto'&&usingLocal())replanOmniPreload();if(['voice','rate'].includes(k)){if(usingLocal()&&k==='rate'){audio.playbackRate=Number(cfg.rate)}else{if(playing)play();else stopPreload();if(paused)stop()}}}
}
click('setting',()=>$('prefs').showModal());click('done',()=>$('prefs').close())
click('focus',()=>programScroll(()=>{$('focus').textContent=document.body.classList.toggle('focus')?'退出专注':'专注';void $('page').offsetHeight}))
function find(){
 const q=$('query').value.trim();if(!q)return $('query').focus()
 if(!parts.length)return msg('请先打开小说')
 const n=nextMatch(paragraphs,q,i)
 if(n<0)return msg('本章没有找到该内容')
 if(n!==i)remember()
 stopForNavigation(parts[n]);mark(n)
}
click('find',find);$('query').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)find()}
document.onkeydown=e=>{
 if(document.querySelector('dialog[open]'))return
 const editable=e.isComposing||e.target.isContentEditable||e.target.closest?.('input,select,textarea,[contenteditable]:not([contenteditable="false"]),[role="textbox"]')
 if(!editable&&e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&['ArrowUp','ArrowDown'].includes(e.key))setVolume(cfg.volume+(e.key==='ArrowUp'?5:-5))
 else if(!editable&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&!e.shiftKey&&e.key.toLowerCase()==='m')toggleVolume()
 else if(e.altKey&&e.key==='ArrowLeft'&&trail.length)$('return').click()
 else if(e.ctrlKey&&e.key.toLowerCase()==='d')togglePin()
 else if(e.ctrlKey&&e.shiftKey&&e.key.toLowerCase()==='f')drawer(true)
 else if(e.key==='F11'||(e.key==='Escape'&&document.body.classList.contains('focus')))$('focus').click()
 else if(e.ctrlKey&&e.key==='f')$('query').focus()
 else if(e.ctrlKey&&e.key==='l')$('toc').focus()
 else if(e.key==='F3')find()
 else if(e.target.matches('input,select,textarea')||e.ctrlKey||e.altKey||e.metaKey)return
 else if(e.key==='ArrowLeft')jump(c-1)
 else if(e.key==='ArrowRight')jump(c+1)
 else if(e.code==='Space'&&e.target===document.body)$('play').click()
 else return;e.preventDefault()
}
let timer,ignoredScrollTop=null,ignoreScrollUntil=0
// Scrollbar, wheel, touch and keyboard all generate scroll events; navigation
// and audio-follow scrolls must not replace an explicitly selected sentence.
function programScroll(action){clearTimeout(timer);ignoreScrollUntil=performance.now()+220;action();ignoredScrollTop=$('page').scrollTop}
function beginUserScroll(){ignoreScrollUntil=0;ignoredScrollTop=null}
for(const name of ['wheel','pointerdown','touchstart'])$('page').addEventListener(name,beginUserScroll,{passive:true})
document.addEventListener('keydown',e=>{if(!e.altKey&&!e.ctrlKey&&!e.metaKey&&(e.target===$('page')||e.target===document.body)&&['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(e.key))beginUserScroll()},true)
$('page').onscroll=()=>{
 const actual=$('page').scrollTop
 if(performance.now()<ignoreScrollUntil||(ignoredScrollTop!==null&&Math.abs(actual-ignoredScrollTop)<1)){ignoredScrollTop=actual;return}
 ignoredScrollTop=null;clearTimeout(timer)
 if(playing||paused||!nodes.length)return
 timer=setTimeout(()=>{if(playing||paused||!nodes.length)return
  const top=$('page').getBoundingClientRect().top
  const idx=nodes.findIndex(x=>x.getBoundingClientRect().bottom>top+8)
  if(idx>=0&&idx!==i)mark(idx,false)
 },450)
}

function controls(open){
 if(!open)$('omniPreloadProgress').hidden=true
 $('empty').hidden=open
 for(const id of ['nav','tools','progress'])$(id).hidden=!open
 for(const id of ['play','sleep','before','after','marks','whole','find','toc','query'])$(id).disabled=!open
}
function summary(p){return (p.pct==null?'':p.pct+'% · ')+'第 '+(p.c+1)+' 章 · 第 '+(p.i+1)+' 句'}
function pins(){return state.marks[book.path]??=[]}
function here(x){return x.c===c&&x.i===i}
function pinLabel(){$('pin').textContent=pins().some(here)?'✓ 已加书签':'＋ 添加书签'}
function togglePin(){
 if(!book)return
 const a=pins(),n=a.findIndex(here)
 if(n<0)a.unshift({c,i,text:parts[i]});else a.splice(n,1)
 save();pinLabel()
}
function* matches(q){
 for(let n=0;n<chap.length;n++){
 const chapter=chap[n]
 if(chapter.title.includes(q))yield {c:n,i:0,text:chapter.title}
 for(const hit of matchesInParagraphs(indexParagraphs(chapter.lines),q))yield {c:n,...hit}
 }
}
let iterator,term=''
function more(){
 const el=$('hits')
 for(let k=0;k<50;k++){
 const {value:x,done}=iterator.next()
 if(done){$('more').hidden=true;if(!el.childElementCount)el.textContent=term?'没有找到匹配内容':'还没有书签，按 Ctrl+D 收藏当前句。';return}
 const row=document.createElement('div'),btn=document.createElement('button'),label=document.createElement('small')
 row.className='row';label.textContent=(chap[x.c]?.title||'章节已变更')+' · 第 '+(x.i+1)+' 句';btn.append(label)
 if(term){
 const at=x.index??x.text.indexOf(term),hit=document.createElement('mark')
 hit.textContent=term;btn.append(x.text.slice(0,at),hit,x.text.slice(at+term.length))
 }else btn.append(x.text)
 btn.onclick=()=>{$('drawer').close();if(c!==x.c||i!==x.i)remember();render(x.c,x.i);list()}
 row.append(btn)
 if(!term){
 const del=document.createElement('button');del.textContent='移除'
 del.onclick=()=>{pins().splice(pins().indexOf(x),1);save();pinLabel();results(false)}
 row.append(del)
 }
 el.append(row)
 }
 $('more').hidden=false
}
function results(search){
 $('hits').replaceChildren();$('more').hidden=true
 term=search?$('keyword').value.trim():''
 if(search&&!term){$('hits').textContent='输入关键词后按回车，搜索全书。';return}
 iterator=search?matches(term):pins().values();more()
}
function drawer(search){
 if(!book)return
 $('heading').textContent=search?'全书搜索':'本书书签'
 $('keyword').hidden=!search;$('keyword').value=$('query').value
 $('drawer').showModal();results(search)
 if(search){$('keyword').focus();$('keyword').select()}
}
$('keyword').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)results(true)}
click('pin',togglePin);click('marks',()=>drawer(false));click('whole',()=>drawer(true))
click('more',more);click('closeDrawer',()=>$('drawer').close())


let sessionKey='',demoPlayer=null,demoId=0,omniDemo=false,omniDemoSettings=null
const usingApi=()=>state.provider==='api'
const usingOmni=()=>state.provider==='omnivoice'
const usingLocal=usingOmni
function modelAudio(settings,text,key){
 return call('model_speech',{endpoint:settings.endpoint,model:settings.model,voice:settings.voice,format:settings.format,key,text})
}
function syncProvider(){
 $('engine').textContent=usingOmni()?'OmniVoice 本地 ▾':usingApi()?'语音 API ▾':'微软 Edge ▾'
 $('voice').hidden=usingApi()||usingLocal()
 $('apiVoiceName').hidden=!usingApi()&&!usingLocal()
 $('apiVoiceName').textContent=usingOmni()?(omniCfg().voice||'自动音色')+' · GPU':state.api?.voice||''
 $('apiVoiceName').title=usingOmni()?'OmniVoice 本地 Studio':state.api?.model||''
 updateOmniPreloadStatus()
}
function resetPreview(){
 cancelManualWarm()
 if(omniDemo){const keep=usingOmni()&&!omniActive&&omniDemoSettings?.directory===omniCfg().directory&&omniDemoSettings?.gpuMode===omniCfg().gpuMode;if(!keep)cancelLocal(true);omniDemo=false;omniDemoSettings=null}
 demoId++
 if(demoPlayer){demoPlayer.pause();appVolume.detach(demoPlayer)}
 demoPlayer=null
 $('preview').disabled=false
}
function updateProtocol(){
 const realtime=$('modelName').value.trim()==='qwen-audio-3.1-realtime-flash'
 $('qwenNote').hidden=!realtime
 $('format').parentElement.hidden=realtime
}
click('qwenPreset',()=>{
 const base='https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1'
 if($('endpoint').value.trim().replace(/\/$/,'')!==base)$('secret').value=''
 $('endpoint').value=base
 $('modelName').value='qwen-audio-3.1-realtime-flash'
 $('speaker').value='longanfengyue_v3.1'
 editProvider()
})
$('modelName').oninput=()=>{invalidateSpeechApply();resetPreview();updateProtocol()}
function editProvider(){
 invalidateSpeechApply(false);omniCheckId++
 updateProtocol()
 resetPreview()
 $('apiFields').hidden=$('provider').value!=='api'
 $('edgeFields').hidden=$('provider').value!=='edge'
 $('omniFields').hidden=$('provider').value!=='omnivoice'
 updateWarmButton()
 $('speechHint').textContent=$('provider').value==='edge'?(usingApi()||usingLocal()?'先保存并切换到微软 Edge，再提前加载。':'使用微软在线音色，无需填写接口。'):''
 if($('provider').value==='omnivoice')void checkOmni()
}
function openSpeech(){
 $('provider').value=state.provider||'edge'
 const o=omniCfg();$('omniDirectory').value=o.directory;$('omniGpuMode').value=o.gpuMode;$('omniPreloadCount').value=o.preload;setOmniVoices([],o.voice)
 const s=state.api||{}
 $('endpoint').value=s.endpoint||''
 $('secret').value=sessionKey
 $('modelName').value=s.model||''
 $('speaker').value=s.voice||''
 $('format').value=s.format||'mp3'
 $('prefetch').checked=!!s.prefetch
 editProvider()
 $('speechPanel').showModal()
}
let omniCheckId=0,omniPrepareId=null
function cancelOmniPrepare(){if(omniPrepareId!==null){const id=omniPrepareId;omniPrepareId=null;call('omnivoice_cancel',{requestId:id}).catch(()=>{})}}
function setOmniVoices(voices,selected){
 const values=[new Option('自动音色（每句可能不同）',''),...voices.map(v=>new Option(v.name===v.id?v.name:v.name+' · '+v.id,v.id))]
 if(selected&&!voices.some(v=>v.id===selected))values.push(new Option('已选：'+selected+'（请刷新验证）',selected))
 $('omniVoice').replaceChildren(...values);$('omniVoice').value=selected||''
}
async function checkOmni(){
 const id=++omniCheckId
 $('omniStatus').textContent='正在检查本地 Studio…'
 try{const info=await call('omnivoice_status',{directory:$('omniDirectory').value});if(id===omniCheckId&&$('provider').value==='omnivoice'&&$('speechPanel').open){
 if(info.directory)$('omniDirectory').value=info.directory
 setOmniVoices(info.voices||[],$('omniVoice').value);$('omniStatus').textContent=info.service===false?'本地安装已就绪 · 保存并使用或试听时启动，不加载模型':('服务已连接 · '+(info.owned?'墨雨自有 · ':'复用已有服务 · ')+(info.loaded?(info.warmed?'模型已加载并预热':'模型已加载'):'首次生成时加载')+' · '+(info.dtype||'待加载')+' · '+(info.steps||'默认')+' 步'+(info.offload===false?' · GPU驻留':info.offload===true?' · 低显存':'')+(!info.owned?' · 外部模式由Studio管理':''))
 }return info}catch(e){if(id===omniCheckId&&$('speechPanel').open&&$('provider').value==='omnivoice')$('omniStatus').textContent=String(e);return null}
}
click('omniCheck',checkOmni)
click('omniBrowse',async()=>{const serial=speechApplyId;const paths=await call('pick',{folder:true});if(paths.length&&serial===speechApplyId&&$('speechPanel').open&&$('provider').value==='omnivoice'){invalidateSpeechApply();resetPreview();$('omniDirectory').value=paths[0];await checkOmni()}})
click('omniAuto',()=>{invalidateSpeechApply();resetPreview();$('omniDirectory').value='';return checkOmni()})
function getOmniSettings(){return {directory:$('omniDirectory').value,gpuMode:$('omniGpuMode').value==='eco'?'eco':'resident',voice:$('omniVoice').value,preload:LocalPreload.normalizeCount($('omniPreloadCount').value)}}
for(const id of ['omniVoice','omniGpuMode','omniPreloadCount'])$(id).onchange=()=>{invalidateSpeechApply();resetPreview();updateWarmButton()}
function getSettings(){
 const endpoint=$('endpoint').value.trim(),model=$('modelName').value.trim(),voice=$('speaker').value.trim()
 if(!endpoint||!model||!voice)throw Error('请填写完整接口地址、模型名和音色。')
 let url
 try{url=new URL(endpoint)}catch{throw Error('接口地址格式不正确。')}
 if(url.username||url.password||url.search||url.hash||!(url.protocol==='https:'||url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)))throw Error('请使用不带密钥和查询参数的 HTTPS 地址，本机允许 HTTP。')
 return {endpoint,model,voice,format:$('format').value,prefetch:$('prefetch').checked}
}
click('engine',openSpeech);click('apiVoiceName',openSpeech)
$('provider').onchange=editProvider
$('endpoint').oninput=()=>{invalidateSpeechApply();resetPreview();$('secret').value=''}
for(const id of ['secret','speaker','format','prefetch'])$(id).oninput=()=>{invalidateSpeechApply();resetPreview()}
let speechApplyId=0,speechApplying=null
function setApplyBusy(b){$('applySpeech').disabled=b;$('applySpeech').textContent=b?'正在准备…':'保存并使用';updateWarmButton()}
function invalidateSpeechApply(show=true){
 const waiting=speechApplying!==null
 speechApplyId++;speechApplying=null;cancelOmniPrepare();setApplyBusy(false)
 if(waiting&&show&&$('speechPanel').open)$('speechHint').textContent='设置已更改，请重新保存。'
}
$('speechPanel').onclose=()=>{invalidateSpeechApply(false);omniCheckId++;resetPreview();$('secret').value=''}
click('closeSpeech',()=>$('speechPanel').close())
click('applySpeech',async()=>{
 if(speechApplying!==null)return
 const applyId=++speechApplyId
 cancelOmniPrepare();speechApplying=applyId;setApplyBusy(true)
 try{
  const provider=$('provider').value;let omniOutcome=''
  if(provider==='api'){
   const next=getSettings();stop();resetPreview();cache.clear();state.api=next;sessionKey=$('secret').value.trim()
  }else if(provider==='omnivoice'){
   const next=getOmniSettings(),old=omniCfg()
   let info=await call('omnivoice_status',{directory:next.directory})
   if(applyId!==speechApplyId||!$('speechPanel').open||$('provider').value!=='omnivoice')return
   if(next.voice&&!(info.voices||[]).some(v=>v.id===next.voice))throw Error('已选音色不存在，请刷新后重新选择')
   if(info.directory)next.directory=info.directory
   const needPrepare=!usingOmni()||next.directory!==old.directory||next.gpuMode!==old.gpuMode||(!playing&&!paused&&(info.service===false||info.owned&&!info.warmed))
   if(needPrepare){
    // Only explicit save may start the model; opening settings merely checks files.
    const keepOwned=info.owned&&info.warmed&&info.ownedDirectory===next.directory&&info.offload===(next.gpuMode==='eco')&&!omniActive;stop(!keepOwned);if(omniDemo&&!omniActive){omniDemo=false;omniDemoSettings=null}resetPreview();cache.clear()
    const requestId=++omniSerial;omniPrepareId=requestId
    $('speechHint').textContent='正在启动、加载并无声预热 OmniVoice，请稍候…'
    try{info=await call('omnivoice_prepare',{directory:next.directory,requestId,resident:next.gpuMode!=='eco'})}finally{if(omniPrepareId===requestId)omniPrepareId=null}
    if(applyId!==speechApplyId||!$('speechPanel').open||$('provider').value!=='omnivoice'){call('omnivoice_cancel',{requestId}).catch(()=>{});return}
    if(info.directory)next.directory=info.directory
   }
   if(info.fallback){next.gpuMode='eco';$('omniGpuMode').value='eco'}
   next.signature=String(info.signature||(usingOmni()?old.signature:''))
   omniOutcome=info.fallback?(info.warmup_error?'高速模式失败，已低显存加载；预热未完成，首次朗读可重试':'高速模式失败，已回退低显存'):info.warmup_error?'模型已加载，预热失败；首次朗读将重试':info.warmed?'OmniVoice 已加载并预热':'已切换到 OmniVoice 本地 GPU'
   if(!needPrepare&&next.voice===old.voice&&next.signature===old.signature){
    state.omni=next;if(next.preload!==old.preload||manualWarm)replanOmniPreload()
    resetPreview();save();syncProvider();$('speechPanel').close()
    if(!playing)msg('已保存 OmniVoice 预加载 '+next.preload+' 句')
    return
   }
   if(!needPrepare){stop(false);cancelLocal(false);resetPreview();cache.clear()}
   state.omni=next
  }else{const same=(state.provider||'edge')==='edge';stop();resetPreview();if(!same)cache.clear()}
  state.provider=provider;save();syncProvider();$('speechPanel').close()
  msg(usingOmni()?(omniOutcome||'已切换到 OmniVoice 本地 GPU'):usingApi()?'已切换到语音模型：'+state.api.model+' · '+state.api.voice:'已切换到微软 Edge')
 }catch(e){if(applyId===speechApplyId)$('speechHint').textContent=String(e)}
 finally{if(speechApplying===applyId){speechApplying=null;setApplyBusy(false)}}
})

function manualPreload(provider){
 if(usingApi()||playing||paused||!parts.length||provider!==(state.provider||'edge'))return
 if(provider==='omnivoice'&&(getOmniSettings().directory!==omniCfg().directory||getOmniSettings().gpuMode!==omniCfg().gpuMode||getOmniSettings().voice!==omniCfg().voice||getOmniSettings().preload!==omniCfg().preload)){$('speechHint').textContent='请先保存 OmniVoice 设置，再提前加载。';return}
 if(!allowPreload()){$('speechHint').textContent='定时即将结束，暂不提前加载。';return}
 resetPreview()
 const id=token,cross=canCross(),key=audioKey(parts[i]),items=preloadPlan(true),local=usingLocal(),count=localCount()
 if(local)omniBudgetLimited=false
 manualWarm=true;updateWarmButton();$('speechHint').textContent='正在提前加载 0/'+items.length+' 句…'
 const queue=local?localQueue():edgeQueue
 queue.replace(items,()=>manualWarm&&usingLocal()===local&&(!local||localCount()===count)&&id===token&&!usingApi()&&!playing&&!paused&&canCross()===cross&&audioKey(parts[i])===key&&allowPreload()&&$('speechPanel').open&&$('provider').value===provider,
 ({complete,error})=>{
  manualWarm=false;updateWarmButton()
  $('speechHint').textContent=error?'已提前加载 '+complete+' 句，后续未加载：'+String(error):'已提前加载 '+complete+' 句，关闭设置即可开始朗读。'
 },({complete,retry,max})=>{
  $('speechHint').textContent='第 '+(complete+1)+' 句加载失败，等待重试 '+retry+'/'+max+'…'
 },({complete})=>{$('speechHint').textContent='正在提前加载 '+complete+'/'+items.length+' 句…';if(local)updateOmniPreloadStatus()})
}
click('warmEdge',()=>manualPreload('edge'));click('warmOmni',()=>manualPreload('omnivoice'))
click('preview',async()=>{
 invalidateSpeechApply(false);resetPreview()
 const id=demoId
 try{
 const settings=$('provider').value==='api'?getSettings():null
 const o=$('provider').value==='omnivoice'?getOmniSettings():null
 if(o&&usingOmni()){stop(false);cancelLocal(false)}else stop();if(o){omniDemo=true;omniDemoSettings=o;}$('preview').disabled=true;$('speechHint').textContent=o?'正在加载或合成 OmniVoice 试听…':'正在合成试听…'
 const text='夜雨敲窗，她翻开了下一页。'
 const src=o?await requestLocal(text,o,'preview:'+id,true):settings?await modelAudio(settings,text,$('secret').value.trim()):'data:audio/mpeg;base64,'+await call('speak',{text,voice:cfg.voice,rate:0})
 if(id!==demoId)return
 demoPlayer=new Audio();appVolume.attach(demoPlayer);demoPlayer.src=src
 await demoPlayer.play()
 if(id===demoId)$('speechHint').textContent='试听成功。点击保存并使用即可切换。'
 }catch(e){if(id===demoId)$('speechHint').textContent='试听失败：'+String(e)}
 finally{if(id===demoId)$('preview').disabled=false}
})
syncProvider();controls(false);style();refresh();if(state.last)openBook(state.last);if(migratedZip){msg("ZipVoice 已停用，已切换 OmniVoice；点击朗读或试听才会启动模型。");$('engine').title="旧 ZipVoice 已停用，当前选择 OmniVoice"}
call('app_version').then(version=>{
 if(typeof version==='string'&&/^\d+\.\d+\.\d+$/.test(version)){
  $('appVersion').textContent='v'+version;$('appVersion').hidden=false
  document.title='墨雨阅读 · v'+version
 }
}).catch(()=>{})
