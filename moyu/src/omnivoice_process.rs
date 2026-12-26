//! Lifecycle for the existing user-selected, local-only OmniVoice package.
use super::{R, err};
use std::{fs,io::Write,path::{Path,PathBuf},process::{Child,Command,Stdio},sync::{Mutex,atomic::{AtomicU64,Ordering}},time::{Duration,Instant},net::{TcpStream,SocketAddr}};
use std::os::windows::{process::CommandExt,io::{AsRawHandle,FromRawHandle,OwnedHandle}};
use windows_sys::Win32::System::JobObjects::{CreateJobObjectW,AssignProcessToJobObject,SetInformationJobObject,JobObjectExtendedLimitInformation,JOBOBJECT_EXTENDED_LIMIT_INFORMATION,JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE};
const MIN:&[&str]=&[
 "runtime/python/python.exe","runtime/python/python311.dll",
 "runtime/python/Lib/site-packages/torch/__init__.py","runtime/python/Lib/site-packages/fastapi/__init__.py","runtime/python/Lib/site-packages/uvicorn/__init__.py","runtime/python/Lib/site-packages/transformers/__init__.py",
 "studio/server.py","studio/engine.py","studio/__init__.py","omnivoice/models/omnivoice.py","web/index.html",
 "checkpoints/OmniVoice/config.json","checkpoints/OmniVoice/model.safetensors","checkpoints/OmniVoice/tokenizer.json","checkpoints/OmniVoice/tokenizer_config.json","checkpoints/OmniVoice/audio_tokenizer/model.safetensors","checkpoints/OmniVoice/audio_tokenizer/config.json","checkpoints/OmniVoice/audio_tokenizer/preprocessor_config.json",
 "checkpoints/paraformer-zh-en-ts/model.sherpa.int8.onnx","checkpoints/paraformer-zh-en-ts/tokens_sherpa.txt"];
pub fn validate(p:&Path)->R<PathBuf>{
 if !p.is_absolute(){return Err("请选择 OmniVoice_V1 本地绝对目录".into())}
 let r=fs::canonicalize(p).map_err(|_|"未找到 OmniVoice 本地安装目录")?;
 let s=r.to_string_lossy();
 if s.starts_with(r"\\?\UNC\")||s.starts_with(r"\\")&&!s.starts_with(r"\\?\"){return Err("OmniVoice 仅支持本地磁盘目录".into())}
 for f in MIN {let child=fs::canonicalize(r.join(f)).map_err(|_|format!("OmniVoice 缺少本地文件：{f}"))?;if !child.starts_with(&r)||!child.is_file(){return Err(format!("OmniVoice 文件路径无效：{f}"))}}
 Ok(s.strip_prefix(r"\\?\").map(PathBuf::from).unwrap_or(r.clone()))
}
pub fn discover(dir:&str)->R<PathBuf>{
 if !dir.trim().is_empty(){return validate(Path::new(dir))}
 if let Some(root)=std::env::var_os("OMNIVOICE_HOME"){return validate(Path::new(&root))}
 if let Ok(exe)=std::env::current_exe(){for p in exe.ancestors().skip(1).take(6){let r=p.join("OmniVoice_V1");if r.is_dir(){return validate(&r)}}}
 Err("未找到 OmniVoice_V1；请选择已有本地整合包目录（不会下载模型）".into())
}
pub fn listening()->bool{TcpStream::connect_timeout(&"127.0.0.1:7861".parse::<SocketAddr>().unwrap(),Duration::from_millis(300)).is_ok()}
static OWNED:Mutex<Option<Owned>>=Mutex::new(None);
static CANCELLED:AtomicU64=AtomicU64::new(0);
pub fn cancelled(id:u64)->bool{id<=CANCELLED.load(Ordering::Acquire)}
pub fn check(id:u64)->R<()>{if cancelled(id){Err("OmniVoice 请求已取消".into())}else{Ok(())}}
struct Owned { child:Child, job:Option<OwnedHandle>, ready:PathBuf, id:u64, root:PathBuf, resident:bool, warmed:bool }
impl Drop for Owned{
 fn drop(&mut self){drop(self.job.take());let _=self.child.kill();let _=self.child.wait();let _=fs::remove_file(&self.ready);}
}
fn job_for(child:&mut Child)->R<OwnedHandle>{
 unsafe{
  let raw=CreateJobObjectW(std::ptr::null(),std::ptr::null());
  if raw.is_null(){return Err("无法创建 OmniVoice 受控进程组".into())}
  let job=OwnedHandle::from_raw_handle(raw);
  let mut info:JOBOBJECT_EXTENDED_LIMIT_INFORMATION=std::mem::zeroed();
  info.BasicLimitInformation.LimitFlags=JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if SetInformationJobObject(job.as_raw_handle(),JobObjectExtendedLimitInformation,&info as *const _ as _,std::mem::size_of_val(&info) as u32)==0
    || AssignProcessToJobObject(job.as_raw_handle(),child.as_raw_handle())==0{
   return Err("无法将 OmniVoice 放入安全可回收的进程组".into())
  }
  Ok(job)
 }
}
// Local project imports only. Offline model libraries plus Python-level network
// audit guard prevent network fallback/downloads from the owned worker.
const BOOTSTRAP:&str=r#"
import sys, runpy
root = sys.argv.pop(1)
resident = sys.argv.pop(1) == 'resident'
sys.path.insert(0, root)
def restrict(event, args):
    if event in ('socket.getaddrinfo','socket.gethostbyname','socket.gethostbyname_ex'):
        host = args[0]
        if host not in (None, '', 'localhost', '127.0.0.1', '::1', b'localhost', b'127.0.0.1', b'::1'):
            raise PermissionError('OmniVoice offline host only')
    if event in ('socket.connect','socket.bind'):
        addr = args[1]
        if not isinstance(addr, tuple) or addr[0] not in ('127.0.0.1','::1','localhost'):
            raise PermissionError('OmniVoice loopback only')
sys.addaudithook(restrict)
# Only this owned process sees the selected memory policy. Never write model_config.json.
from studio.engine import ModelConfigStore
_original_get = ModelConfigStore.get
def _owned_get(self):
    cfg = _original_get(self)
    cfg['offload_tokenizer'] = not resident
    return cfg
ModelConfigStore.get = _owned_get
runpy.run_module('studio.server', run_name='__main__')
"#;
fn launch(root:&Path,id:u64,resident:bool)->R<Owned>{
 check(id)?;
 let ready=std::env::temp_dir().join(format!("moyu-omnivoice-{}-{id}.ready",std::process::id()));
 let mut f=fs::OpenOptions::new().write(true).create_new(true).open(&ready).map_err(err)?;
 if let Err(e)=f.write_all(b"pending"){drop(f);let _=fs::remove_file(&ready);return Err(err(e))}
 drop(f);
 let mut cmd=Command::new(root.join("runtime/python/python.exe"));
 cmd.args(["-I","-B","-u","-X","utf8","-c",BOOTSTRAP]).arg(root).arg(if resident{"resident"}else{"eco"})
    .args(["--host","127.0.0.1","--port","7861","--no-browser","--ready-file"]).arg(&ready)
    .current_dir(root).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
    .creation_flags(0x08000000).env("HF_HUB_OFFLINE","1").env("TRANSFORMERS_OFFLINE","1")
    .env("HF_DATASETS_OFFLINE","1").env("HF_HUB_DISABLE_TELEMETRY","1").env("DO_NOT_TRACK","1")
    .env("OMNIVOICE_NO_BROWSER","1").env("HF_HOME",root.join("cache/hf")).env("MODELSCOPE_CACHE",root.join("cache/modelscope"))
    .env_remove("HF_ENDPOINT").env_remove("OMNIVOICE_READY_FILE").env_remove("HTTP_PROXY").env_remove("HTTPS_PROXY").env_remove("ALL_PROXY").env("NO_PROXY","*");
 let path=std::env::join_paths(std::iter::once(root.join("runtime/ffmpeg/bin")).chain(std::env::var_os("PATH").into_iter().flat_map(|p|std::env::split_paths(&p).collect::<Vec<_>>()))).map_err(err)?;
 cmd.env("PATH",path);
 let mut child=match cmd.spawn(){Ok(c)=>c,Err(e)=>{let _=fs::remove_file(&ready);return Err(format!("OmniVoice 本地服务无法启动：{e}"))}};
 match job_for(&mut child){
  Ok(job)=>Ok(Owned{child,job:Some(job),ready,id,root:root.to_path_buf(),resident,warmed:false}),
  Err(e)=>{let _=child.kill();let _=child.wait();let _=fs::remove_file(&ready);Err(e)}
 }
}
pub fn is_owned()->bool{if let Ok(mut g)=OWNED.lock(){if g.as_mut().is_some_and(|p|p.child.try_wait().ok().flatten().is_some()){drop(g.take())}g.is_some()}else{false}}
pub fn cancel(id:u64){
 CANCELLED.fetch_max(id,Ordering::AcqRel);
 if let Ok(mut g)=OWNED.lock(){if g.as_ref().is_some_and(|p|p.id<=id){drop(g.take())}}
}
pub fn release_owned(id:u64)->bool{
 if let Ok(mut g)=OWNED.lock(){if g.as_ref().is_some_and(|p|p.id<=id){drop(g.take());return true}}
 false
}
pub fn owned_directory()->Option<PathBuf>{if !is_owned(){return None}OWNED.lock().ok().and_then(|v|v.as_ref().map(|p|p.root.clone()))}
pub fn warmed()->bool{if !is_owned(){return false}OWNED.lock().map(|v|v.as_ref().is_some_and(|p|p.warmed)).unwrap_or(false)}
pub fn mark_warmed(id:u64){if !cancelled(id){if let Ok(mut g)=OWNED.lock(){if let Some(p)=g.as_mut(){if p.id==id{p.warmed=true}}}}}
pub fn shutdown(){cancel(u64::MAX)}
pub fn start_or_reuse(dir:&str,id:u64,resident:bool,verify:impl Fn()->bool)->R<()>{
 check(id)?;
 let requested=discover(dir).ok();
 if is_owned(){if let Ok(mut g)=OWNED.lock(){check(id)?;if g.as_ref().is_some_and(|p|p.resident!=resident||requested.as_ref().is_some_and(|r|r!=&p.root)){drop(g.take())}}}
 check(id)?;
 // Only reuse a healthy compatible server. Never stop unknown/external processes.
 if listening(){
  if verify(){check(id)?;if is_owned(){if let Ok(mut g)=OWNED.lock(){check(id)?;if let Some(p)=g.as_mut(){p.id=p.id.max(id)}}}return check(id)}
  return Err("7861 端口已被其他程序占用或 OmniVoice 尚未就绪；不会关闭它".into())
 }
 let root=discover(dir)?;
 {
  let mut g=OWNED.lock().map_err(|_|"OmniVoice 启动状态无效")?;
  check(id)?;
  if let Some(p)=g.as_mut(){ if p.child.try_wait().map_err(err)?.is_some(){drop(g.take())}}
  if g.is_none(){*g=Some(launch(&root,id,resident)?);}
 }
 let end=Instant::now()+Duration::from_secs(35);
 loop{
  check(id)?;
  let ready={
   let mut g=OWNED.lock().map_err(|_|"OmniVoice 启动状态无效")?;
   let p=g.as_mut().ok_or("OmniVoice 启动已取消")?;
   if p.child.try_wait().map_err(err)?.is_some(){drop(g.take());return Err("OmniVoice 本地服务启动失败；请检查模型和运行环境".into())}
   fs::read_to_string(&p.ready).is_ok_and(|s|s.trim()=="ready")
  };
  if ready&&verify(){return check(id)}
  if Instant::now()>=end{cancel(id);return Err("OmniVoice 本地服务启动超时；已回收本次进程".into())}
  std::thread::sleep(Duration::from_millis(150));
 }
}
