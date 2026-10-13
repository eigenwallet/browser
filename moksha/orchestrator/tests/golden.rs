use std::path::Path;

use moksha_orchestrator::compose::render;
use moksha_orchestrator::config::Config;

const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";
const MAKER: &str =
    "/dns4/asb.example.org/tcp/443/wss/p2p/12D3KooWGAWDhDe68B89EScNMAR8XNzVSt8uMMWn8pwse6T2U68K";

fn check(name: &str, promtail: bool) {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests");
    let mut text = std::fs::read_to_string(root.join(format!("fixtures/{name}.toml"))).unwrap();
    if promtail {
        text.push_str(include_str!("fixtures/promtail.toml"));
    }
    let config = Config::parse(&text).unwrap();
    assert_eq!(config.page.maker_address, MAKER);
    let compose = render(&config, COMMIT).unwrap();

    for secret in [
        "FAKE_GITHUB",
        "FAKE_SYNC_TOKEN",
        "FAKE_TUNNEL_TOKEN",
        "FAKE_LOKI_TOKEN",
    ] {
        assert!(
            !compose.contains(secret),
            "{secret} leaked into the compose file"
        );
    }

    let suffix = if promtail { "-promtail" } else { "" };
    let golden = root.join(format!("golden/{name}{suffix}.yml"));
    if std::env::var_os("UPDATE_GOLDEN").is_some() {
        std::fs::write(&golden, &compose).unwrap();
    }
    let expected = std::fs::read_to_string(&golden).unwrap();
    assert_eq!(
        compose,
        expected,
        "{} differs; run with UPDATE_GOLDEN=1 if intended",
        golden.display()
    );
}

#[test]
fn mainnet() {
    check("mainnet", false);
}

#[test]
fn testnet() {
    check("testnet", false);
}

#[test]
fn mainnet_promtail() {
    check("mainnet", true);
}

#[test]
fn testnet_promtail() {
    check("testnet", true);
}

#[test]
fn rejects_a_page_without_a_maker_address() {
    let missing = include_str!("fixtures/mainnet.toml")
        .replace(&format!("maker_address = \"{MAKER}\"\n"), "");
    assert!(error(&missing).contains("missing field `maker_address`"));
}

#[test]
fn rejects_empty_or_whitespace_containing_maker_addresses() {
    for address in [
        "",
        "  ",
        "https://asb.example.org",
        "/dns4/example.org\\ninvalid",
    ] {
        let invalid = include_str!("fixtures/mainnet.toml").replace(MAKER, address);
        assert!(error(&invalid).contains("[page] maker_address"));
    }
}

#[test]
fn quotes_maker_address_and_escapes_compose_interpolation() {
    let text = include_str!("fixtures/mainnet.toml").replace(
        MAKER,
        " /dns4/example.org/tcp/443/x-parity-wss/%2F'$path ",
    );
    let config = Config::parse(&text).unwrap();
    let compose = render(&config, COMMIT).unwrap();
    let parsed: serde_yaml::Value = serde_yaml::from_str(&compose).unwrap();
    assert_eq!(
        parsed["services"]["web"]["build"]["args"]["VITE_MAKER_ADDRESS"]
            .as_str()
            .unwrap(),
        "/dns4/example.org/tcp/443/x-parity-wss/%2F'$$path"
    );
}

#[test]
fn only_configured_sync_servers_are_used() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests");
    let config = Config::load(&root.join("fixtures/mainnet.toml")).unwrap();
    assert_eq!(
        config.page.all_sync_server_urls(),
        ["https://sync.example.net/sync"]
    );
}

fn error(text: &str) -> String {
    match Config::parse(text) {
        Ok(_) => panic!("parsed a config that should have been rejected"),
        Err(error) => error.to_string(),
    }
}

#[test]
fn rejects_a_page_without_sync_servers() {
    let base = std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/testnet.toml"),
    )
    .unwrap();
    let none = base.replace(
        "sync_server_urls = [\"https://sync.example.net/sync/\"]\n",
        "sync_server_urls = []\n",
    );
    assert!(
        error(&none).contains("sync_server_urls is empty"),
        "{}",
        error(&none)
    );
    let missing = base.replace(
        "sync_server_urls = [\"https://sync.example.net/sync/\"]\n",
        "",
    );
    assert!(
        error(&missing).contains("sync_server_urls"),
        "{}",
        error(&missing)
    );
}

#[test]
fn rejects_unknown_keys_and_half_configured_secrets() {
    let base = std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/testnet.toml"),
    )
    .unwrap();

    let unknown = base.replace("[cloudflare]", "[cloudflare]\ncolour = \"blue\"");
    assert!(Config::parse(&unknown).is_err());

    let empty = base.replace(
        "tunnel_token = \"FAKE_TUNNEL_TOKEN\"",
        "tunnel_token = \"\"",
    );
    assert!(error(&empty).contains("tunnel_token is empty"));

    let none = base.replace("github_token = \"github_pat_FAKE_GITHUB\"", "");
    assert!(error(&none).contains("missing field `github_token`"));

    let userinfo = base.replace("https://github.com", "https://me:pw@github.com");
    assert!(Config::parse(&userinfo).is_err());

    let commit = base.replace("[source]", "[source]\ncommit = \"abc\"");
    assert!(Config::parse(&commit).is_err());
}
