use super::{json, R, Value, omnivoice_process as lifecycle};
use base64::Engine;
use std::{sync::Mutex, time::Duration, hash::{Hash,Hasher}};
const BASE: &str = "http://127.0.0.1:7861";
static SINGLE: Mutex<()> = Mutex::new(());
fn agent(timeout: u64) -> ureq::Agent {
    ureq::config::Config::builder().proxy(None).max_redirects(0)
        .timeout_global(Some(Duration::from_secs(timeout))).build().new_agent()
}
fn get(agent: &ureq::Agent, base: &str, path: &str) -> R<Value> {
    let mut r = agent.get(format!("{base}{path}")).call()
        .map_err(|_| "OmniVoice 本地服务不可用（127.0.0.1:7861）".to_string())?;
    if !r.status().is_success() { return Err("OmniVoice 本地服务响应无效".into()); }
    let b = r.body_mut().with_config().limit(1024*1024).read_to_vec().map_err(|_| "OmniVoice 状态响应无效")?;
    serde_json::from_slice(&b).map_err(|_| "OmniVoice 状态响应无效".into())
}
fn verify(agent: &ureq::Agent, base: &str) -> R<Value> {
    let h = get(agent, base, "/api/v1/health")?;
    if h["service"] != "omnivoice-studio" || h["status"] != "ok" {
        return Err("7861 端口不是 OmniVoice Studio，拒绝发送正文".into());
    }
    Ok(h)
}
fn presets(agent: &ureq::Agent, base: &str) -> R<Vec<Value>> {
    let list = get(agent, base, "/api/v1/presets")?;
    let items = list["items"].as_array().ok_or("OmniVoice 音色列表无效")?;
    Ok(items.iter().filter_map(|v| {
        let id = v["id"].as_str()?;
        if id.is_empty() || id.len() > 256 || id.chars().any(|c| c.is_control() || c=='/' || c=='\\') {return None}
        let name = v["name"].as_str().filter(|s| !s.is_empty()).unwrap_or(id);
        Some(json!({"id":id,"name":name.chars().take(120).collect::<String>()}))
    }).take(256).collect())
}
fn status_at(base: &str) -> R<Value> {
    let a = agent(5);
    let h = verify(&a, base)?;
    let m = get(&a, base, "/api/v1/model")?;
    let cfg = &m["config"]; let mut identity=std::collections::hash_map::DefaultHasher::new(); m["model_path"].as_str().unwrap_or_default().hash(&mut identity);
    Ok(json!({"loaded":h["model_loaded"],"version":h["version"],"dtype":m["loaded_dtype"],"steps":cfg["num_step"],"offload":cfg["offload_tokenizer"],
              "signature":json!([identity.finish(),h["version"],m["loaded_dtype"],cfg["dtype"],cfg["num_step"],cfg["guidance_scale"],cfg["audio_chunk_duration"],cfg["audio_chunk_threshold"]]).to_string(),
              "voices":presets(&a, base)?}))
}
fn valid_wave(b:&[u8])->bool {
    if b.len()<44 || !b.starts_with(b"RIFF") || b.get(8..12)!=Some(b"WAVE"){return false}
    let mut at=12usize; let mut fmt=false; let mut audio=false;
    while at+8<=b.len(){
        let n=u32::from_le_bytes(b[at+4..at+8].try_into().unwrap()) as usize;
        let Some(end)=at.checked_add(8).and_then(|x|x.checked_add(n)) else{return false};
        if end>b.len(){return false}
        if &b[at..at+4]==b"fmt " {fmt=n>=16&&u16::from_le_bytes([b[at+8],b[at+9]])==1}
        if &b[at..at+4]==b"data" {audio=n>=2}
        at=end+(n&1);
    }
    fmt&&audio
}
fn synth_at(base: &str, text: &str, voice: &str) -> R<String> {
    if text.trim().is_empty() || text.len()>4096 || voice.len()>256 || voice.chars().any(|c|c.is_control() || c=='/' || c=='\\') {
        return Err("OmniVoice 句子或音色无效".into());
    }
    
    let a=agent(5);
    verify(&a, base)?;
    if !voice.is_empty() && !presets(&a, base)?.iter().any(|p|p["id"]==voice) {
        return Err("OmniVoice 音色已不存在，请在设置中刷新并重新选择".into());
    }
    let a=agent(120);
    let mut r=a.post(format!("{base}/v1/audio/speech")).send_json(json!({"model":"omnivoice","voice":voice,"input":text,"response_format":"wav"}))
      .map_err(|_| "OmniVoice 生成失败或超时，已保留当前句；请检查 Studio（服务端可能仍在运行）".to_string())?;
    if !r.status().is_success(){return Err("OmniVoice 返回无效响应".into())}
    let b=r.body_mut().with_config().limit(16*1024*1024).read_to_vec().map_err(|_| "OmniVoice 音频无效或过大")?;
    if !valid_wave(&b){return Err("OmniVoice 未返回有效 WAV".into())}
    Ok(format!("data:audio/wav;base64,{}",base64::engine::general_purpose::STANDARD.encode(b)))
}
fn local_voices(root:&std::path::Path)->Vec<Value>{
    let Ok(root)=std::fs::canonicalize(root) else{return vec![]};
    let Ok(dir)=std::fs::canonicalize(root.join("outputs/presets")) else{return vec![]};
    if !dir.starts_with(&root){return vec![]}
    let Ok(entries)=std::fs::read_dir(dir) else{return vec![]};
    entries.flatten().take(256).filter_map(|e|{
        let id=e.file_name().to_string_lossy().into_owned();
        if id.is_empty()||id.len()>256||id.chars().any(|c|c.is_control()||c=='/'||c=='\\'){return None}
        let file=std::fs::canonicalize(e.path().join("preset.json")).ok()?;
        if !file.starts_with(&root)||!file.is_file()||file.metadata().ok()?.len()>128*1024{return None}
        let p:Value=serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
        let name=p["name"].as_str().unwrap_or(&id).chars().take(120).collect::<String>();
        Some(json!({"id":id,"name":name}))
    }).collect()
}
fn inspect(directory:&str)->R<Value>{ if !directory.trim().is_empty(){lifecycle::discover(directory)?;}
    if lifecycle::listening(){
        let mut s=status_at(BASE)?;
        s["service"]=json!(true);s["owned"]=json!(lifecycle::is_owned());s["warmed"]=json!(lifecycle::warmed());s["ownedDirectory"]=json!(lifecycle::owned_directory());
        if let Ok(root)=lifecycle::discover(directory){s["directory"]=json!(root)}
        return Ok(s)
    }
    let root=lifecycle::discover(directory)?;
    Ok(json!({"service":false,"owned":false,"loaded":false,"directory":root,"voices":local_voices(&root),"signature":""}))
}
const WARMUP_TEXT:&str="清晨的阳光照进窗台。";
fn ensure(directory:&str,id:u64,resident:bool)->R<()>{ if !directory.trim().is_empty(){lifecycle::discover(directory)?;}
    lifecycle::start_or_reuse(directory,id,resident,||verify(&agent(2),BASE).is_ok())
}
fn prepare_once(directory:&str,id:u64,resident:bool)->R<Value>{
    ensure(directory,id,resident)?;
    lifecycle::check(id)?;
    let h=verify(&agent(5),BASE)?;
    if h["model_loaded"]!=true{
        let res=agent(120).post(format!("{BASE}/api/v1/model/load")).send_json(json!({}))
            .map_err(|_|"OmniVoice 模型无法加载或超时；请检查显存和本地资源")?;
        if !res.status().is_success(){return Err("OmniVoice 本地模型加载失败".into())}
    }
    lifecycle::check(id)?;
    let mut warm_error=false;
    // Own instance only. A successful preview or real synthesis already warmed it.
    // No user text or reference voices are sent during this silent warmup.
    if lifecycle::is_owned()&&!lifecycle::warmed(){
        match synth_at(BASE,WARMUP_TEXT,""){
            Ok(_)=>{lifecycle::check(id)?;lifecycle::mark_warmed(id);}
            Err(e)=>{lifecycle::check(id)?;if resident{return Err(e)}warm_error=true;}
        }
    }
    lifecycle::check(id)?;
    let mut info=inspect(directory)?;
    if info["loaded"]!=true{return Err("OmniVoice 模型尚未成功加载".into())}
    info["warmup_error"]=json!(warm_error);
    Ok(info)
}
fn prepare(directory:&str,id:u64,resident:bool)->R<Value>{
    let _guard=SINGLE.lock().map_err(|_|"OmniVoice 请求状态无效")?;
    let first=prepare_once(directory,id,resident);
    let result=match first{
        Ok(info)=>Ok(info),
        Err(_e) if resident&&!lifecycle::cancelled(id)&&lifecycle::release_owned(id)=>{
            match prepare_once(directory,id,false){
                Ok(mut info)=>{info["fallback"]=json!(lifecycle::is_owned());Ok(info)}
                Err(second)=>Err(format!("OmniVoice 高速模式失败，低显存模式也无法加载：{second}"))
            }
        },
        Err(e)=>Err(e)
    };
    if result.is_err(){lifecycle::cancel(id)}
    result
}
#[tauri::command]
pub async fn omnivoice_status(directory:Option<String>)->R<Value>{
    tauri::async_runtime::spawn_blocking(move||inspect(directory.as_deref().unwrap_or(""))).await.map_err(super::err)?
}
#[tauri::command]
pub async fn omnivoice_prepare(directory:String,request_id:u64,resident:Option<bool>)->R<Value>{
    tauri::async_runtime::spawn_blocking(move||prepare(&directory,request_id,resident.unwrap_or(true))).await.map_err(super::err)?
}
fn speak_once(directory:&str,id:u64,resident:bool,text:&str,voice:&str)->R<String>{
    ensure(directory,id,resident)?;lifecycle::check(id)?;
    let result=synth_at(BASE,text,voice)?;
    lifecycle::check(id)?;lifecycle::mark_warmed(id);Ok(result)
}
#[tauri::command]
pub async fn omnivoice_speak(text:String,voice:String,directory:String,request_id:u64,resident:Option<bool>)->R<Value>{
    tauri::async_runtime::spawn_blocking(move||{
        let _guard=SINGLE.lock().map_err(|_|"OmniVoice 请求状态无效")?;
        let resident=resident.unwrap_or(true);
        let first=speak_once(&directory,request_id,resident,&text,&voice);
        let result=match first{
            Ok(wav)=>Ok(json!({"audio":wav,"fallback":false})),
            Err(e) if resident&&!lifecycle::cancelled(request_id)&&e.contains("生成失败或超时")&&lifecycle::release_owned(request_id)=>{
                speak_once(&directory,request_id,false,&text,&voice).map(|wav|json!({"audio":wav,"fallback":lifecycle::is_owned()}))
            }
            Err(e)=>Err(e)
        };
        if result.is_err(){lifecycle::cancel(request_id)}
        result
    }).await.map_err(super::err)?
}
#[tauri::command]
pub fn omnivoice_cancel(request_id:u64){lifecycle::cancel(request_id)}
pub fn shutdown(){lifecycle::shutdown()}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::{Read,Write},net::TcpListener};
    fn server(replies:Vec<(&'static str,Vec<u8>)>)->(String,std::thread::JoinHandle<Vec<String>>) {
        let l=TcpListener::bind("127.0.0.1:0").unwrap();
        let base=format!("http://{}",l.local_addr().unwrap());
        let t=std::thread::spawn(move|| {
            let mut seen=vec![];
            for (expected,body) in replies {
                let (mut c,_)=l.accept().unwrap();
                c.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut got=vec![];
                let mut buf=[0;4096];
                loop {
                    let n=c.read(&mut buf).unwrap(); assert!(n>0);
                    got.extend_from_slice(&buf[..n]);
                    if let Some(i)=got.windows(4).position(|w|w==b"\r\n\r\n"){
                        let h=String::from_utf8_lossy(&got[..i]).to_lowercase();
                        let len=h.lines().find_map(|x|x.strip_prefix("content-length:")).and_then(|s|s.trim().parse::<usize>().ok()).unwrap_or(0);
                        if got.len()>=i+4+len {break}
                    }
                }
                let got=String::from_utf8(got).unwrap();assert!(got.starts_with(expected));
                assert!(!got.to_lowercase().contains("authorization:"));
                seen.push(got);
                write!(c,"HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).unwrap();
                c.write_all(&body).unwrap();
            }
            seen
        });
        (base,t)
    }
    #[test]
    #[ignore = "actual local GPU cold start; run only on idle machine with verified installation"]
    fn actual_owned_cold() {
        assert!(!lifecycle::listening(),"Existing service must not be stopped");
        struct Cleanup;impl Drop for Cleanup{fn drop(&mut self){lifecycle::shutdown();}}
        let _cleanup=Cleanup;
        let start=std::time::Instant::now();
        let before=inspect("").unwrap();assert_eq!(before["service"],false);assert!(!lifecycle::listening());
        let info=prepare("",10,true).unwrap();assert_eq!(info["loaded"],true);assert_eq!(info["owned"],true);assert_eq!(info["warmed"],true);assert_eq!(info["offload"],false);
        println!("cold service and model loaded in {:.2}s, dtype={}",start.elapsed().as_secs_f64(),info["dtype"]);
        assert!(lifecycle::is_owned());
        let again=std::time::Instant::now();let warm=prepare("",11,true).unwrap();assert_eq!(warm["warmed"],true);assert_eq!(warm["offload"],false);println!("Reused warm model check {:.2}s",again.elapsed().as_secs_f64());
        let t=std::time::Instant::now();
        let wav=synth_at(BASE,"春日的微风吹过安静的山谷。","").unwrap();
        let b=base64::engine::general_purpose::STANDARD.decode(wav.split_once(',').unwrap().1).unwrap();
        assert!(valid_wave(&b));println!("One original WAV: {} bytes, elapsed {:.2}s",b.len(),t.elapsed().as_secs_f64());
        lifecycle::cancel(11);assert!(!lifecycle::is_owned());
        for _ in 0..20{if !lifecycle::listening(){break}std::thread::sleep(Duration::from_millis(100))}
        assert!(!lifecycle::listening(),"Owned port should be released");
    }
    const HEALTH: &str=r#"{"status":"ok","service":"omnivoice-studio","model_loaded":true,"version":"mock"}"#;
    #[test]
    fn only_voice_names_and_ids() {
        let (base,t)=server(vec![("GET /api/v1/health ",HEALTH.as_bytes().to_vec()),("GET /api/v1/model ",br#"{"loaded_dtype":"float16","config":{"num_step":32}}"#.to_vec()),("GET /api/v1/presets ",br#"{"items":[{"id":"voice1","name":"Sample","ref_text":"private","prompt_pt":"secret.pt"}]}"#.to_vec())]);
        let s=status_at(&base).unwrap();t.join().unwrap();
        assert_eq!(s["voices"],json!([{"id":"voice1","name":"Sample"}]));
        assert!(!s.to_string().contains("private"));assert_eq!(s["steps"],32);
    }
    #[test]
    fn wave_contract_and_no_auth() {
        let mut wav=vec![0u8;48];wav[0..4].copy_from_slice(b"RIFF");wav[8..12].copy_from_slice(b"WAVE");wav[12..16].copy_from_slice(b"fmt ");wav[16..20].copy_from_slice(&16u32.to_le_bytes());wav[20]=1;wav[36..40].copy_from_slice(b"data");wav[40..44].copy_from_slice(&4u32.to_le_bytes());assert!(!valid_wave(&wav[..44]));assert!(valid_wave(&wav));
        let (base,t)=server(vec![("GET /api/v1/health ",HEALTH.as_bytes().to_vec()),("POST /v1/audio/speech ",wav)]);
        assert!(synth_at(&base,"山 & 海","").unwrap().starts_with("data:audio/wav;base64,"));
        let seen=t.join().unwrap();
        let req:Value=serde_json::from_str(seen[1].split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(req,json!({"model":"omnivoice","voice":"","input":"山 & 海","response_format":"wav"}));
    }
    #[test]
    fn refuses_unrelated_service_or_missing_preset() {
        let (base,t)=server(vec![("GET /api/v1/health ",br#"{"status":"ok","service":"other"}"#.to_vec())]);
        assert!(synth_at(&base,"正文","").unwrap_err().contains("拒绝发送"));assert_eq!(t.join().unwrap().len(),1);
        let (base,t)=server(vec![("GET /api/v1/health ",HEALTH.as_bytes().to_vec()),("GET /api/v1/presets ",br#"{"items":[]}"#.to_vec())]);
        assert!(synth_at(&base,"正文","deleted").unwrap_err().contains("不存在"));assert_eq!(t.join().unwrap().len(),2);
    }
}
