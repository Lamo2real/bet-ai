//! Reads the web app address once, at build time, and hands it to the code as compile-time variables.
//!
//! Order: the environment variables BETAI_APP_URL and BETAI_AUTH_ORIGINS (set by CI from repository
//! variables), then ../desktop.config.json. That file is the only place the address is written down.

use std::{env, fs, path::Path};

fn origin_of(raw: &str, what: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    assert!(
        trimmed.starts_with("https://") && !trimmed["https://".len()..].contains('/'),
        "{what} must be an https origin without a path, got {raw:?}"
    );
    trimmed.to_string()
}

fn main() {
    let config_path = Path::new("../desktop.config.json");
    println!("cargo:rerun-if-changed={}", config_path.display());
    println!("cargo:rerun-if-env-changed=BETAI_APP_URL");
    println!("cargo:rerun-if-env-changed=BETAI_AUTH_ORIGINS");

    let file: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(config_path).expect("apps/desktop/desktop.config.json is missing"),
    )
    .expect("apps/desktop/desktop.config.json is not valid JSON");

    let from_env = |name: &str| env::var(name).ok().filter(|v| !v.trim().is_empty());

    let app_url = from_env("BETAI_APP_URL").unwrap_or_else(|| {
        file["appUrl"]
            .as_str()
            .expect("desktop.config.json needs appUrl")
            .to_string()
    });
    let app_url = origin_of(&app_url, "appUrl");

    let auth_origins: Vec<String> = match from_env("BETAI_AUTH_ORIGINS") {
        Some(list) => list
            .split(',')
            .filter(|s| !s.trim().is_empty())
            .map(|s| origin_of(s, "BETAI_AUTH_ORIGINS"))
            .collect(),
        None => file["authOrigins"]
            .as_array()
            .expect("desktop.config.json needs authOrigins (a list)")
            .iter()
            .map(|v| origin_of(v.as_str().expect("authOrigins holds strings"), "authOrigins"))
            .collect(),
    };

    println!("cargo:rustc-env=BETAI_APP_URL={app_url}");
    println!("cargo:rustc-env=BETAI_AUTH_ORIGINS={}", auth_origins.join(","));

    tauri_build::build();
}
