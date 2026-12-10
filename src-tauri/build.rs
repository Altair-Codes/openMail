use std::collections::HashMap;
use std::path::Path;

fn parse_env_file(path: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(content) = std::fs::read_to_string(path) else {
        return map;
    };
    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let key = k.trim();
        let mut val = v.trim();
        if (val.starts_with('"') && val.ends_with('"') && val.len() >= 2)
            || (val.starts_with('\'') && val.ends_with('\'') && val.len() >= 2)
        {
            val = &val[1..val.len() - 1];
        }
        if !key.is_empty() && !val.is_empty() {
            map.insert(key.to_string(), val.to_string());
        }
    }
    map
}

fn inject_gmail_oauth_env() {
    let keys = ["OPENMAIL_GMAIL_CLIENT_ID", "OPENMAIL_GMAIL_CLIENT_SECRET"];
    for key in keys {
        println!("cargo:rerun-if-env-changed={key}");
    }

    let candidate_files = ["../.env.local", "../.env", ".env.local", ".env"];
    let mut merged = HashMap::new();
    for rel in candidate_files {
        let p = Path::new(rel);
        println!("cargo:rerun-if-changed={rel}");
        if p.exists() {
            for (k, v) in parse_env_file(p) {
                merged.entry(k).or_insert(v);
            }
        }
    }

    for key in keys {
        let env_missing = std::env::var(key)
            .map(|v| v.trim().is_empty())
            .unwrap_or(true);
        if env_missing {
            if let Some(val) = merged.get(key) {
                println!("cargo:rustc-env={key}={val}");
            }
        }
    }
}

fn main() {
    inject_gmail_oauth_env();
    tauri_build::build()
}
