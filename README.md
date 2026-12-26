# 墨雨阅读增强版 v0.10.1

Windows 10/11 · Rust + Tauri 2 · WebView2

请安装 Rust MSVC、Visual Studio C++ 构建工具、Windows SDK 与 WebView2。进入 moyu 目录运行：

```powershell
cargo test --locked --release
cargo build --locked --release
```

产物：moyu/target/release/moyu.exe。模型、密钥、书籍与个人数据不随源码分发。可在应用中选择本地 OmniVoice 目录，或设置 OMNIVOICE_HOME。

[使用说明](moyu/README.md) · [更新日志](moyu/CHANGELOG.md)
