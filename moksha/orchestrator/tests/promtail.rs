use std::os::unix::fs::PermissionsExt;
use std::process::Command;

use moksha_orchestrator::compose::{LOKI_TOKEN_SECRET, render_promtail};
use moksha_orchestrator::config::{Config, Network};
use serde_yaml::Value;

const BASE: &str = include_str!("fixtures/testnet.toml");
const PROMTAIL: &str = include_str!("fixtures/promtail.toml");

#[test]
fn validates_optional_promtail_config() {
    assert!(Config::parse(BASE).unwrap().promtail.is_none());
    assert!(
        Config::parse(&format!("{BASE}{PROMTAIL}"))
            .unwrap()
            .promtail
            .is_some()
    );
    for invalid in [
        "[promtail]".to_owned(),
        PROMTAIL.replace("loki_push_url =", "push_url ="),
        PROMTAIL.replace("https://loki.example.com", "http://loki.example.com"),
        PROMTAIL.replace(
            "https://loki.example.com",
            "https://user:pass@loki.example.com",
        ),
        PROMTAIL.replace("https://loki.example.com/loki/api/v1/push", "not a URL"),
        PROMTAIL.replace("FAKE_LOKI_TOKEN", "  "),
        PROMTAIL.replace("FAKE_LOKI_TOKEN", "line\\nbreak"),
        PROMTAIL.replace("moksha-test-1", "  "),
        PROMTAIL.replace("moksha-test-1", "line\\nbreak"),
    ] {
        assert!(
            Config::parse(&format!("{BASE}\n{invalid}")).is_err(),
            "accepted {invalid}"
        );
    }
    for field in ["loki_push_url", "loki_push_token", "instance"] {
        let incomplete = PROMTAIL
            .lines()
            .filter(|line| !line.starts_with(field))
            .collect::<Vec<_>>()
            .join("\n");
        assert!(Config::parse(&format!("{BASE}\n{incomplete}")).is_err());
    }
}

#[test]
fn discovery_is_scoped_and_labels_preserve_literal_values() {
    let config = Config::parse(&format!("{BASE}{PROMTAIL}")).unwrap();
    let mut promtail = config.promtail.unwrap();
    promtail.instance = "host's ${instance}: #1".to_owned();
    promtail.loki_push_url = "https://loki.example.com/loki/api/v1/push?source='moksha'"
        .parse()
        .unwrap();
    for network in [Network::Mainnet, Network::Testnet] {
        let text = render_promtail(&promtail, network);
        assert!(!text.contains(&promtail.loki_push_token));
        let yaml: Value = serde_yaml::from_str(&text).unwrap();
        assert_eq!(
            yaml["clients"][0]["url"].as_str().unwrap(),
            promtail.loki_push_url.as_str()
        );
        assert_eq!(
            yaml["clients"][0]["bearer_token_file"],
            format!("/run/secrets/{LOKI_TOKEN_SECRET}")
        );
        let job = &yaml["scrape_configs"][0];
        let discovery = job["docker_sd_configs"].as_sequence().unwrap();
        assert_eq!(discovery.len(), 3);
        for (source, service) in discovery.iter().zip(["web", "sync-server", "cloudflared"]) {
            assert_eq!(source["filters"][0]["name"], "label");
            let filters = source["filters"][0]["values"].as_sequence().unwrap();
            assert_eq!(filters.len(), 2);
            assert_eq!(
                filters[0],
                format!("com.docker.compose.project=moksha-{}", network.as_str())
            );
            assert_eq!(filters[1], format!("com.docker.compose.service={service}"));
        }
        let rules = job["relabel_configs"].as_sequence().unwrap();
        let host = rules
            .iter()
            .find(|rule| rule["target_label"] == "host")
            .unwrap();
        assert_eq!(host["replacement"], "host's $${instance}: #1");
    }
}

#[test]
fn generate_writes_token_as_a_private_directory_secret() {
    let dir = tempfile::tempdir().unwrap();
    let config_path = dir.path().join("config.toml");
    let deploy = dir.path().join("deploy");
    std::fs::write(&config_path, format!("{BASE}{PROMTAIL}")).unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_moksha-orchestrator"))
        .arg("generate")
        .arg("--config")
        .arg(&config_path)
        .arg("--out")
        .arg(&deploy)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    for text in [
        std::fs::read_to_string(deploy.join("docker-compose.yml")).unwrap(),
        std::fs::read_to_string(deploy.join("promtail.yml")).unwrap(),
        std::fs::read_to_string(deploy.join(".env")).unwrap(),
        String::from_utf8(output.stdout).unwrap(),
        String::from_utf8(output.stderr).unwrap(),
    ] {
        assert!(!text.contains("FAKE_LOKI_TOKEN"));
    }
    let secrets = deploy.join("secrets");
    assert_eq!(
        std::fs::metadata(&secrets).unwrap().permissions().mode() & 0o777,
        0o700
    );
    let token = secrets.join(LOKI_TOKEN_SECRET);
    assert_eq!(std::fs::read_to_string(&token).unwrap(), "FAKE_LOKI_TOKEN");
    assert_eq!(
        std::fs::metadata(token).unwrap().permissions().mode() & 0o777,
        0o644
    );
}
