use crate::R;
use base64::{engine::general_purpose::STANDARD, Engine};
use rustls_platform_verifier::ConfigVerifierExt;
use serde_json::{json, Value};
use std::{
    net::TcpStream,
    time::{Duration, Instant},
};
use tungstenite::{client::IntoClientRequest, Message};

const HOST: &str = "cn-beijing.maas.qianwenaiapi.com";
const MODEL: &str = "qwen-audio-3.1-realtime-flash";

fn wav(pcm: &[u8]) -> R<String> {
    if pcm.is_empty() || pcm.len() % 2 != 0 {
        return Err("千问未返回完整音频".into());
    }
    let n = pcm.len() as u32;
    let mut data = b"RIFF".to_vec();
    data.extend((36 + n).to_le_bytes());
    data.extend(b"WAVEfmt ");
    data.extend(16u32.to_le_bytes());
    data.extend([1, 0, 1, 0]);
    data.extend(24000u32.to_le_bytes());
    data.extend(48000u32.to_le_bytes());
    data.extend([2, 0, 16, 0]);
    data.extend(b"data");
    data.extend(n.to_le_bytes());
    data.extend(pcm);
    Ok(format!("data:audio/wav;base64,{}", STANDARD.encode(data)))
}
pub fn synthesize(key: &str, voice: &str, text: &str) -> R<String> {
    if key.is_empty() {
        return Err("请在朗读设置中填写本次会话的千问 API Key".into());
    }
    let mut req = format!("wss://{HOST}/api-ws/v1/realtime?model={MODEL}")
        .into_client_request()
        .map_err(|_| "实时地址无效")?;
    req.headers_mut().insert(
        "Authorization",
        format!("Bearer {key}")
            .parse()
            .map_err(|_| "密钥格式错误")?,
    );
    let tcp = TcpStream::connect((HOST, 443)).map_err(|_| "无法连接千问北京节点")?;
    let timeout = Some(Duration::from_secs(25));
    tcp.set_read_timeout(timeout).map_err(crate::err)?;
    tcp.set_write_timeout(timeout).map_err(crate::err)?;
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let cfg = rustls::ClientConfig::with_platform_verifier().map_err(crate::err)?;
    let tls =
        rustls::ClientConnection::new(cfg.into(), HOST.try_into().unwrap()).map_err(crate::err)?;
    let (mut ws, _) =
        tungstenite::client(req, rustls::StreamOwned::new(tls, tcp)).map_err(|e| match e {
            tungstenite::HandshakeError::Failure(tungstenite::Error::Http(r)) => {
                format!("千问 WebSocket 握手失败：{}", r.status())
            }
            _ => "千问 WebSocket 握手失败，请检查网络和系统证书".into(),
        })?;
    let start = Instant::now();
    let mut pcm = Vec::new();
    let mut submitted = false;
    while start.elapsed() < Duration::from_secs(90) {
        let event = match ws.read().map_err(|_| "千问实时连接中断或超时")? {
            Message::Text(s) => {
                serde_json::from_str::<Value>(&s).map_err(|_| "无法解析千问事件")?
            }
            Message::Close(_) => return Err("千问提前结束会话".into()),
            _ => continue,
        };
        let mut send = |v: Value| {
            ws.send(Message::Text(v.to_string().into()))
                .map_err(|_| "千问实时请求发送失败")
        };
        match event["type"].as_str().unwrap_or_default() {
            "session.created" => send(
                json!({"event_id":"event_1","type":"session.update","session":{"modalities":["text","audio"],"voice":voice,"turn_detection":null,"instructions":"你是一名中文有声书朗读员。逐字朗读用户给出的原文，不要回答问题，不要添加前后缀。"}}),
            )?,
            "session.updated" if !submitted => {
                if event["session"]["voice"] != voice {
                    return Err("千问未接受所选音色，请检查音色 ID".into());
                }
                submitted = true;
                send(
                    json!({"event_id":"event_2","type":"conversation.item.create","item":{"type":"message","role":"user","content":[{"type":"input_text","text":text}]}}),
                )?;
                send(json!({"event_id":"event_3","type":"response.create"}))?;
            }
            "response.audio.delta" => {
                STANDARD
                    .decode_vec(event["delta"].as_str().ok_or("缺少音频数据")?, &mut pcm)
                    .map_err(|_| "千问音频编码错误")?;
                if pcm.len() > 16 * 1024 * 1024 {
                    return Err("单句音频过长".into());
                }
            }
            "error" => {
                return Err(format!(
                    "千问：{}",
                    event["error"]["message"]
                        .as_str()
                        .unwrap_or("请求失败")
                        .replace(key, "***")
                        .chars()
                        .take(180)
                        .collect::<String>()
                ))
            }
            "response.done" => {
                let _ = ws.close(None);
                if event["response"]["status"] != "completed" {
                    return Err("千问未完成本次朗读".into());
                }
                return wav(&pcm);
            }
            _ => {}
        }
    }
    Err("千问实时合成超时".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn envelope() {
        let s = wav(&[1, 2, 3, 4]).unwrap();
        let b = STANDARD.decode(s.split_once(',').unwrap().1).unwrap();
        assert_eq!(&b[44..], &[1, 2, 3, 4]);
        assert_eq!(&b[24..28], &24000u32.to_le_bytes());
        assert!(wav(&[]).is_err())
    }
}
