use super::{err, json, R};
use base64::Engine;
use std::{sync::Arc, time::Duration};
fn request(
    endpoint: String,
    model: String,
    voice: String,
    key: String,
    text: String,
    format: String,
) -> R<String> {
    let url = tauri::Url::parse(&endpoint).map_err(|_| "请填写完整的语音接口地址")?;
    let local = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    if !(url.scheme() == "https" || (local && url.scheme() == "http"))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err("请使用 HTTPS 接口，本机回环地址可用 HTTP；密钥请单独填写".into());
    }
    if model.trim().is_empty()
        || voice.trim().is_empty()
        || text.is_empty()
        || !matches!(format.as_str(), "mp3" | "wav")
    {
        return Err("请检查模型、音色和音频格式".into());
    }
    if model == "qwen-audio-3.1-realtime-flash" {
        if url.origin().ascii_serialization() != "https://cn-beijing.maas.qianwenaiapi.com"
            || !matches!(
                url.path().trim_end_matches('/'),
                "" | "/compatible-mode/v1"
                    | "/api-ws/v1/realtime"
                    | "/compatible-mode/v1/audio/speech"
            )
        {
            return Err("千问实时模型请填写北京区地址 https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1".into());
        }
        return crate::realtime::synthesize(&key, &voice, &text);
    }
    let tls = ureq::tls::TlsConfig::builder()
        .unversioned_rustls_crypto_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
        .root_certs(ureq::tls::RootCerts::PlatformVerifier)
        .build();
    let mut config = ureq::config::Config::builder()
        .tls_config(tls)
        .timeout_global(Some(Duration::from_secs(90)))
        .max_redirects(0);
    if local {
        config = config.proxy(None)
    }
    let agent = config.build().new_agent();
    let mut req = agent.post(url.as_str());
    if !key.is_empty() {
        req = req.header("Authorization", format!("Bearer {key}"))
    }
    let mut res = req
        .send_json(json!({"model":model,"voice":voice,"input":text,"response_format":format}))
        .map_err(|e| match e {
            ureq::Error::StatusCode(code) => {
                format!("模型接口 HTTP {code}，请检查地址、密钥、模型及配额")
            }
            _ => "无法连接模型接口，请检查网络、证书或接口地址".to_string(),
        })?;
    if !res.status().is_success() {
        return Err("请直接填写最终接口地址，不支持重定向".into());
    }
    let bytes = res
        .body_mut()
        .with_config()
        .limit(16 * 1024 * 1024)
        .read_to_vec()
        .map_err(err)?;
    let mime = if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE") {
        "audio/wav"
    } else if bytes.starts_with(b"ID3")
        || (bytes.len() > 3 && bytes[0] == 255 && bytes[1] & 224 == 224)
    {
        "audio/mpeg"
    } else {
        return Err("接口没有返回 MP3/WAV 音频，请检查响应格式".into());
    };
    Ok(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}
#[tauri::command]
pub async fn model_speech(
    endpoint: String,
    model: String,
    voice: String,
    key: String,
    text: String,
    format: String,
) -> R<String> {
    tauri::async_runtime::spawn_blocking(move || request(endpoint, model, voice, key, text, format))
        .await
        .map_err(err)?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_audio() {
        use std::{
            io::{Read, Write},
            net::TcpListener,
        };
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/audio/speech", listener.local_addr().unwrap());
        let worker = std::thread::spawn(move || {
            let (mut conn, _) = listener.accept().unwrap();
            conn.set_read_timeout(Some(Duration::from_secs(4))).unwrap();
            let mut data = Vec::new();
            let mut buf = [0; 2048];
            loop {
                let n = conn.read(&mut buf).unwrap();
                assert!(n > 0);
                data.extend_from_slice(&buf[..n]);
                if data.ends_with(b"}") {
                    break;
                }
            }
            let s = String::from_utf8(data).unwrap();
            assert!(s.starts_with("POST /v1/audio/speech "));
            assert!(s.to_lowercase().contains("authorization: bearer test"));
            let v: serde_json::Value =
                serde_json::from_str(s.split_once("\r\n\r\n").unwrap().1).unwrap();
            assert_eq!(
                v,
                json!({"model":"demo","voice":"v","input":"山 & 海","response_format":"wav"})
            );
            conn.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Length: 12\r\nConnection: close\r\n\r\nRIFF1234WAVE",
            )
            .unwrap();
        });
        let result = request(
            url,
            "demo".into(),
            "v".into(),
            "test".into(),
            "山 & 海".into(),
            "wav".into(),
        )
        .unwrap();
        worker.join().unwrap();
        assert!(result.starts_with("data:audio/wav;base64,"));
    }
}

#[cfg(test)]
#[test]
#[ignore]
fn qwen_live_preview() {
    let mut key = String::new();
    std::io::stdin().read_line(&mut key).unwrap();
    let audio = request(
        "https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1".into(),
        "qwen-audio-3.1-realtime-flash".into(),
        "longanfengyue_v3.1".into(),
        key.trim().into(),
        "夜雨敲窗，她翻开了下一页。".into(),
        "mp3".into(),
    )
    .unwrap();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(audio.split_once(',').unwrap().1)
        .unwrap();
    assert!(bytes.len() > 4800);
    println!("PCM seconds: {}", (bytes.len() - 44) as f64 / 48000.);
    std::fs::write("reader-preview.wav", bytes).unwrap();
}
