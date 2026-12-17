use crate::{
    DEFAULT_DEADLINE_MS, SHORT_DEADLINE_MS, assert_all_forwarded_ok, expect_error, init_tracing,
    verify_ping,
};
use anyhow::{Context, Result, bail, ensure};
use moksha_e2e::{BrowserPeer, Command, CommandResult, Fault, HttpProxy, MoneroBackend};
use std::time::{Duration, Instant};

#[tokio::test]
async fn monero() -> Result<()> {
    init_tracing();

    let monero = MoneroBackend::start()
        .await
        .context("Failed to start MoneroBackend")?;
    let peer = BrowserPeer::start()
        .await
        .context("Failed to start BrowserPeer")?;
    verify_ping(&peer).await?;

    run!("monero", opens_real_monero_daemon_and_reads_height(&monero, &peer));
    run!("monero", json_and_binary_routes_succeed_without_cors_preflight(&monero, &peer));
    run!("monero", server_error_fails_over_and_sticks_to_working_node(&monero, &peer));
    run!(
        "monero",
        "missing_cors_on_error_fails_over",
        assert_failover(
            &monero,
            &peer,
            Fault::Status {
                code: 502,
                include_cors: false,
            },
            DEFAULT_DEADLINE_MS,
        )
    );
    run!(
        "monero",
        "stalled_node_fails_over_within_deadline",
        assert_failover(&monero, &peer, Fault::Hang, SHORT_DEADLINE_MS)
    );
    run!(
        "monero",
        "headers_then_stall_fails_over_within_deadline",
        assert_failover(&monero, &peer, Fault::HeadersThenStall, SHORT_DEADLINE_MS)
    );
    run!(
        "monero",
        "truncated_body_fails_over",
        assert_failover(
            &monero,
            &peer,
            Fault::TruncateBody { bytes: 4 },
            DEFAULT_DEADLINE_MS,
        )
    );
    run!("monero", connection_refused_fails_over(&monero, &peer));
    run!("monero", in_band_rpc_refusal_returns_verbatim_without_failover(&monero, &peer));
    run!("monero", all_nodes_failing_reports_exhaustion_and_stalled_flag(&monero, &peer));
    run!("monero", empty_url_list_is_refused_at_construction(&peer));

    Ok(())
}

async fn assert_failover(
    monero: &MoneroBackend,
    peer: &BrowserPeer,
    fault: Fault,
    deadline_ms: u64,
) -> Result<()> {
    let p1 = HttpProxy::start_with_fault(monero.monerod_url(), fault).await?;
    let p2 = HttpProxy::start(monero.monerod_url()).await?;

    let handle = create_balancer(peer, &[p1.url(), p2.url()], deadline_ms).await?;
    let expected = expected_latest_block_number(monero).await?;

    let started = Instant::now();
    let height = daemon_height(peer, handle).await?;
    let elapsed = started.elapsed();

    ensure!(height == expected, "Expected {expected}, got {height}");
    ensure!(
        elapsed < Duration::from_secs(10),
        "Failover took unexpectedly long: {elapsed:?}"
    );
    ensure!(p1.app_request_count() == 1, "p1 count: {}", p1.app_request_count());
    ensure!(
        p1.journal().iter().any(|rec| rec.fault_applied.is_some()),
        "Expected fault to be applied on p1, journal: {:?}",
        p1.journal()
    );
    ensure!(p2.app_request_count() >= 2, "p2 count: {}", p2.app_request_count());
    assert_all_forwarded_ok(&p2, "p2")?;
    Ok(())
}

async fn opens_real_monero_daemon_and_reads_height(
    monero: &MoneroBackend,
    peer: &BrowserPeer,
) -> Result<()> {
    let proxy = HttpProxy::start(monero.monerod_url()).await?;
    let handle = create_balancer(peer, &[proxy.url()], DEFAULT_DEADLINE_MS).await?;

    let expected_before = expected_latest_block_number(monero).await?;
    let before = daemon_height(peer, handle).await?;
    ensure!(
        before == expected_before,
        "Expected latest block number {expected_before}, got {before}"
    );

    monero.mine_blocks(2).await?;
    let expected_after = expected_latest_block_number(monero).await?;
    ensure!(
        expected_after == expected_before + 2,
        "Expected monerod height to advance by 2 ({expected_before} -> {expected_after})"
    );

    let after = daemon_height(peer, handle).await?;
    ensure!(
        after == expected_after,
        "Expected latest block number {expected_after}, got {after}"
    );

    ensure!(
        proxy.app_request_count() >= 3,
        "Expected at least 3 RPC requests (get_version + 2x get_height), got {}",
        proxy.app_request_count()
    );
    assert_all_forwarded_ok(&proxy, "healthy monero proxy")?;
    Ok(())
}

async fn json_and_binary_routes_succeed_without_cors_preflight(
    monero: &MoneroBackend,
    peer: &BrowserPeer,
) -> Result<()> {
    let proxy = HttpProxy::start_with_fault(monero.monerod_url(), Fault::RejectPreflight).await?;

    let handle = create_balancer(peer, &[proxy.url()], DEFAULT_DEADLINE_MS).await?;
    let expected = expected_latest_block_number(monero).await?;
    let height = daemon_height(peer, handle).await?;
    ensure!(
        height == expected,
        "Expected latest block number {expected}, got {height}"
    );

    let reply = peer.call(Command::MoneroGetBlocksBin { handle }).await?;
    let CommandResult::MoneroBlockCount(count) = reply else {
        bail!("Expected MoneroBlockCount from MoneroGetBlocksBin, got {reply:?}");
    };
    ensure!(
        count == 2,
        "Expected 2 scannable blocks for range 1..=2, got {count}"
    );

    let journal = proxy.journal();
    ensure!(
        !journal
            .iter()
            .any(|rec| rec.method.eq_ignore_ascii_case("OPTIONS")),
        "Expected zero CORS preflight OPTIONS requests, journal: {journal:?}"
    );
    ensure!(
        journal
            .iter()
            .any(|rec| rec.path.contains("get_blocks.bin") && rec.forwarded && rec.upstream_status == Some(200)),
        "Expected forwarded 200 on get_blocks.bin, journal: {journal:?}"
    );
    assert_all_forwarded_ok(&proxy, "preflight-rejecting proxy")?;
    Ok(())
}

async fn server_error_fails_over_and_sticks_to_working_node(
    monero: &MoneroBackend,
    peer: &BrowserPeer,
) -> Result<()> {
    let p1 = HttpProxy::start_with_fault(
        monero.monerod_url(),
        Fault::Status {
            code: 502,
            include_cors: true,
        },
    )
    .await?;
    let p2 = HttpProxy::start(monero.monerod_url()).await?;

    let handle = create_balancer(peer, &[p1.url(), p2.url()], DEFAULT_DEADLINE_MS).await?;
    let expected = expected_latest_block_number(monero).await?;

    let first = daemon_height(peer, handle).await?;
    ensure!(first == expected, "Expected {expected}, got {first}");
    let p2_after_first = p2.app_request_count();
    ensure!(p1.app_request_count() == 1, "p1 count after first call: {}", p1.app_request_count());
    ensure!(p2_after_first >= 2, "p2 count after first call: {p2_after_first}");

    let second = daemon_height(peer, handle).await?;
    ensure!(second == expected, "Expected {expected}, got {second}");
    ensure!(
        p1.app_request_count() == 1,
        "Expected sticky preference to skip p1 on second call, got {}",
        p1.app_request_count()
    );
    ensure!(
        p2.app_request_count() > p2_after_first,
        "Expected p2 to serve all subsequent requests ({p2_after_first} -> {})",
        p2.app_request_count()
    );
    assert_all_forwarded_ok(&p2, "p2")?;
    Ok(())
}

async fn connection_refused_fails_over(monero: &MoneroBackend, peer: &BrowserPeer) -> Result<()> {
    let dead = HttpProxy::dead_url()?;
    let p2 = HttpProxy::start(monero.monerod_url()).await?;

    let handle = create_balancer(peer, &[dead.as_str(), p2.url()], DEFAULT_DEADLINE_MS).await?;
    let expected = expected_latest_block_number(monero).await?;
    let height = daemon_height(peer, handle).await?;
    ensure!(height == expected, "Expected {expected}, got {height}");

    ensure!(p2.app_request_count() >= 2, "p2 count: {}", p2.app_request_count());
    assert_all_forwarded_ok(&p2, "p2")?;
    Ok(())
}

async fn in_band_rpc_refusal_returns_verbatim_without_failover(
    monero: &MoneroBackend,
    peer: &BrowserPeer,
) -> Result<()> {
    let p1 = HttpProxy::start(monero.monerod_url()).await?;
    let p2 = HttpProxy::start(monero.monerod_url()).await?;

    let handle = create_balancer(peer, &[p1.url(), p2.url()], DEFAULT_DEADLINE_MS).await?;
    let reply = peer
        .call(Command::MoneroRequest {
            handle,
            route: "json_rpc".into(),
            body: br#"{"jsonrpc":"2.0","id":"0","method":"definitely_not_a_real_method"}"#.to_vec(),
        })
        .await?;
    let CommandResult::Bytes(bytes) = reply else {
        bail!("Expected Bytes for in-band JSON-RPC error, got {reply:?}");
    };
    let text = std::str::from_utf8(&bytes).context("monerod JSON-RPC reply was not UTF-8")?;
    ensure!(
        text.contains("-32601"),
        "Expected JSON-RPC error -32601 from real monerod, got: {text}"
    );

    ensure!(p1.app_request_count() == 1, "p1 count: {}", p1.app_request_count());
    assert_all_forwarded_ok(&p1, "p1")?;
    ensure!(
        p2.app_request_count() == 0,
        "Expected 0 requests on p2 (in-band refusal must not fail over), got {}",
        p2.app_request_count()
    );
    Ok(())
}

async fn all_nodes_failing_reports_exhaustion_and_stalled_flag(
    monero: &MoneroBackend,
    peer: &BrowserPeer,
) -> Result<()> {
    let p1 = HttpProxy::start_with_fault(
        monero.monerod_url(),
        Fault::Status {
            code: 502,
            include_cors: true,
        },
    )
    .await?;
    let p2 = HttpProxy::start_with_fault(
        monero.monerod_url(),
        Fault::Status {
            code: 500,
            include_cors: true,
        },
    )
    .await?;

    let handle_a = create_balancer(peer, &[p1.url(), p2.url()], DEFAULT_DEADLINE_MS).await?;
    let reply_a = peer
        .call(Command::MoneroRequest {
            handle: handle_a,
            route: "json_rpc".into(),
            body: br#"{"jsonrpc":"2.0","id":"0","method":"get_block_count"}"#.to_vec(),
        })
        .await?;
    let info_a = expect_error(reply_a, "all nodes failing with 502/500")?;

    ensure!(info_a.exhausted, "Expected exhausted=true, got {info_a:?}");
    ensure!(
        info_a.attempt_count == Some(2),
        "Expected attempt_count=Some(2), got {info_a:?}"
    );
    ensure!(
        !info_a.any_stalled,
        "Expected any_stalled=false, got {info_a:?}"
    );
    let message = &info_a.message;
    ensure!(
        message.contains("attempt 1: ")
            && message.contains("attempt 2: ")
            && message.contains("HTTP 502")
            && message.contains("HTTP 500"),
        "Expected error message to name both attempts and their HTTP status, got: {message}"
    );
    ensure!(
        !message.contains(p1.url()) && !message.contains(p2.url()),
        "Expected error message to leave out the URLs ({}, {}), got: {message}",
        p1.url(),
        p2.url()
    );
    ensure!(p1.app_request_count() == 1, "p1 count: {}", p1.app_request_count());
    ensure!(p2.app_request_count() == 1, "p2 count: {}", p2.app_request_count());

    let p_hang = HttpProxy::start_with_fault(monero.monerod_url(), Fault::Hang).await?;

    let handle_b = create_balancer(peer, &[p_hang.url()], SHORT_DEADLINE_MS).await?;
    let reply_b = peer
        .call(Command::MoneroRequest {
            handle: handle_b,
            route: "send_raw_transaction".into(),
            body: br#"{"tx_as_hex":""}"#.to_vec(),
        })
        .await?;
    let info_b = expect_error(reply_b, "hanging send_raw_transaction")?;

    ensure!(info_b.exhausted, "Expected exhausted=true, got {info_b:?}");
    ensure!(info_b.any_stalled, "Expected any_stalled=true, got {info_b:?}");
    ensure!(
        info_b.attempt_count == Some(1),
        "Expected attempt_count=Some(1), got {info_b:?}"
    );
    ensure!(
        p_hang.app_request_count() == 1,
        "p_hang count: {}",
        p_hang.app_request_count()
    );
    Ok(())
}

async fn empty_url_list_is_refused_at_construction(peer: &BrowserPeer) -> Result<()> {
    let reply = peer
        .call(Command::CreateMoneroBalancer {
            urls: Vec::new(),
            deadline_ms: SHORT_DEADLINE_MS,
        })
        .await?;
    let info = expect_error(reply, "empty Monero URL list")?;
    ensure!(
        !info.message.is_empty(),
        "Expected descriptive error message for empty URL list"
    );
    Ok(())
}

async fn create_balancer(peer: &BrowserPeer, urls: &[&str], deadline_ms: u64) -> Result<u64> {
    let reply = peer
        .call(Command::CreateMoneroBalancer {
            urls: urls.iter().map(|u| (*u).to_owned()).collect(),
            deadline_ms,
        })
        .await
        .context("CreateMoneroBalancer RPC failed")?;
    let CommandResult::Handle(handle) = reply else {
        bail!("Expected Handle from CreateMoneroBalancer, got {reply:?}");
    };
    Ok(handle)
}

async fn daemon_height(peer: &BrowserPeer, handle: u64) -> Result<usize> {
    let reply = peer
        .call(Command::MoneroDaemonHeight { handle })
        .await
        .context("MoneroDaemonHeight RPC failed")?;
    let CommandResult::MoneroHeight(height) = reply else {
        bail!("Expected MoneroHeight, got {reply:?}");
    };
    Ok(height)
}

async fn expected_latest_block_number(monero: &MoneroBackend) -> Result<usize> {
    let block_count = monero.height().await?;
    let latest = block_count
        .checked_sub(1)
        .context("monerod reported 0 blocks")?;
    usize::try_from(latest).context("Monero block number overflowed usize")
}
