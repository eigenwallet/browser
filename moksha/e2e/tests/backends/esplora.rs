use crate::{
    DEFAULT_DEADLINE_MS, SHORT_DEADLINE_MS, assert_all_forwarded_ok, expect_error, init_tracing,
    verify_ping,
};
use anyhow::{Context, Result, bail, ensure};
use moksha_e2e::{
    BitcoinBackend, BrowserPeer, Command, CommandResult, Fault, HttpProxy, Matcher, Rule,
};
use std::time::{Duration, Instant};

const NONEXISTENT_TXID: &str = "0000000000000000000000000000000000000000000000000000000000000001";

#[tokio::test]
async fn esplora() -> Result<()> {
    init_tracing();

    let bitcoin = BitcoinBackend::start()
        .await
        .context("Failed to start BitcoinBackend")?;
    let peer = BrowserPeer::start()
        .await
        .context("Failed to start BrowserPeer")?;
    verify_ping(&peer).await?;

    run!("esplora", reads_real_tip_and_tracks_newly_mined_blocks(&bitcoin, &peer));
    run!("esplora", missing_tx_returns_none_without_failover(&bitcoin, &peer));
    run!("esplora", server_errors_fail_over_and_stick_to_working_backend(&bitcoin, &peer));
    run!(
        "esplora",
        "missing_cors_on_gateway_error_fails_over",
        assert_failover(
            &bitcoin,
            &peer,
            Fault::Status {
                code: 502,
                include_cors: false,
            },
            DEFAULT_DEADLINE_MS,
        )
    );
    run!(
        "esplora",
        "corrupt_html_response_fails_over",
        assert_failover(&bitcoin, &peer, Fault::CorruptBody, DEFAULT_DEADLINE_MS)
    );
    run!(
        "esplora",
        "stalled_backend_fails_over_within_deadline",
        assert_failover(&bitcoin, &peer, Fault::Hang, SHORT_DEADLINE_MS)
    );
    run!(
        "esplora",
        "headers_then_stall_fails_over_within_deadline",
        assert_failover(&bitcoin, &peer, Fault::HeadersThenStall, SHORT_DEADLINE_MS)
    );
    run!(
        "esplora",
        "truncated_body_fails_over",
        assert_failover(
            &bitcoin,
            &peer,
            Fault::TruncateBody { bytes: 2 },
            DEFAULT_DEADLINE_MS,
        )
    );
    run!("esplora", connection_refused_fails_over(&bitcoin, &peer));
    run!("esplora", all_backends_failing_returns_exhausted_error_never_empty(&bitcoin, &peer));
    run!("esplora", composite_operation_retries_as_a_unit_on_second_backend(&bitcoin, &peer));
    run!("esplora", fee_cache_shares_concurrent_fetches_and_refetches_after_expiry(&bitcoin, &peer));
    run!("esplora", broadcast_real_tx_and_forward_then_drop_idempotency(&bitcoin, &peer));

    Ok(())
}

async fn assert_failover(
    bitcoin: &BitcoinBackend,
    peer: &BrowserPeer,
    fault: Fault,
    deadline_ms: u64,
) -> Result<()> {
    let p1 = HttpProxy::start_with_fault(bitcoin.esplora_url(), fault).await?;
    let p2 = HttpProxy::start(bitcoin.esplora_url()).await?;

    let handle = create_balancer(peer, &[p1.url(), p2.url()], deadline_ms).await?;
    let started = Instant::now();
    let height = tip_height(peer, handle).await?;
    let elapsed = started.elapsed();

    ensure!(height >= 101, "Expected real height >= 101, got {height}");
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
    ensure!(p2.app_request_count() == 1, "p2 count: {}", p2.app_request_count());
    assert_all_forwarded_ok(&p2, "p2")?;
    Ok(())
}

async fn reads_real_tip_and_tracks_newly_mined_blocks(
    bitcoin: &BitcoinBackend,
    peer: &BrowserPeer,
) -> Result<()> {
    let proxy = HttpProxy::start(bitcoin.esplora_url()).await?;
    let handle = create_balancer(peer, &[proxy.url()], DEFAULT_DEADLINE_MS).await?;

    let initial_height = tip_height(peer, handle).await?;
    ensure!(
        initial_height >= 101,
        "Expected regtest tip >= 101, got {initial_height}"
    );

    let mined_tip = bitcoin.mine_blocks(2).await?;
    bitcoin.wait_for_electrs_tip(mined_tip).await?;

    let updated_height = tip_height(peer, handle).await?;
    ensure!(
        updated_height == mined_tip && updated_height == initial_height + 2,
        "Expected tip {mined_tip} (initial {initial_height} + 2), got {updated_height}"
    );

    ensure!(
        proxy.app_request_count() == 2,
        "Expected 2 app requests on proxy, got {}",
        proxy.app_request_count()
    );
    assert_all_forwarded_ok(&proxy, "healthy tip proxy")?;
    Ok(())
}

async fn missing_tx_returns_none_without_failover(
    bitcoin: &BitcoinBackend,
    peer: &BrowserPeer,
) -> Result<()> {
    let primary = HttpProxy::start(bitcoin.esplora_url()).await?;
    let backup = HttpProxy::start_with_fault(bitcoin.esplora_url(), Fault::Hang).await?;

    let handle = create_balancer(peer, &[primary.url(), backup.url()], SHORT_DEADLINE_MS).await?;
    let tx = raw_transaction(peer, handle, NONEXISTENT_TXID).await?;
    ensure!(tx.is_none(), "Expected None for missing txid, got {tx:?}");

    ensure!(
        primary.app_request_count() == 1,
        "Expected 1 app request on primary, got {}",
        primary.app_request_count()
    );
    let journal = primary.journal();
    ensure!(
        journal.iter().any(|rec| rec.forwarded && rec.upstream_status == Some(404)),
        "Expected primary to forward real 404 from electrs, journal: {journal:?}"
    );
    ensure!(
        backup.app_request_count() == 0,
        "Expected 0 app requests on backup (404 must not fail over), got {}",
        backup.app_request_count()
    );
    Ok(())
}

async fn server_errors_fail_over_and_stick_to_working_backend(
    bitcoin: &BitcoinBackend,
    peer: &BrowserPeer,
) -> Result<()> {
    let p1 = HttpProxy::start_with_fault(
        bitcoin.esplora_url(),
        Fault::Status {
            code: 502,
            include_cors: true,
        },
    )
    .await?;
    let p2 = HttpProxy::start_with_fault(
        bitcoin.esplora_url(),
        Fault::Status {
            code: 504,
            include_cors: true,
        },
    )
    .await?;
    let p3 = HttpProxy::start(bitcoin.esplora_url()).await?;

    let handle = create_balancer(peer, &[p1.url(), p2.url(), p3.url()], DEFAULT_DEADLINE_MS).await?;

    let first = tip_height(peer, handle).await?;
    let second = tip_height(peer, handle).await?;
    ensure!(
        first >= 101 && second == first,
        "Expected consistent real height >= 101, got first={first}, second={second}"
    );

    ensure!(p1.app_request_count() == 1, "p1 count: {}", p1.app_request_count());
    ensure!(p2.app_request_count() == 1, "p2 count: {}", p2.app_request_count());
    ensure!(p3.app_request_count() == 2, "p3 count: {}", p3.app_request_count());
    assert_all_forwarded_ok(&p3, "p3")?;
    Ok(())
}

async fn connection_refused_fails_over(
    bitcoin: &BitcoinBackend,
    peer: &BrowserPeer,
) -> Result<()> {
    let dead = HttpProxy::dead_url()?;
    let p2 = HttpProxy::start(bitcoin.esplora_url()).await?;

    let handle = create_balancer(peer, &[dead.as_str(), p2.url()], DEFAULT_DEADLINE_MS).await?;
    let height = tip_height(peer, handle).await?;
    ensure!(height >= 101, "Expected real height >= 101, got {height}");

    ensure!(p2.app_request_count() == 1, "p2 count: {}", p2.app_request_count());
    assert_all_forwarded_ok(&p2, "p2")?;
    Ok(())
}

async fn all_backends_failing_returns_exhausted_error_never_empty(
    bitcoin: &BitcoinBackend,
    peer: &BrowserPeer,
) -> Result<()> {
    let p1 = HttpProxy::start_with_fault(
        bitcoin.esplora_url(),
        Fault::Status {
            code: 502,
            include_cors: true,
        },
    )
    .await?;
    let p2 = HttpProxy::start_with_fault(
        bitcoin.esplora_url(),
        Fault::Status {
            code: 503,
            include_cors: true,
        },
    )
    .await?;

    let handle = create_balancer(peer, &[p1.url(), p2.url()], DEFAULT_DEADLINE_MS).await?;
    let reply = peer
        .call(Command::EsploraRawTransaction {
            handle,
            txid: NONEXISTENT_TXID.to_owned(),
        })
        .await?;
    let info = expect_error(reply, "all failing backends raw_transaction")?;

    ensure!(info.exhausted, "Expected exhausted=true, got {info:?}");
    ensure!(
        info.attempt_count == Some(2),
        "Expected attempt_count=Some(2), got {info:?}"
    );
    ensure!(
        info.any_timed_out,
        "Expected any_timed_out=true for 502/503 (may_have_been_received), got {info:?}"
    );
    ensure!(p1.app_request_count() == 1, "p1 count: {}", p1.app_request_count());
    ensure!(p2.app_request_count() == 1, "p2 count: {}", p2.app_request_count());
    Ok(())
}

async fn composite_operation_retries_as_a_unit_on_second_backend(
    bitcoin: &BitcoinBackend,
    peer: &BrowserPeer,
) -> Result<()> {
    let p1 = HttpProxy::start(bitcoin.esplora_url()).await?;
    p1.set_rules(vec![Rule::new(
        Matcher::path("block-height"),
        Fault::Status {
            code: 502,
            include_cors: true,
        },
    )]);
    let p2 = HttpProxy::start(bitcoin.esplora_url()).await?;

    let handle = create_balancer(peer, &[p1.url(), p2.url()], DEFAULT_DEADLINE_MS).await?;
    let reply = peer
        .call(Command::EsploraCompositeTipAndGenesis { handle })
        .await?;
    let CommandResult::TipAndGenesis {
        height,
        genesis_hash,
    } = reply
    else {
        bail!("Expected TipAndGenesis, got {reply:?}");
    };

    let expected_genesis = bitcoin.genesis_hash().await?;
    ensure!(height >= 101, "Expected real height >= 101, got {height}");
    ensure!(
        genesis_hash == expected_genesis,
        "Expected genesis hash {expected_genesis}, got {genesis_hash}"
    );

    ensure!(
        p1.app_request_count() == 2,
        "Expected 2 requests on p1 (tip + failed genesis), got {}",
        p1.app_request_count()
    );
    ensure!(
        p2.app_request_count() == 2,
        "Expected 2 requests on p2 (composite restarted cleanly), got {}",
        p2.app_request_count()
    );
    assert_all_forwarded_ok(&p2, "p2")?;
    Ok(())
}

async fn fee_cache_shares_concurrent_fetches_and_refetches_after_expiry(
    bitcoin: &BitcoinBackend,
    peer: &BrowserPeer,
) -> Result<()> {
    let proxy = HttpProxy::start(bitcoin.esplora_url()).await?;

    let reply = peer
        .call(Command::EsploraCachedFeeEstimates {
            url: proxy.url().to_owned(),
            lifetime_ms: 50,
            concurrent_calls: 8,
            second_wave_delay_ms: 80,
        })
        .await?;
    let CommandResult::CachedFeeEstimates {
        first_wave,
        second_wave,
    } = reply
    else {
        bail!("Expected CachedFeeEstimates, got {reply:?}");
    };

    ensure!(
        first_wave.len() == 8,
        "Expected 8 first-wave results, got {}",
        first_wave.len()
    );
    let expected = &first_wave[0];
    ensure!(
        first_wave.iter().all(|entry| entry == expected),
        "Expected all 8 concurrent callers to share identical fee estimates: {first_wave:?}"
    );
    ensure!(
        &second_wave == expected,
        "Expected second-wave fee estimates to match first wave"
    );

    let journal = proxy.journal();
    let paths = journal
        .iter()
        .filter(|rec| !rec.method.eq_ignore_ascii_case("OPTIONS"))
        .map(|rec| rec.path.as_str())
        .collect::<Vec<_>>();
    ensure!(
        paths == ["/block-height/0", "/fee-estimates"].repeat(2),
        "Expected one chain check and fee request per wave, got {paths:?}"
    );
    assert_all_forwarded_ok(&proxy, "fee cache proxy")?;
    Ok(())
}

async fn broadcast_real_tx_and_forward_then_drop_idempotency(
    bitcoin: &BitcoinBackend,
    peer: &BrowserPeer,
) -> Result<()> {
    let tx = bitcoin.create_signed_tx().await?;
    ensure!(
        !bitcoin.tx_in_mempool(&tx.txid).await?,
        "Signed tx {} should not be in mempool before broadcast",
        tx.txid
    );

    let p1 = HttpProxy::start(bitcoin.esplora_url()).await?;
    p1.set_rules(vec![Rule::new(
        Matcher::method("POST").with_path("/tx"),
        Fault::ForwardThenDrop,
    )]);
    let p2 = HttpProxy::start(bitcoin.esplora_url()).await?;

    let handle = create_balancer(peer, &[p1.url(), p2.url()], DEFAULT_DEADLINE_MS).await?;
    let reply = peer
        .call(Command::EsploraBroadcast {
            handle,
            tx_hex: tx.raw_hex.clone(),
        })
        .await?;
    let CommandResult::BroadcastOk = reply else {
        bail!("Expected BroadcastOk, got {reply:?}");
    };

    ensure!(p1.app_request_count() == 1, "p1 count: {}", p1.app_request_count());
    ensure!(
        p1.journal().iter().any(|rec| {
            rec.forwarded
                && rec.upstream_status == Some(200)
                && rec.fault_applied.as_deref() == Some("ForwardThenDrop")
        }),
        "Expected p1 to forward POST /tx (200) then drop, journal: {:?}",
        p1.journal()
    );
    ensure!(p2.app_request_count() == 1, "p2 count: {}", p2.app_request_count());
    ensure!(
        p2.journal().iter().any(|rec| rec.forwarded),
        "Expected p2 to forward retry POST /tx to electrs, journal: {:?}",
        p2.journal()
    );

    ensure!(
        bitcoin.tx_in_mempool(&tx.txid).await?,
        "Expected broadcast tx {} to be in bitcoind mempool",
        tx.txid
    );

    bitcoin.wait_for_electrs_tx(&tx.txid).await?;
    let fetched = raw_transaction(peer, handle, &tx.txid).await?;
    ensure!(
        fetched.as_deref() == Some(tx.raw_hex.as_str()),
        "Expected raw_transaction to return exact broadcast tx hex"
    );

    let mined_tip = bitcoin.mine_blocks(1).await?;
    bitcoin.wait_for_electrs_tip(mined_tip).await?;
    let dup_reply = peer
        .call(Command::EsploraBroadcast {
            handle,
            tx_hex: tx.raw_hex,
        })
        .await?;
    let CommandResult::BroadcastOk = dup_reply else {
        bail!("Expected BroadcastOk for already-confirmed tx, got {dup_reply:?}");
    };
    ensure!(
        p2.journal()
            .iter()
            .any(|rec| rec.method == "POST" && rec.forwarded && rec.upstream_status == Some(400)),
        "Expected p2 to forward duplicate POST /tx and receive real 400 from electrs, journal: {:?}",
        p2.journal()
    );
    Ok(())
}

async fn create_balancer(peer: &BrowserPeer, urls: &[&str], deadline_ms: u64) -> Result<u64> {
    let reply = peer
        .call(Command::CreateEsploraBalancer {
            urls: urls.iter().map(|u| (*u).to_owned()).collect(),
            deadline_ms,
        })
        .await
        .context("CreateEsploraBalancer RPC failed")?;
    let CommandResult::Handle(handle) = reply else {
        bail!("Expected Handle from CreateEsploraBalancer, got {reply:?}");
    };
    Ok(handle)
}

async fn tip_height(peer: &BrowserPeer, handle: u64) -> Result<u32> {
    let reply = peer
        .call(Command::EsploraTipHeight { handle })
        .await
        .context("EsploraTipHeight RPC failed")?;
    let CommandResult::TipHeight(height) = reply else {
        bail!("Expected TipHeight, got {reply:?}");
    };
    Ok(height)
}

async fn raw_transaction(peer: &BrowserPeer, handle: u64, txid: &str) -> Result<Option<String>> {
    let reply = peer
        .call(Command::EsploraRawTransaction {
            handle,
            txid: txid.to_owned(),
        })
        .await
        .context("EsploraRawTransaction RPC failed")?;
    let CommandResult::RawTransaction(tx) = reply else {
        bail!("Expected RawTransaction, got {reply:?}");
    };
    Ok(tx)
}
