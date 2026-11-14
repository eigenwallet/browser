use std::path::Path;

use moksha_orchestrator::compose::render;
use moksha_orchestrator::config::Config;

const MAINNET: &str = include_str!("fixtures/mainnet.toml");
const TESTNET: &str = include_str!("fixtures/testnet.toml");
const PROMTAIL: &str = include_str!("fixtures/promtail.toml");
const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";
const MAKER: &str =
    "/dns4/asb.example.org/tcp/443/wss/p2p/12D3KooWGAWDhDe68B89EScNMAR8XNzVSt8uMMWn8pwse6T2U68K";

fn check(name: &str, promtail: bool) {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests");
    let mut text = std::fs::read_to_string(root.join(format!("fixtures/{name}.toml"))).unwrap();
    if promtail {
        text.push_str(PROMTAIL);
    }
    let config = Config::parse(&text).unwrap();
    assert_eq!(config.page.maker_address, MAKER);
    let compose = render(&config, COMMIT).unwrap();

    for secret in ["FAKE_GITHUB", "FAKE_TUNNEL_TOKEN", "FAKE_LOKI_TOKEN"] {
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
fn testnet_promtail() {
    check("testnet", true);
}

#[test]
fn rejects_invalid_configs() {
    let sync_servers = "sync_server_urls = [\"https://sync.example.net/sync/\"]\n";
    let with_promtail = |promtail: &str| format!("{TESTNET}\n{promtail}");
    let promtail_without = |field: &str| {
        with_promtail(
            &PROMTAIL
                .lines()
                .filter(|line| !line.starts_with(field))
                .collect::<Vec<_>>()
                .join("\n"),
        )
    };

    let cases: Vec<(String, &str)> = vec![
        (
            MAINNET.replace(&format!("maker_address = \"{MAKER}\"\n"), ""),
            "missing field `maker_address`",
        ),
        (MAINNET.replace(MAKER, ""), "[page] maker_address"),
        (MAINNET.replace(MAKER, "  "), "[page] maker_address"),
        (
            MAINNET.replace(MAKER, "https://asb.example.org"),
            "[page] maker_address",
        ),
        (
            MAINNET.replace(MAKER, "/dns4/example.org\\ninvalid"),
            "[page] maker_address",
        ),
        (
            TESTNET.replace(sync_servers, "sync_server_urls = []\n"),
            "sync_server_urls is empty",
        ),
        (
            TESTNET.replace(sync_servers, ""),
            "missing field `sync_server_urls`",
        ),
        (
            TESTNET.replace("[cloudflare]", "[cloudflare]\ncolour = \"blue\""),
            "unknown field `colour`",
        ),
        (
            TESTNET.replace(
                "tunnel_token = \"FAKE_TUNNEL_TOKEN\"",
                "tunnel_token = \"\"",
            ),
            "tunnel_token is empty",
        ),
        (
            TESTNET.replace("github_token = \"github_pat_FAKE_GITHUB\"", ""),
            "missing field `github_token`",
        ),
        (
            TESTNET.replace("https://github.com", "https://me:pw@github.com"),
            "[source] repository must not carry a username or password",
        ),
        (
            TESTNET.replace("[source]", "[source]\ncommit = \"abc\""),
            "unknown field `commit`",
        ),
        (
            MAINNET.replace("10_000_000", "0"),
            "max_peer_bytes must be positive",
        ),
        (
            MAINNET.replace("10_000_000", "-1"),
            "max_peer_bytes must be positive",
        ),
        (
            MAINNET.replace("10_000_000", "9223372036854775808"),
            "max_peer_bytes",
        ),
        (
            MAINNET.replace("https://list.example.org/peers", "http://example.org/list"),
            "whitelist_url must be an HTTPS URL without credentials",
        ),
        (
            MAINNET.replace(
                "https://list.example.org/peers",
                "https://user:pass@example.org/list",
            ),
            "whitelist_url must be an HTTPS URL without credentials",
        ),
        (
            MAINNET.replace("max_peer_bytes = 10_000_000", ""),
            "missing field `max_peer_bytes`",
        ),
        (
            MAINNET.replace("whitelist_url = \"https://list.example.org/peers\"", ""),
            "missing field `whitelist_url`",
        ),
        (with_promtail("[promtail]"), "missing field `loki_push_url`"),
        (
            with_promtail(&PROMTAIL.replace("loki_push_url =", "push_url =")),
            "unknown field `push_url`",
        ),
        (
            with_promtail(&PROMTAIL.replace("https://loki.example.com", "http://loki.example.com")),
            "loki_push_url must be an https:// URL",
        ),
        (
            with_promtail(&PROMTAIL.replace(
                "https://loki.example.com",
                "https://user:pass@loki.example.com",
            )),
            "loki_push_url must not carry credentials",
        ),
        (
            with_promtail(
                &PROMTAIL.replace("https://loki.example.com/loki/api/v1/push", "not a URL"),
            ),
            "loki_push_url",
        ),
        (
            with_promtail(&PROMTAIL.replace("FAKE_LOKI_TOKEN", "  ")),
            "loki_push_token must be non-empty",
        ),
        (
            with_promtail(&PROMTAIL.replace("FAKE_LOKI_TOKEN", "line\\nbreak")),
            "loki_push_token must be non-empty",
        ),
        (
            with_promtail(&PROMTAIL.replace("moksha-test-1", "  ")),
            "instance must be non-empty",
        ),
        (
            with_promtail(&PROMTAIL.replace("moksha-test-1", "line\\nbreak")),
            "instance must be non-empty",
        ),
        (
            promtail_without("loki_push_url"),
            "missing field `loki_push_url`",
        ),
        (
            promtail_without("loki_push_token"),
            "missing field `loki_push_token`",
        ),
        (promtail_without("instance"), "missing field `instance`"),
    ];

    for (text, expected) in cases {
        let Err(error) = Config::parse(&text) else {
            panic!("accepted a config that should say {expected:?}:\n{text}");
        };
        let error = format!("{error:#}");
        assert!(
            error.contains(expected),
            "expected {expected:?}, got {error}"
        );
    }
}

#[test]
fn quotes_config_values_and_escapes_compose_interpolation() {
    let text = MAINNET
        .replace(MAKER, " /dns4/example.org/tcp/443/x-parity-wss/%2F'$path ")
        .replace("10_000_000", "12345")
        .replace(
            "https://list.example.org/peers",
            "https://list.example.org/peers/'$token",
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
    let env = &parsed["services"]["sync-server"]["environment"];
    assert_eq!(env["MOKSHA_SYNC_MAX_PEER_BYTES"].as_str().unwrap(), "12345");
    assert_eq!(
        env["MOKSHA_SYNC_WHITELIST_URL"].as_str().unwrap(),
        "https://list.example.org/peers/'$$token"
    );
}
