const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),{pathToFileURL}=require('node:url')
const delay=ms=>new Promise(r=>setTimeout(r,ms))
fs.mkdirSync('target',{recursive:true})
const target=fs.realpathSync('target')
const packageVersion=fs.readFileSync('Cargo.toml','utf8').match(/^version\s*=\s*"([^"]+)"/m)?.[1]
if(!packageVersion)throw Error('Cargo package version not found')
const browser=path.join(process.env['ProgramFiles(x86)'],'Microsoft','Edge','Application','msedge.exe')
if(!fs.existsSync(browser))throw Error('Microsoft Edge not found')
const profile=fs.mkdtempSync(path.join(target,'browser-check-'))
let child,socket
async function retry(fn,timeout=10000){
 const end=Date.now()+timeout
 while(Date.now()<end){try{const v=await fn();if(v)return v}catch{}await delay(100)}
 throw Error('browser condition timed out')
}

async function omniVoiceScenario(){
 const $=id=>document.getElementById(id),active=()=>document.querySelector('.active')?.textContent
 const wait=async(fn,why)=>{for(let k=0;k<300;k++){if(fn())return;await new Promise(r=>setTimeout(r,20))}throw Error('OmniVoice UI timeout: '+why)}
 const assert=(ok,why)=>{if(!ok)throw Error(why+'; '+JSON.stringify(requests))}
 const click=async id=>{$(id).click();await new Promise(r=>setTimeout(r,30))}
 const set=(id,value)=>{$(id).value=value;$(id).dispatchEvent(new Event('change',{bubbles:true}))}
 const settle=()=>new Promise(r=>setTimeout(r,140))
 await wait(()=>active(),'book restored')
 render(0,0);await settle();requests.length=0
 const previous=state.provider,previousApi=JSON.stringify(state.api),previousZip=JSON.stringify(state.zip)
 await click('engine');set('provider','omnivoice')
 await wait(()=>$('omniStatus').textContent.includes('本地安装已就绪'),'status')
 assert(!window.omniStarts&&!window.omniPrepares,'opening / selecting without save does not start')
 assert($('omniPreloadCount').value==='3'&&$('omniGpuMode').value==='resident'&&!document.querySelector('option[value=zipvoice]')&&$('apiFields').hidden&&$('edgeFields').hidden,'independent defaults')
 window.omniMissing=true;await click('applySpeech');await wait(()=>$('speechHint').textContent.includes('离线'),'failed health')
 assert(state.provider===previous&&requests.length===0,'no automatic synthesis or switch')
 window.omniMissing=false;set('omniVoice','preset-a');set('omniPreloadCount','6')
 window.omniFailPrepare=true;await click('applySpeech');await wait(()=>$('speechHint').textContent.includes('启动失败'),'failed start')
 assert(state.provider===previous&&!window.omniOwned,'failed startup leaves previous provider')
 window.omniFailPrepare=false;window.omniDelayPrepare=true;await click('applySpeech');await wait(()=>window.omniReleasePrepare,'starting')
 await click('closeSpeech');window.omniReleasePrepare();await settle();assert(!window.omniOwned&&state.provider===previous,'cancel during loading')
 await click('engine');set('provider','omnivoice');await wait(()=>$('omniStatus').textContent.includes('本地安装已就绪'),'reopen')
 set('omniVoice','preset-a');set('omniPreloadCount','6');await click('applySpeech')
 await wait(()=>!$('speechPanel').open&&state.provider==='omnivoice','saved omni')
 assert(state.omni.voice==='preset-a'&&state.omni.preload===6&&requests.length===0,'settings independent/no autoplay')
 assert(previousApi===JSON.stringify(state.api)&&previousZip===JSON.stringify(state.zip),'saved API and historical ZipVoice settings unchanged')
 assert(window.omniOwned&&window.omniStarts===1&&window.omniWarmups===1&&window.omniResident,'explicit save starts one resident runtime and exactly one silent warmup')
 render(0,0);await settle();cache.clear();requests.length=0
 await click('play');await wait(()=>!testAudio.paused&&requests.length>=2,'play/preload')
 await wait(()=>$('omniPreloadProgress').textContent.startsWith('预载 5/5'),'complete following window')
 assert(requests.length===6&&requests.every(x=>x.omni&&x.voice==='preset-a')&&window.omniMax===1,'single flight and six current+following')
 testAudio.onended();await wait(()=>active()==='乙。'&&!testAudio.paused,'cache reused')
 assert(requests.filter(x=>x.text==='乙。').length===1,'no duplicate matching target')
 await click('play')
 await click('engine');set('provider','edge');await click('applySpeech');await wait(()=>state.provider==='edge'&&!$('speechPanel').open,'switch from owned service')
 assert(!window.omniOwned,'owned service released on engine change')
 const starts=window.omniStarts;window.omniExternal=true
 await click('engine');set('provider','omnivoice');await wait(()=>$('omniStatus').textContent.includes('服务已连接'),'external health')
 await click('applySpeech');await wait(()=>state.provider==='omnivoice'&&!$('speechPanel').open,'reuse external')
 assert(window.omniStarts===starts&&window.omniExternal&&!window.omniOwned,'no second owned service when external healthy')
 render(0,0);await settle();cache.clear();requests.length=0
 window.omniDefer='乙。';window.omniRelease=null
 await click('play');await wait(()=>window.omniRelease&&!testAudio.paused,'in-flight background')
 await click('play');assert(testAudio.paused,'pause locally')
 render(1,0);await click('play');await settle()
 assert(requests.length===2&&window.omniExternal,'stale external request holds single-flight slot; external service survives')
 window.omniRelease();await wait(()=>requests.some(x=>x.text==='丙。')&&!testAudio.paused,'foreground resumes only after old HTTP completes')
 assert(window.omniMax===1&&requests.filter(x=>x.text==='乙。').length===1&&active()==='丙。','discarded stale result and no concurrent requests')
 await click('play');render(0,0);await settle();cache.clear();requests.length=0
 await click('engine');set('omniVoice','preset-b');set('omniPreloadCount','0');await click('applySpeech')
 await wait(()=>!$('speechPanel').open,'save new voice/0')
 await click('play');await wait(()=>!testAudio.paused&&requests.length===1,'zero preload')
 await settle();assert(requests.length===1&&requests[0].voice==='preset-b','cache separated by voice, zero no speculative requests')
 await click('play')
 await click('engine');await click('preview');await wait(()=>$('speechHint').textContent.includes('试听成功'),'explicit preview')
 assert(requests.at(-1).omni&&requests.at(-1).voice==='preset-b','preview uses selected voice')
 await click('closeSpeech');await click('engine');set('provider','edge');await click('applySpeech')
 await wait(()=>state.provider==='edge'&&!$('speechPanel').open,'switch back')
 assert(window.omniExternal&&!window.omniOwned,'switching away never stops external service');assert(JSON.parse(localStorage.moyu).omni.voice==='preset-b'&&JSON.parse(localStorage.moyu).omni.preload===0,'settings persist separately')
  window.omniExternal=false
 await click('engine');set('provider','omnivoice');await wait(()=>$('omniStatus').textContent.includes('本地安装已就绪'),'offline again')
 const beforePreview=window.omniStarts,warmups=window.omniWarmups
 await click('preview');await wait(()=>$('speechHint').textContent.includes('试听成功'),'owned preview warming')
 assert(window.omniStarts===beforePreview+1&&window.omniWarmed,'actual preview warms own model')
 await click('applySpeech');await wait(()=>state.provider==='omnivoice'&&!$('speechPanel').open,'save after warm preview')
 assert(window.omniStarts===beforePreview+1&&window.omniWarmups===warmups,'save reuses preview hot model without dummy')
 await click('engine');set('omniGpuMode','eco');await click('applySpeech');await wait(()=>!$('speechPanel').open&&state.omni.gpuMode==='eco','eco setting applied')
 assert(window.omniOwned&&!window.omniResident&&window.omniWarmups===warmups+1,'explicit mode switch prepares eco')
 window.omniFailResident=true;await click('engine');set('omniGpuMode','resident');await click('applySpeech');await wait(()=>!$('speechPanel').open&&state.omni.gpuMode==='eco','fallback persisted')
 assert($('status').textContent.includes('回退低显存')&&!window.omniResident,'fallback visible and no endless retry')
 window.omniFailResident=false;await click('engine');set('provider','edge');await click('applySpeech');await wait(()=>state.provider==='edge'&&!$('speechPanel').open,'final switch')
 assert(!window.omniOwned,'owned runtime shut down')
 return {warmup:'one silent per owned instance; preview reused; external unchanged',gpu:'resident default, eco switch and fallback',singleFlight:window.omniMax,preload:'six bounded incl current, cache reused',cancel:'in-flight HTTP settles before new foreground',voice:'independent selection and persistence',zero:'foreground only',preview:'explicit',otherProviders:'unchanged'}
}

async function main(){
 child=spawn(browser,['--headless=new','--disable-gpu','--no-first-run','--disable-background-networking','--disable-component-update','--disable-sync','--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'})
 const port=await retry(()=>fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split(/\r?\n/)[0])
 const page=await retry(async()=>{const items=await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());return items.find(x=>x.type==='page')})
 socket=new WebSocket(page.webSocketDebuggerUrl)
 await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true})})
 let seq=0
 const pending=new Map(),errors=[]
 socket.addEventListener('message',e=>{
   const msg=JSON.parse(e.data)
   if(msg.method==='Runtime.exceptionThrown')errors.push(msg.params.exceptionDetails.text)
   if(!msg.id)return
   const p=pending.get(msg.id);if(!p)return;pending.delete(msg.id);clearTimeout(p.timer)
   if(msg.error)p.reject(Error(JSON.stringify(msg.error)));else p.resolve(msg.result)
 })
 const send=(method,params={})=>new Promise((resolve,reject)=>{
   const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' timed out'))},20000)
   pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}))
 })
 await send('Page.enable');await send('Runtime.enable');await send('Network.enable')
 await send('Network.setBlockedURLs',{urls:['http://*','https://*','ws://*','wss://*']})
 await send('Page.addScriptToEvaluateOnNewDocument',{source:'window.__MOYU_TEST_VERSION='+JSON.stringify(packageVersion)+';'+"window.requests=[];window.audioPlays=0;window.__TAURI__={event:{listen(){}},core:{invoke:async(cmd,args)=>{if(cmd==='speak'){requests.push({text:args.text,voice:args.voice,rate:args.rate});const failure=window.failures?.[args.text];if(failure&&failure.left>0){failure.left--;if(failure.empty)return '';throw Error(failure.error)}if(window.deferText===args.text){window.deferText=null;await new Promise(r=>window.releaseDeferred=r)}return 'fake'}if(cmd==='omnivoice_status'){if(window.omniMissing)throw Error('服务离线');return {service:!!(window.omniOwned||window.omniExternal),owned:!!window.omniOwned,warmed:!!window.omniWarmed,ownedDirectory:window.omniOwned?'X:/Mock OmniVoice_V1':null,offload:window.omniExternal?true:window.omniResident===false,loaded:!!(window.omniOwned||window.omniExternal),dtype:'float16',steps:32,signature:'mock-sig',directory:'X:/Mock OmniVoice_V1',voices:[{id:'preset-a',name:'测试A'},{id:'preset-b',name:'测试B'}]}}if(cmd==='omnivoice_prepare'){window.omniPrepares=(window.omniPrepares||0)+1;if(window.omniFailPrepare)throw Error('启动失败');if(window.omniDelayPrepare){window.omniDelayPrepare=false;await new Promise(r=>window.omniReleasePrepare=r)}if(args.requestId<=(window.omniCancelledThrough||0))throw Error('已取消');let fallback=false;if(!window.omniExternal){const resident=args.resident!==false&&!window.omniFailResident;fallback=args.resident!==false&&!resident;if(!window.omniOwned||window.omniResident!==resident){window.omniOwned=true;window.omniResident=resident;window.omniWarmed=false;window.omniStarts=(window.omniStarts||0)+1}if(!window.omniWarmed){window.omniWarmed=true;window.omniWarmups=(window.omniWarmups||0)+1}}return {service:true,owned:!!window.omniOwned,warmed:!!window.omniWarmed,ownedDirectory:window.omniOwned?'X:/Mock OmniVoice_V1':null,offload:window.omniExternal?true:window.omniResident===false,fallback,loaded:true,dtype:'float16',steps:32,signature:'mock-sig',directory:'X:/Mock OmniVoice_V1',voices:[{id:'preset-a',name:'测试A'},{id:'preset-b',name:'测试B'}]}}if(cmd==='omnivoice_cancel'){window.omniCancelledThrough=Math.max(window.omniCancelledThrough||0,args.requestId);window.omniOwned=false;window.omniWarmed=false;return null}if(cmd==='omnivoice_speak'){if(!window.omniOwned&&!window.omniExternal){window.omniOwned=true;window.omniResident=args.resident!==false;window.omniStarts=(window.omniStarts||0)+1}window.omniConcurrent=(window.omniConcurrent||0)+1;window.omniMax=Math.max(window.omniMax||0,window.omniConcurrent);try{requests.push({omni:true,...args});if(window.omniDefer===args.text){window.omniDefer=null;await new Promise(r=>window.omniRelease=r)}if(window.omniOwned)window.omniWarmed=true;return {audio:'data:audio/wav;base64,UklGR',fallback:false}}finally{window.omniConcurrent--}}if(cmd==='model_speech'){requests.push({api:true,text:args.text});return 'data:audio/wav;base64,AAAA'}return ({pick:['test.txt'],entries:[{path:'test.txt',title:'山雨.txt'}],read_book:window.zipNumericBook||'第一章 风\\n甲。乙。\\n第二章 月\\n丙。丁。戊。己。',voices:[],app_version:window.__MOYU_TEST_VERSION})[cmd]}}}; window.Audio=class{constructor(){this.paused=true;window.testAudio=this}pause(){this.paused=true}async play(){this.paused=false;window.audioPlays++}}"})
 await send('Page.navigate',{url:pathToFileURL(path.resolve('web/index.html')).href})
 const evaluate=async expression=>{
   const result=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true})
   if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text)
   return result.result.value
 }
 await retry(async()=>await evaluate("document.readyState==='complete'&&typeof EdgePreload==='object'&&typeof openBook==='function'"))
 const result=await evaluate("(async()=>{\n const wait=async(f,why)=>{for(let i=0;i<150;i++){if(f())return;await new Promise(r=>setTimeout(r,20))}throw Error('UI timed out: '+why)}\n const byId=id=>document.getElementById(id),active=()=>document.querySelector('.active')?.textContent,txt=()=>requests.map(r=>r.text).join('')\n const assert=(ok,why)=>{if(!ok)throw Error(why+'; requests='+JSON.stringify(requests))}\n const click=async id=>{byId(id).click();await new Promise(r=>setTimeout(r,25))}\n const settle=()=>new Promise(r=>setTimeout(r,100))\n await click('start');await wait(()=>document.querySelector('.item button'),'books')\n document.querySelector('.item button').click();await wait(()=>active()==='甲。','opening')\n assert(requests.length===0&&audioPlays===0,'opening must not synthesize')\n await wait(()=>byId('appVersion').textContent==='v'+window.__MOYU_TEST_VERSION&&!byId('appVersion').hidden,'visible package version')\n await click('engine');assert(!byId('warmEdge').disabled,'warm button enabled')\n await click('warmEdge');await wait(()=>byId('speechHint').textContent.includes('已提前加载 3 句'),'manual warm')\n assert(txt()==='甲。乙。丙。'&&audioPlays===0,'manual bounded across chapter, no autoplay')\n await click('applySpeech');await click('play');await wait(()=>requests.length===4&&!testAudio.paused,'cache reused / lookahead rollover')\n assert(txt()==='甲。乙。丙。丁。'&&audioPlays===1,'current cached, no duplicate request')\n assert(testAudio.volume===.85&&byId('volumeValue').textContent==='85%','preserve existing default volume')\n const sameTrack=testAudio,playCount=audioPlays,requestCount=requests.length\n const drag=(id,value,commit=true)=>{const e=byId(id);e.value=value;e.dispatchEvent(new Event('input',{bubbles:true}));if(commit)e.dispatchEvent(new Event('change',{bubbles:true}))}\n const key=(target,key,mods={})=>target.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,...mods}))\n const savedBefore=JSON.parse(localStorage.moyu).cfg.volume\n drag('volume',30,false);drag('volume',35,false)\n assert(JSON.parse(localStorage.moyu).cfg.volume===savedBefore,'slider writes debounced')\n assert(sameTrack.volume===.85&&byId('volumeValue').textContent==='35%'&&byId('previewVolume').value==='35','playing starts smooth ramp and synchronized controls')\n byId('volume').dispatchEvent(new Event('change',{bubbles:true}))\n await wait(()=>sameTrack.volume===.35,'volume reaches exact target')\n assert(JSON.parse(localStorage.moyu).cfg.volume===35,'volume commit persisted')\n assert(testAudio===sameTrack&&audioPlays===playCount&&requests.length===requestCount,'volume does not restart or synthesize')\n await click('mute');assert(sameTrack.volume===0&&byId('mute').getAttribute('aria-pressed')==='true','mute immediate')\n key(document.body,'m');await wait(()=>sameTrack.volume===.35,'mute restored by shortcut')\n drag('volume',0);assert(sameTrack.volume===0,'slider zero immediate')\n await click('mute');await wait(()=>sameTrack.volume===.35,'restore after slider zero')\n key(document.body,'ArrowUp',{altKey:true});await wait(()=>sameTrack.volume===.4,'Alt up five')\n key(document.body,'ArrowDown',{altKey:true});await wait(()=>sameTrack.volume===.35,'Alt down five')\n key(byId('query'),'m');key(byId('query'),'ArrowUp',{altKey:true});key(document.body,'m',{ctrlKey:true})\n const editable=document.createElement('div');editable.contentEditable='true';document.body.append(editable);key(editable,'m');editable.remove()\n assert(byId('volume').value==='35','typing and conflicting modifiers do not alter volume')\n await click('focus');assert(getComputedStyle(byId('volumeControls')).display!=='none'&&getComputedStyle(byId('volume')).display!=='none','focus mode retains volume')\n await click('focus')\n await click('play');assert(testAudio.paused,'pause')\n assert(testAudio.volume===.35,'pause retains selected level')\n document.querySelector('#text span').click();await settle();cache.clear();requests.length=0;window.deferText='乙。'\n await click('play');await wait(()=>window.releaseDeferred&&!testAudio.paused,'queue during playback')\n assert(txt()==='甲。乙。','current first, one speculative')\n await click('play');window.releaseDeferred();await settle()\n assert(txt()==='甲。乙。'&&testAudio.paused,'pause stops pending plan')\n document.querySelector('#text span:last-child').click();await settle();assert(active()==='乙。','last sentence')\n byId('auto').checked=false;byId('auto').dispatchEvent(new Event('input'));await settle()\n cache.clear();requests.length=0\n await click('engine');await click('warmEdge');await wait(()=>byId('speechHint').textContent.includes('已提前加载 1 句'),'no auto chapter')\n assert(txt()==='乙。','no cross chapter when auto off')\n await click('closeSpeech')\n byId('auto').checked=true;byId('auto').dispatchEvent(new Event('input'))\n cache.clear();requests.length=0;window.releaseDeferred=null;window.deferText='乙。';\n await click('engine');await click('warmEdge');await wait(()=>window.releaseDeferred,'old voice pending')\n const old=requests[0].voice\n await click('closeSpeech')\n byId('voice').value='zh-CN-YunxiNeural';byId('voice').dispatchEvent(new Event('input'));await settle()\n await click('play');await wait(()=>requests.some(r=>r.voice==='zh-CN-YunxiNeural')&&!testAudio.paused,'new voice foreground')\n window.releaseDeferred();await wait(()=>requests.length>=5,'new voice cross chapter')\n assert(requests.filter(r=>r.voice===old).length===1,'old voice stopped')\n assert(requests.filter(r=>r.voice==='zh-CN-YunxiNeural').map(r=>r.text).join('')==='乙。丙。丁。戊。','new voice only correct window')\n await click('play');document.querySelector('#text span:last-child').click();await settle()\n await click('sleep');document.querySelector('[data-min=\"-1\"]').click();await settle()\n cache.clear();requests.length=0;await click('engine');await click('warmEdge');await wait(()=>byId('speechHint').textContent.includes('已提前加载 1 句'),'chapter stop')\n assert(txt()==='乙。','chapter stop respects chapter boundary')\n await click('closeSpeech');await click('sleep');document.querySelector('[data-min=\"0\"]').click();await settle()\n\n cache.clear();requests.length=0;window.failures={'丙。':{left:1,error:'网络超时，请重试'}}\n await click('play');await wait(()=>!testAudio.paused&&requests.some(r=>r.text==='丙。'),'transient preload starts during playback')\n assert(active()==='乙。'&&!testAudio.paused,'foreground remains playing during preload failure')\n await wait(()=>requests.some(r=>r.text==='戊。'),'retry recovered and continued')\n assert(requests.filter(r=>r.text==='丙。').length===2,'transient request retried once')\n assert(requests.filter(r=>r.text==='乙。').length===1,'foreground not duplicated')\n await click('play');document.querySelector('#text span:last-child').click();await settle()\n cache.clear();requests.length=0;window.failures={'丙。':{left:1,empty:true}}\n await click('play');await wait(()=>requests.some(r=>r.text==='戊。'),'empty audio retried')\n assert(requests.filter(r=>r.text==='丙。').length===2,'empty audio cache must not be reused as a success')\n await click('play');document.querySelector('#text span:last-child').click();await settle()\n cache.clear();requests.length=0;window.failures={'丙。':{left:999,error:'网络超时，请重试'}}\n await click('play');await wait(()=>requests.filter(r=>r.text==='丙。').length===3,'retry limit reached');await settle()\n assert(requests.filter(r=>r.text==='丙。').length===3&&!requests.some(r=>r.text==='丁。')&&!testAudio.paused,'preload retry bounded, playback stays available')\n await click('play');document.querySelector('#text span:last-child').click();await settle()\n cache.clear();requests.length=0;window.failures={'丙。':{left:999,error:'网络超时，请重试'}}\n await click('play');await wait(()=>requests.filter(r=>r.text==='丙。').length===1&&!testAudio.paused,'retry backoff')\n await click('play');await new Promise(r=>setTimeout(r,800))\n assert(requests.filter(r=>r.text==='丙。').length===1,'pause cancelled pending retry')\n document.querySelector('#text span:last-child').click();await settle()\n cache.clear();requests.length=0;window.failures={'丙。':{left:999,error:'HTTP 403 Forbidden'}}\n await click('play');await wait(()=>requests.some(r=>r.text==='丙。')&&!testAudio.paused,'permanent error noted');await new Promise(r=>setTimeout(r,650))\n assert(requests.filter(r=>r.text==='丙。').length===1,'authorization error not retried')\n await click('play');document.querySelector('#text span:last-child').click();await settle();window.failures=null\n await click('engine');byId('provider').value='api';byId('provider').dispatchEvent(new Event('change'));await settle()\n assert(byId('edgeFields').hidden,'edge-only control')\n byId('endpoint').value='https://example.invalid/v1/audio/speech';byId('modelName').value='sample';byId('speaker').value='voice1';byId('prefetch').checked=false\n await click('applySpeech');requests.length=0;await click('play');await wait(()=>requests.length===1&&!testAudio.paused,'API playback')\n await settle();assert(requests.length===1&&requests[0].api,'API no unsolicited prefetch')\n assert(testAudio.volume===.35,'custom API playback uses the same level')\n await click('play')\n await click('engine');await click('preview');await wait(()=>byId('speechHint').textContent.includes('试听成功')&&!testAudio.paused,'preview started')\n const previewTrack=testAudio,previewCalls=requests.length\n assert(previewTrack.volume===.35,'preview starts with shared volume')\n drag('previewVolume',65);await wait(()=>previewTrack.volume===.65,'preview live volume')\n assert(byId('volume').value==='65'&&byId('volumeValue').textContent==='65%'&&requests.length===previewCalls,'preview adjusts shared level without re-synthesis')\n await click('previewMute');assert(previewTrack.volume===0&&byId('volume').value==='0','preview mute shared')\n await click('previewMute');await wait(()=>previewTrack.volume===.65,'preview unmute restored')\n await click('closeSpeech')\n await click('play');await wait(()=>!testAudio.paused&&testAudio!==previewTrack,'main track after preview')\n assert(testAudio.volume===.65,'next main track takes exact newer volume')\n await click('play');await click('mute')\n assert(JSON.parse(localStorage.moyu).cfg.volume===0&&JSON.parse(localStorage.moyu).volumeBeforeMute===65,'muted state and previous level persisted')\n return {volume:'live smooth, both engines, preview, focus, debounce, mute and keyboard',version:byId('appVersion').textContent,manualWarm:'3 cached, no autoplay',autoLookahead:'3 next, across chapter',cache:'no duplicated audio',pause:'old plan stopped',switchVoice:'no stale dispatch',disableAuto:'no cross chapter',chapterStop:'no cross chapter',customApi:'unchanged',retry:'transient recovery, capped, cancellation, permanent error'}\n})()")
 await send('Page.reload')
 await retry(async()=>await evaluate("document.readyState==='complete'&&typeof ReaderVolume==='object'&&document.querySelector('#volumeValue')?.textContent==='0%'&&testAudio.volume===0"))
 const restored=await evaluate("(async()=>{document.querySelector('#mute').click();for(let i=0;i<100;i++){if(document.querySelector('#volumeValue').textContent==='65%'&&testAudio.volume===.65){return JSON.parse(localStorage.moyu).cfg.volume===65}await new Promise(r=>setTimeout(r,20))}return false})()")
 if(!restored)throw Error('muted volume did not restore after reload')
 result.persistence='reload restores muted level and previous 65%'
 result.omnivoice=await evaluate('('+omniVoiceScenario.toString()+')()')
 await evaluate("(()=>{const s=JSON.parse(localStorage.moyu);s.provider='zipvoice';localStorage.moyu=JSON.stringify(s)})()")
 await send('Page.reload')
 await retry(async()=>await evaluate("document.readyState==='complete'&&typeof omniCfg==='function'&&state.provider==='omnivoice'"))
 const migrated=await evaluate("state.provider==='omnivoice'&&!window.omniStarts&&!window.omniPrepares&&JSON.parse(localStorage.moyu).provider==='omnivoice'")
 if(!migrated)throw Error('legacy migration must not start service')
 result.omnivoice.migration='legacy ZipVoice selection migrated without starting model'
 if(errors.length)throw Error('Page errors: '+errors.join('; '))
 console.log('Edge UI PASS: '+JSON.stringify(result))
 try{await send('Browser.close')}catch{}
}
main().catch(e=>{console.error(e.stack||e);process.exitCode=1}).finally(async()=>{
 if(socket&&socket.readyState===WebSocket.OPEN)socket.close()
 if(child&&child.exitCode===null)child.kill()
 await delay(600)
 const resolved=fs.realpathSync(profile),relative=path.relative(target,resolved)
 if(!relative.startsWith('browser-check-')||relative.includes(path.sep)||path.isAbsolute(relative))throw Error('test profile path check failed')
 try{fs.rmSync(resolved,{recursive:true,force:true,maxRetries:3,retryDelay:300})}catch(e){console.warn('Temporary isolated test profile not removed: '+e.message)}
})
