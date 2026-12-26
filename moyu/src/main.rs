#![windows_subsystem = "windows"]
mod realtime;
mod speech_api;
mod omnivoice;
mod omnivoice_process;
use base64::Engine;
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::{fs, path::PathBuf};
type R<T> = Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn txt(p: &std::path::Path) -> bool {
    p.extension().is_some_and(|s| s.eq_ignore_ascii_case("txt"))
}
#[tauri::command]
async fn pick(folder: bool) -> Vec<PathBuf> {
    tauri::async_runtime::spawn_blocking(move || {
        let d = rfd::FileDialog::new();
        if folder {
            d.pick_folder().into_iter().collect()
        } else {
            d.add_filter("小说", &["txt"])
                .pick_files()
                .unwrap_or_default()
        }
    })
    .await
    .unwrap_or_default()
}
#[tauri::command]
async fn entries(paths: Vec<PathBuf>, expand: bool) -> R<Vec<Value>> {
    let mut out = vec![];
    for p in paths {
        let list = if expand && p.is_dir() {
            fs::read_dir(p)
                .map_err(err)?
                .flatten()
                .map(|x| x.path())
                .collect()
        } else {
            vec![p]
        };
        for f in list {
            let dir = f.is_dir();
            let name = f.file_name().unwrap_or_default().to_string_lossy();
            if !name.starts_with('.') && (dir || txt(&f)) {
                out.push(json!({"path":f,"title":name,"dir":dir}))
            }
        }
    }
    Ok(out)
}
#[tauri::command]
async fn read_book(path: PathBuf) -> R<String> {
    if !txt(&path) || !path.is_file() {
        return Err("找不到 TXT 文件，请检查原文件位置".into());
    }
    let bytes = fs::read(path).map_err(err)?;
    if let Some((enc, n)) = encoding_rs::Encoding::for_bom(&bytes) {
        return Ok(enc.decode(&bytes[n..]).0.into_owned());
    }
    match String::from_utf8(bytes) {
        Ok(s) => Ok(s),
        Err(e) => Ok(encoding_rs::GB18030.decode(e.as_bytes()).0.into_owned()),
    }
}
fn import(db: Connection) -> rusqlite::Result<Value> {
    let mut q=db.prepare("SELECT b.path,b.title,coalesce(p.chapter_idx,0),coalesce(p.sentence_idx,0) FROM books b LEFT JOIN progress p ON b.id=p.book_id ORDER BY last_read_at DESC")?;
    let books=q.query_map([],|r|Ok(json!({"path":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"c":r.get::<_,i64>(2)?,"i":r.get::<_,i64>(3)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut settings = json!({});
    let mut st = db.prepare("SELECT key,value FROM settings")?;
    for pair in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (k, v) = pair?;
        settings[k] = json!(v)
    }
    Ok(json!({"books":books,"settings":settings}))
}
#[tauri::command]
fn legacy() -> R<Value> {
    let p = PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default())
        .join("MoyuReader/library.db");
    if !p.exists() {
        return Ok(Value::Null);
    }
    import(Connection::open_with_flags(p, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?)
        .map_err(err)
}
#[tauri::command]
async fn voices() -> R<Vec<String>> {
    tauri::async_runtime::spawn_blocking(|| {
        msedge_tts::voice::get_voices_list()
            .map(|vs| {
                vs.into_iter()
                    .filter_map(|v| v.short_name)
                    .filter(|n| n.starts_with("zh-"))
                    .collect()
            })
            .map_err(err)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
async fn speak(text: String, voice: String, rate: i32) -> R<String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !voice.starts_with("zh-")
            || !voice.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
            || text.len() > 4096
        {
            return Err("音色或句子长度无效".into());
        }
        let (locale, id) = voice.rsplit_once('-').ok_or("音色无效")?;
        let config = msedge_tts::tts::SpeechConfig {
            voice_name: format!("Microsoft Server Speech Text to Speech Voice ({locale}, {id})"),
            audio_format: "audio-24khz-48kbitrate-mono-mp3".into(),
            pitch: 0,
            volume: 0,
            rate: rate.clamp(-50, 100),
        };
        let mut client = msedge_tts::tts::client::connect().map_err(err)?;
        let data = client.synthesize(&text, &config).map_err(err)?.audio_bytes;
        if data.is_empty() {
            return Err("未收到音频".into());
        }
        Ok(base64::engine::general_purpose::STANDARD.encode(data))
    })
    .await
    .map_err(err)?
}
#[tauri::command]
fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            pick,
            entries,
            read_book,
            legacy,
            app_version,
            voices,
            speak,
            speech_api::model_speech,
            omnivoice::omnivoice_status,
            omnivoice::omnivoice_prepare,
            omnivoice::omnivoice_cancel,
            omnivoice::omnivoice_speak,
        ])
        .build(tauri::generate_context!())
        .expect("墨雨启动失败")
        .run(|_, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                omnivoice::shutdown();
            }
        });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_library() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE books(id,path,title,last_read_at);CREATE TABLE progress(book_id,chapter_idx,sentence_idx);CREATE TABLE settings(key,value);INSERT INTO books VALUES(1,'a.txt','样例',1);INSERT INTO progress VALUES(1,2,8);INSERT INTO settings VALUES('novel_dir','D:');").unwrap();
        let a = import(db).unwrap();
        assert_eq!(a["books"][0]["i"], 8);
        assert_eq!(a["books"][0]["c"], 2);
        assert_eq!(a["settings"]["novel_dir"], "D:");
    }
    #[test]
    fn gbk() {
        let dir = std::env::temp_dir().join(format!("moyu-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let p = dir.join("样例.txt");
        fs::write(&p, [0xd6, 0xd0, 0xce, 0xc4]).unwrap();
        assert_eq!(
            tauri::async_runtime::block_on(read_book(p.clone())).unwrap(),
            "中文"
        );
        fs::remove_file(p).unwrap();
        fs::remove_dir(dir).unwrap();
    }
    #[test]
    #[ignore]
    fn online() {
        let data = tauri::async_runtime::block_on(speak(
            "这是墨雨阅读的语音测试。".into(),
            "zh-CN-XiaoxiaoNeural".into(),
            0,
        ))
        .unwrap();
        assert!(data.len() > 500);
        println!("audio base64 length {}", data.len());
    }
}
