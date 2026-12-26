from playwright.sync_api import sync_playwright
from pathlib import Path
with sync_playwright() as p:
 b=p.chromium.launch(channel='msedge',headless=True)
 page=b.new_page()
 errors=[]
 page.on('pageerror',lambda e:errors.append(str(e)))
 page.add_init_script("""window.__TAURI__={event:{listen(){}},core:{invoke:async (cmd,args)=>{if(cmd==='model_speech'){window.sent=args;return 'data:audio/wav;base64,AAAA'}if(cmd==='speak'){(window.calls??=[]).push(args.text);if(window.failAll||window.failText===args.text)throw Error('模拟合成失败');return 'fake'}return ({pick:['test.txt'],entries:[{path:'test.txt',title:'山雨.txt'}],read_book:'第一章 风\\n风起。雨落！\\n第二章 月\\n明月。归来！',voices:[]})[cmd]}}}""")
 page.add_init_script("""window.Audio=class {
 constructor(){this.paused=true;window.testAudio=this}
 pause(){this.paused=true}
 async play(){
 if(window.failPlay){window.failPlay=false;this.onerror();throw Error('模拟重复报错')}
 this.paused=false
 }
 }""")
 page.goto((Path('web/index.html').resolve()).as_uri())
 page.set_default_timeout(5500)
 page.click('#start');page.click('.item button:first-child')
 page.wait_for_selector('#text span')
 assert page.locator('#toc option').count()==2
 page.click('#after')
 assert page.inner_text('.active')=='雨落！'
 page.fill('#query','。雨');page.click('#find')
 assert page.inner_text('.active')=='风起。'
 page.click('#whole')
 assert page.inner_text('#hits mark')=='。雨'
 page.click('#closeDrawer');page.click('#return');page.click('#before')
 page.fill('#query','')
 page.click('#engine');assert page.input_value('#provider')=='edge'
 page.select_option('#provider','api')
 for field in ['endpoint','modelName','speaker','secret']:assert page.input_value('#'+field)==''
 page.click('#applySpeech');assert page.is_visible('#speechPanel')
 page.click('#qwenPreset')
 assert page.input_value('#modelName')=='qwen-audio-3.1-realtime-flash' and page.is_visible('#qwenNote')
 assert not page.is_visible('#format') and page.input_value('#secret')==''
 page.fill('#secret','mock');page.click('#preview')
 page.wait_for_function("window.sent?.voice==='longanfengyue_v3.1'")
 assert page.evaluate("sent.endpoint==='https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1'")
 page.fill('#endpoint','https://example.invalid/v1/audio/speech')
 page.fill('#modelName','sample-model');page.fill('#speaker','voice1');page.fill('#secret','sample-secret')
 page.click('#preview');page.wait_for_function("window.sent?.input!==null && window.sent?.model==='sample-model'")
 assert page.evaluate("sent.text.includes('夜雨')")
 page.click('#applySpeech');page.click('#play')
 page.wait_for_function("sent.text==='风起。' && !testAudio.paused")
 assert page.evaluate("sent.key==='sample-secret' && !localStorage.moyu.includes('sample-secret')")
 page.click('#play');page.reload();page.wait_for_selector('#text span')
 page.click('#engine');assert page.input_value('#secret')=='' and page.input_value('#speaker')=='voice1'
 page.select_option('#provider','edge');page.click('#applySpeech')
 assert page.is_visible('#voice')
 page.evaluate('''()=>{const original=window.setTimeout;window.setTimeout=(fn,ms,...args)=>{
 if(ms===12000){window.setTimeout=original;return original(fn,50,...args)}
 return original(fn,ms,...args)
 }}''')
 page.click('#play')
 page.wait_for_function("window.calls.length>=3 && !testAudio.paused")
 assert page.inner_text('.active')=='风起。'
 page.click('#play');page.click('#before')
 page.evaluate("cache.clear();window.calls=[];window.failText='风起。'")
 page.click('#play')
 page.wait_for_function("!testAudio.paused && document.querySelector('.active').textContent==='雨落！'")
 assert page.evaluate("calls.filter(t=>t==='风起。').length")==3
 page.evaluate("window.failText=null;testAudio.onerror()")
 page.wait_for_function("!testAudio.paused")
 assert page.inner_text('.active')=='雨落！'
 page.evaluate("testAudio.onended()")
 page.wait_for_function("!testAudio.paused && document.querySelector('.active').textContent==='明月。'")
 page.click('#play');page.click('#prev')
 page.evaluate("window.failPlay=true")
 page.click('#play')
 page.wait_for_function("!testAudio.paused")
 assert page.inner_text('.active')=='风起。'
 page.evaluate("testAudio.onerror()")
 page.click('#play');page.wait_for_timeout(800)
 assert page.inner_text('.active')=='风起。' and page.evaluate('testAudio.paused')
 page.evaluate("cache.clear();window.failAll=true")
 page.click('#play')
 page.wait_for_function("document.querySelector('#status').textContent.includes('10 秒后重试')")
 assert page.inner_text('.active')=='风起。'
 page.evaluate("window.failAll=false")
 page.wait_for_function("!testAudio.paused",timeout=12000)
 assert page.inner_text('.active')=='风起。'
 page.click('#play')
 page.fill('#query','雨落');page.click('#find')
 assert page.inner_text('.active')=='雨落！'
 page.click('#next');page.click('#after');page.reload()
 page.wait_for_selector('#text span')
 assert page.inner_text('.active')=='归来！'
 page.click('#pin');page.reload();page.wait_for_selector('#text span')
 assert '已加书签' in page.inner_text('#pin')
 page.fill('#query','雨落');page.click('#whole');page.click('#hits mark')
 assert page.inner_text('.active')=='雨落！'
 page.click('#marks');page.click('#hits .row button:first-child')
 assert page.inner_text('.active')=='归来！'
 assert page.locator('#progress').evaluate('(x)=>x.value')==100
 page.click('#marks');page.click('#hits .row button:last-child');page.click('#closeDrawer')
 assert '添加书签' in page.inner_text('#pin')
 page.set_viewport_size({'width':760,'height':540})
 assert page.locator('header').evaluate('e=>e.scrollWidth<=e.clientWidth')
 page.click('#focus');assert not page.is_visible('aside')
 page.keyboard.press('F11');assert page.is_visible('aside')
 page.click('#return')
 assert page.inner_text('.active')=='雨落！'
 page.keyboard.press('Alt+ArrowLeft')
 assert page.inner_text('.active')=='归来！'
 page.click('#prev');page.click('#after')
 page.click('#sleep');page.click('[data-min="-1"]')
 page.click('#play');page.wait_for_function("!window.testAudio.paused")
 page.evaluate("window.failText='雨落！';testAudio.onerror()");page.wait_for_function("document.querySelector('#sleep').textContent==='定时停止'")
 assert page.inner_text('.active')=='雨落！' and page.inner_text('#sleep')=='定时停止'
 page.evaluate('window.failText=null')
 page.click('#focus')
 assert page.is_visible('#play') and page.is_visible('#sleep')
 page.click('#sleep');page.fill('#minutes','1');page.click('#custom button')
 page.click('#play');page.wait_for_function("!window.testAudio.paused")
 page.click('#play');assert '继续' in page.inner_text('#play')
 page.click('#play');page.wait_for_function("!window.testAudio.paused")
 page.evaluate("const now=Date.now();Date.now=()=>now+61000")
 page.wait_for_function("window.testAudio.paused")
 assert page.inner_text('#sleep')=='定时停止'
 page.click('#focus')
 page.click('#sleep');page.click('[data-min="10"]')
 page.evaluate("""async()=>{await openBook({path:'second.txt',title:'另一本.txt'})}""")
 assert page.inner_text('#sleep')=='定时停止' and not page.is_visible('#return')
 page.click('.item button:first-child')
 page.wait_for_function("document.querySelector('#title').textContent==='山雨'")
 page.evaluate("""()=>{cache.clear();cache.set(JSON.stringify([parts[i],cfg.voice,cfg.rate]),new Promise(resolve=>window.finishLate=resolve))}""")
 page.click('#play');page.click('#sleep');page.click('[data-min="10"]')
 page.evaluate("()=>{const time=Date.now();Date.now=()=>time+610000;finishLate('late')}")
 page.wait_for_function("document.querySelector('#sleep').textContent==='定时停止'")
 assert page.evaluate('window.testAudio.paused')
 page.click('#batch');page.click('#all');page.once('dialog',lambda d:d.accept());page.click('#remove');page.wait_for_selector('.item',state='detached')
 assert page.is_visible('#empty') and not page.is_visible('#text span')
 assert page.is_disabled('#play') and page.inner_text('#sleep')=='定时停止'
 assert not errors,errors
 print('PASS: stall, synthesis failure, duplicate errors, cancellation, chapters, search, navigation, reload, focus, return, chapter stop, timer, pause, removal')
 b.close()


