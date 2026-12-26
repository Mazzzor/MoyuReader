fn main() {
    let expected = env!("CARGO_PKG_VERSION");
    let config: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string("tauri.conf.json").expect("read Tauri config"),
    )
    .expect("parse Tauri config");
    assert_eq!(
        config["version"].as_str(),
        Some(expected),
        "Cargo.toml and tauri.conf.json must use the same version"
    );
    println!("cargo:rerun-if-changed=tauri.conf.json");
    tauri_build::build()
}
