use crate::{expect_error, init_tracing, verify_ping};
use anyhow::{Context, Result, bail, ensure};
use moksha_e2e::{
    BridgeErrorKind, BrowserPeer, Command, CommandResult, DocumentSnapshot, Durability,
    LastWriteStatus, StorageCall, StorageFault, StorageMatcher, StorageOperation, StorageRule,
};
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

const RETRY_BUDGET: Duration = Duration::from_secs(4);
const WORKER_STORAGE_TIMEOUT: Duration = Duration::from_secs(30);
const DIRTY_RETRY_INITIAL: Duration = Duration::from_secs(4);
const DIRTY_RETRY_MAX: Duration = Duration::from_secs(10);
const CACHE_DELAY: Duration = Duration::from_secs(5);
const FILE_WRITES_LIMIT: Duration = Duration::from_millis(1_500);
const READ_LIMIT: Duration = Duration::from_millis(1_000);
const SLOW_WRITE_DELAY: Duration = Duration::from_secs(4);
const HUNG_WRITE_DELAY: Duration = Duration::from_secs(5);
const WORKER_TIMEOUT_SLACK: Duration = Duration::from_millis(3_750);
const PAST_TIMEOUT_DELAY: Duration = Duration::from_secs(35);
const _: () = assert!(
    PAST_TIMEOUT_DELAY.as_millis()
        > WORKER_STORAGE_TIMEOUT.as_millis() + WORKER_TIMEOUT_SLACK.as_millis()
);
const SET_ARRIVAL_LIMIT: Duration = Duration::from_secs(2);

#[tokio::test]
async fn storage() -> Result<()> {
    init_tracing();

    let peer = BrowserPeer::start()
        .await
        .context("Failed to start BrowserPeer")?;
    verify_ping(&peer).await?;

    run!("storage", transient_failures_heal_within_the_retry_budget(&peer));
    run!("storage", full_disk_keeps_writes_in_memory_and_heals_by_the_dirty_retry(&peer));
    run!("storage", cache_write_does_not_hold_up_file_writes(&peer));
    run!("storage", refused_required_change_leaves_no_phantom_state(&peer));
    run!("storage", corrupt_trailing_bytes_fail_open_without_a_write(&peer));
    run!("storage", reads_stay_instant_while_a_write_is_hung(&peer));
    run!("storage", hung_file_write_does_not_block_another_file(&peer));
    run!("storage", dropping_a_dirty_document_stops_the_retry_and_releases_the_file_lock(&peer));
    run!("storage", ensure_durable_catches_a_newly_full_disk_when_clean(&peer));
    run!("storage", failed_cache_writes_do_not_taint_file_telemetry(&peer));
    run!("storage", hung_best_effort_write_times_out_commits_in_memory_and_heals(&peer));

    Ok(())
}

async fn transient_failures_heal_within_the_retry_budget(peer: &BrowserPeer) -> Result<()> {
    let name = document_name("transient");
    let document = TestDocument::open(peer, &name).await?;
    let before = peer.storage().telemetry().await?.file;

    peer.storage()
        .set_rules(vec![
            StorageRule::new(StorageMatcher::set("file:"), StorageFault::Fail).times(2),
        ])
        .await?;
    let started = Instant::now();
    document.put("color", "blue", Durability::BestEffort).await?;
    let elapsed = started.elapsed();
    ensure!(
        elapsed < RETRY_BUDGET,
        "Two retries took {elapsed:?}, more than the retry budget"
    );

    let snapshot = document.inspect().await?;
    ensure!(
        snapshot.is_durable && snapshot.unflushed_bytes == 0 && snapshot.last_flush_error.is_none(),
        "Expected a durable document after the retries, got {snapshot:?}"
    );
    let after = peer.storage().telemetry().await?.file;
    ensure!(
        after.retries - before.retries == 2 && after.failed == before.failed,
        "Expected 2 retries and no failed request, telemetry went from {before:?} to {after:?}"
    );
    let sets = sets_of(&peer.storage().journal().await?, &name);
    ensure!(
        faults(&sets) == [Some("Fail"), Some("Fail"), None],
        "Expected two refused sets and one stored set, got {sets:?}"
    );

    document.close().await?;
    let document = TestDocument::open(peer, &name).await?;
    let snapshot = document.inspect().await?;
    ensure!(
        snapshot.entries == entries(&[("color", "blue")]) && snapshot.records == 1,
        "Expected the change after reopen, got {snapshot:?}"
    );
    document.close().await
}

async fn full_disk_keeps_writes_in_memory_and_heals_by_the_dirty_retry(
    peer: &BrowserPeer,
) -> Result<()> {
    let name = document_name("full-disk");
    let document = TestDocument::open(peer, &name).await?;

    peer.storage()
        .set_rules(vec![StorageRule::new(
            StorageMatcher::set(file_key(&name)),
            StorageFault::QuotaExceeded,
        )])
        .await?;
    document.put("first", "one", Durability::BestEffort).await?;
    document.put("second", "two", Durability::BestEffort).await?;
    let written = entries(&[("first", "one"), ("second", "two")]);

    let snapshot = document.inspect().await?;
    ensure!(
        !snapshot.is_durable && snapshot.entries == written && snapshot.unflushed_bytes > 0,
        "Expected both writes in memory only, got {snapshot:?}"
    );
    ensure!(
        snapshot
            .last_flush_error
            .as_deref()
            .is_some_and(|error| error.contains("QuotaExceededError")),
        "Expected the full disk as the flush error, got {snapshot:?}"
    );
    let info = expect_error(
        document.call(Command::DocumentEnsureDurable { handle: document.handle }).await?,
        "ensure_durable on a full disk",
    )?;
    ensure!(
        info.message.contains("QuotaExceededError"),
        "Expected the full disk in the error, got {info:?}"
    );
    let telemetry = peer.storage().telemetry().await?.file;
    ensure!(
        telemetry.last_write == LastWriteStatus::Failed,
        "Expected the bridge to report the failed write, got {telemetry:?}"
    );

    peer.storage().clear_rules().await?;
    let cleared = Instant::now();
    let deadline = DIRTY_RETRY_MAX + RETRY_BUDGET + Duration::from_secs(5);
    let snapshot = loop {
        let snapshot = document.inspect().await?;
        if snapshot.is_durable {
            break snapshot;
        }
        ensure!(
            cleared.elapsed() < deadline,
            "The document was not durable {deadline:?} after the disk recovered: {snapshot:?}"
        );
        tokio::time::sleep(Duration::from_millis(500)).await;
    };
    ensure!(
        snapshot.unflushed_bytes == 0
            && snapshot.last_flush_error.is_none()
            && snapshot.entries == written,
        "Expected a healed document with both writes, got {snapshot:?}"
    );

    document.close().await?;
    let document = TestDocument::open(peer, &name).await?;
    let snapshot = document.inspect().await?;
    ensure!(
        snapshot.entries == written && snapshot.records == 2,
        "Expected both writes after reopen, got {snapshot:?}"
    );
    document.close().await
}

async fn cache_write_does_not_hold_up_file_writes(peer: &BrowserPeer) -> Result<()> {
    let name = document_name("lanes");
    let document = TestDocument::open(peer, &name).await?;

    peer.storage()
        .set_rules(vec![StorageRule::new(
            StorageMatcher::set("cache:bdk-"),
            StorageFault::Delay {
                ms: u64::try_from(CACHE_DELAY.as_millis())?,
            },
        )])
        .await?;
    let started = Instant::now();
    let cache_write = async {
        let reply = peer
            .call(Command::CachePut {
                key: "bdk-testnet".to_owned(),
                value: "chain data".to_owned(),
            })
            .await;
        (reply, started.elapsed())
    };
    let file_writes = async {
        for index in 0..3 {
            document
                .put(&format!("key-{index}"), "value", Durability::BestEffort)
                .await?;
        }
        anyhow::Ok(started.elapsed())
    };
    let ((cache_reply, cache_elapsed), files_elapsed) = tokio::join!(cache_write, file_writes);
    let files_elapsed = files_elapsed?;
    expect_done(cache_reply?, "delayed cache write")?;

    ensure!(
        files_elapsed < FILE_WRITES_LIMIT,
        "The file writes took {files_elapsed:?} beside a stalled cache write"
    );
    ensure!(
        cache_elapsed >= CACHE_DELAY,
        "The cache write finished after {cache_elapsed:?}, before its delay ended"
    );
    let journal = peer.storage().journal().await?;
    ensure!(
        journal.iter().any(|call| call.key == "cache:bdk-testnet"
            && call.fault_applied.as_deref() == Some("Delay")),
        "Expected the delay on the cache write, journal: {journal:?}"
    );
    let snapshot = document.inspect().await?;
    ensure!(
        snapshot.is_durable && snapshot.records == 3,
        "Expected three durable file writes, got {snapshot:?}"
    );

    peer.storage().clear_rules().await?;
    document.close().await
}

async fn refused_required_change_leaves_no_phantom_state(peer: &BrowserPeer) -> Result<()> {
    let name = document_name("required");
    let key = file_key(&name);
    let document = TestDocument::open(peer, &name).await?;

    peer.storage()
        .set_rules(vec![StorageRule::new(StorageMatcher::set(&key), StorageFault::Fail)])
        .await?;
    document
        .put_refused("rejected", "one", "refused required change")
        .await?;
    ensure!(
        peer.storage().stored_len(&key).await?.is_none(),
        "The refused change must not reach storage"
    );

    peer.storage()
        .set_rules(vec![StorageRule::new(
            StorageMatcher::set(&key),
            StorageFault::LandThenFail,
        )])
        .await?;
    document
        .put_refused("landed", "two", "required change that landed")
        .await?;
    ensure!(
        peer.storage().stored_len(&key).await?.is_some(),
        "The refused change must have landed in storage"
    );

    peer.storage().clear_rules().await?;
    document.put("kept", "three", Durability::Required).await?;
    document.close().await?;

    let document = TestDocument::open(peer, &name).await?;
    let snapshot = document.inspect().await?;
    ensure!(
        snapshot.entries == entries(&[("kept", "three")]) && snapshot.records == 1,
        "Expected only the last change after reopen, got {snapshot:?}"
    );
    document.close().await
}

async fn corrupt_trailing_bytes_fail_open_without_a_write(peer: &BrowserPeer) -> Result<()> {
    const TORN: [u8; 3] = [0xde, 0xad, 0xbe];
    let name = document_name("torn-tail");
    let key = file_key(&name);

    let document = TestDocument::open(peer, &name).await?;
    document.put("first", "one", Durability::Required).await?;
    document.close().await?;
    let valid_len = peer
        .storage()
        .stored_len(&key)
        .await?
        .context("The first change is not in storage")?;
    let torn_len = peer.storage().append_stored_bytes(&key, &TORN).await?;
    ensure!(torn_len == valid_len + 3, "Expected {valid_len} + 3 stored bytes, got {torn_len}");

    let sets_before = sets_of(&peer.storage().journal().await?, &name).len();
    let reply = peer
        .call(Command::OpenDocument { name: name.clone() })
        .await
        .context("OpenDocument RPC failed")?;
    let info = expect_error(reply, "open of a log with corrupt trailing bytes")?;
    let expected = format!("Corrupt Automerge log record at byte {valid_len}");
    ensure!(
        info.message.contains(&expected),
        "Expected \"{expected}\" in the error, got {info:?}"
    );
    let sets = sets_of(&peer.storage().journal().await?, &name);
    ensure!(
        sets.len() == sets_before,
        "Open must not write, but it set: {:?}",
        &sets[sets_before..]
    );
    ensure!(
        peer.storage().stored_len(&key).await? == Some(torn_len),
        "Open must leave the stored bytes as they were"
    );
    Ok(())
}

async fn reads_stay_instant_while_a_write_is_hung(peer: &BrowserPeer) -> Result<()> {
    let name = document_name("read-beside-write");
    let document = TestDocument::open(peer, &name).await?;
    document.put("before", "1", Durability::BestEffort).await?;

    peer.storage()
        .set_rules(vec![
            StorageRule::new(
                StorageMatcher::set(file_key(&name)),
                delay_fault(SLOW_WRITE_DELAY)?,
            )
            .times(1),
        ])
        .await?;
    let sets_before = sets_of(&peer.storage().journal().await?, &name).len();
    let started = Instant::now();
    let write = async {
        document.put("after", "2", Durability::BestEffort).await?;
        anyhow::Ok(started.elapsed())
    };
    let read = async {
        expect_held_up_set(peer, &name, sets_before).await?;
        let read_started = Instant::now();
        let entries = document.read_entries().await?;
        anyhow::Ok((entries, read_started.elapsed()))
    };
    let (write_elapsed, (read_entries, read_elapsed)) = tokio::try_join!(write, read)?;

    ensure!(
        read_elapsed < READ_LIMIT,
        "The read took {read_elapsed:?} beside a held-up write"
    );
    ensure!(
        read_entries == entries(&[("before", "1")]),
        "The read must see the document before the held-up write, got {read_entries:?}"
    );
    ensure!(
        write_elapsed >= SLOW_WRITE_DELAY,
        "The write finished after {write_elapsed:?}, before its delay ended"
    );

    let written = entries(&[("before", "1"), ("after", "2")]);
    let snapshot = document.inspect().await?;
    ensure!(
        snapshot.entries == written && snapshot.is_durable,
        "Expected both changes durable after the write, got {snapshot:?}"
    );
    document.close().await?;
    let document = TestDocument::open(peer, &name).await?;
    let snapshot = document.inspect().await?;
    ensure!(
        snapshot.entries == written && snapshot.records == 2,
        "Expected both changes after reopen, got {snapshot:?}"
    );
    document.close().await
}

async fn hung_file_write_does_not_block_another_file(peer: &BrowserPeer) -> Result<()> {
    let hung_name = document_name("hung-file");
    let free_name = document_name("free-file");
    let hung = TestDocument::open(peer, &hung_name).await?;
    let free = TestDocument::open(peer, &free_name).await?;

    peer.storage()
        .set_rules(vec![
            StorageRule::new(
                StorageMatcher::set(file_key(&hung_name)),
                delay_fault(HUNG_WRITE_DELAY)?,
            )
            .times(1),
        ])
        .await?;
    let sets_before = sets_of(&peer.storage().journal().await?, &hung_name).len();
    let started = Instant::now();
    let hung_write = async {
        hung.put("hung", "1", Durability::BestEffort).await?;
        anyhow::Ok(started.elapsed())
    };
    let free_operations = async {
        expect_held_up_set(peer, &hung_name, sets_before).await?;
        let free_started = Instant::now();
        for index in 0..3 {
            let key = format!("key-{index}");
            free.put(&key, "value", Durability::BestEffort).await?;
            let read = free.read_entries().await?;
            ensure!(
                read.get(&key).map(String::as_str) == Some("value"),
                "The read after the write of {key} must see it, got {read:?}"
            );
        }
        anyhow::Ok((free_started.elapsed(), started.elapsed()))
    };
    let (hung_elapsed, (free_elapsed, free_finished)) =
        tokio::try_join!(hung_write, free_operations)?;

    ensure!(
        free_elapsed < FILE_WRITES_LIMIT,
        "The writes and reads of another file took {free_elapsed:?} beside a held-up file"
    );
    ensure!(
        free_finished < hung_elapsed && hung_elapsed >= HUNG_WRITE_DELAY,
        "The other file finished after {free_finished:?}, the held-up write after \
         {hung_elapsed:?}; the held-up write must still be open"
    );

    let free_written = entries(&[("key-0", "value"), ("key-1", "value"), ("key-2", "value")]);
    let hung_written = entries(&[("hung", "1")]);
    hung.close().await?;
    free.close().await?;
    for (name, written) in [(&hung_name, &hung_written), (&free_name, &free_written)] {
        let document = TestDocument::open(peer, name).await?;
        let snapshot = document.inspect().await?;
        ensure!(
            snapshot.entries == *written && snapshot.is_durable,
            "Expected {written:?} in {name} after reopen, got {snapshot:?}"
        );
        document.close().await?;
    }
    Ok(())
}

async fn dropping_a_dirty_document_stops_the_retry_and_releases_the_file_lock(
    peer: &BrowserPeer,
) -> Result<()> {
    let name = document_name("dropped-dirty");
    let document = TestDocument::open(peer, &name).await?;
    document.put("saved", "1", Durability::BestEffort).await?;

    peer.storage()
        .set_rules(vec![StorageRule::new(
            StorageMatcher::set(file_key(&name)),
            StorageFault::QuotaExceeded,
        )])
        .await?;
    document.put("dirty", "2", Durability::BestEffort).await?;
    let snapshot = document.inspect().await?;
    ensure!(
        !snapshot.is_durable && snapshot.unflushed_bytes > 0,
        "Expected the dirty change in memory only, got {snapshot:?}"
    );

    document.close().await?;
    peer.storage().clear_rules().await?;
    let document = TestDocument::open(peer, &name).await?;
    let snapshot = document.inspect().await?;
    ensure!(
        snapshot.entries == entries(&[("saved", "1")])
            && snapshot.records == 1
            && snapshot.is_durable,
        "Expected only the stored change after reopen, got {snapshot:?}"
    );

    let sets_before = sets_of(&peer.storage().journal().await?, &name).len();
    tokio::time::sleep(DIRTY_RETRY_INITIAL + Duration::from_secs(1)).await;
    let sets = sets_of(&peer.storage().journal().await?, &name);
    ensure!(
        sets.len() == sets_before,
        "The dropped document still wrote: {:?}",
        &sets[sets_before..]
    );
    document.close().await
}

async fn ensure_durable_catches_a_newly_full_disk_when_clean(peer: &BrowserPeer) -> Result<()> {
    let name = document_name("probe");
    let document = TestDocument::open(peer, &name).await?;
    document.put("clean", "1", Durability::BestEffort).await?;
    let snapshot = document.inspect().await?;
    ensure!(
        snapshot.is_durable && snapshot.unflushed_bytes == 0,
        "Expected a clean document, got {snapshot:?}"
    );

    peer.storage()
        .set_rules(vec![StorageRule::new(
            StorageMatcher::set(file_key(&name)),
            StorageFault::QuotaExceeded,
        )])
        .await?;
    let sets_before = sets_of(&peer.storage().journal().await?, &name).len();
    let info = expect_error(
        document
            .call(Command::DocumentEnsureDurable {
                handle: document.handle,
            })
            .await?,
        "ensure_durable on a newly full disk",
    )?;
    ensure!(
        info.message.contains("QuotaExceededError"),
        "Expected the full disk in the error, got {info:?}"
    );
    let sets = sets_of(&peer.storage().journal().await?, &name);
    ensure!(
        !sets[sets_before..].is_empty()
            && faults(&sets[sets_before..])
                .iter()
                .all(|fault| *fault == Some("QuotaExceeded")),
        "Expected ensure_durable to write to the full disk, got {:?}",
        &sets[sets_before..]
    );

    peer.storage().clear_rules().await?;
    let reply = document
        .call(Command::DocumentEnsureDurable {
            handle: document.handle,
        })
        .await?;
    expect_done(reply, "ensure_durable after the disk recovered")?;
    let snapshot = document.inspect().await?;
    ensure!(
        snapshot.is_durable && snapshot.last_flush_error.is_none(),
        "Expected a durable document after the disk recovered, got {snapshot:?}"
    );
    document.close().await
}

async fn failed_cache_writes_do_not_taint_file_telemetry(peer: &BrowserPeer) -> Result<()> {
    let name = document_name("cache-telemetry");
    let document = TestDocument::open(peer, &name).await?;
    document.put("ok", "1", Durability::BestEffort).await?;
    let before = peer.storage().telemetry().await?;
    ensure!(
        before.file.last_write == LastWriteStatus::Succeeded,
        "Expected a clean file write, got {:?}",
        before.file
    );

    peer.storage()
        .set_rules(vec![StorageRule::new(
            StorageMatcher::set("cache:"),
            StorageFault::QuotaExceeded,
        )])
        .await?;
    let reply = peer
        .call(Command::CachePut {
            key: "bdk-testnet".to_owned(),
            value: "chain data".to_owned(),
        })
        .await
        .context("CachePut RPC failed")?;
    let info = expect_error(reply, "cache write on a full disk")?;
    ensure!(
        info.message.contains("QuotaExceededError"),
        "Expected the full disk in the error, got {info:?}"
    );

    let after = peer.storage().telemetry().await?;
    ensure!(
        after.cache.last_write == LastWriteStatus::Failed
            && after.cache.failed > before.cache.failed
            && after.cache.retries > before.cache.retries,
        "Expected a cache write that failed after retries, telemetry went from {:?} to {:?}",
        before.cache,
        after.cache
    );
    ensure!(
        after.file.last_write == LastWriteStatus::Succeeded
            && after.file.failed == before.file.failed,
        "The cache failure changed the file telemetry from {:?} to {:?}",
        before.file,
        after.file
    );

    document.put("after", "2", Durability::BestEffort).await?;
    let snapshot = document.inspect().await?;
    ensure!(
        snapshot.is_durable && snapshot.last_flush_error.is_none(),
        "Expected a durable file write beside the full cache, got {snapshot:?}"
    );
    let file = peer.storage().telemetry().await?.file;
    ensure!(
        file.last_write == LastWriteStatus::Succeeded && file.failed == before.file.failed,
        "Expected clean file telemetry after the write, got {file:?}"
    );

    peer.storage().clear_rules().await?;
    document.close().await
}

async fn hung_best_effort_write_times_out_commits_in_memory_and_heals(
    peer: &BrowserPeer,
) -> Result<()> {
    let name = document_name("worker-timeout");
    let key = file_key(&name);
    let document = TestDocument::open(peer, &name).await?;
    document.put("initial", "1", Durability::BestEffort).await?;
    let before = peer.storage().telemetry().await?.file;

    peer.storage()
        .set_rules(vec![
            StorageRule::new(StorageMatcher::set(&key), delay_fault(PAST_TIMEOUT_DELAY)?)
                .times(1),
        ])
        .await?;
    let started = Instant::now();
    document
        .put("after-timeout", "2", Durability::BestEffort)
        .await?;
    let elapsed = started.elapsed();
    ensure!(
        elapsed >= WORKER_STORAGE_TIMEOUT && elapsed < PAST_TIMEOUT_DELAY,
        "Expected the write to end at the worker timeout, it took {elapsed:?}"
    );

    let written = entries(&[("initial", "1"), ("after-timeout", "2")]);
    let snapshot = document.inspect().await?;
    ensure!(
        snapshot.entries == written && !snapshot.is_durable && snapshot.unflushed_bytes > 0,
        "Expected the change in memory only after the timeout, got {snapshot:?}"
    );
    ensure!(
        snapshot
            .last_flush_error
            .as_deref()
            .is_some_and(|error| error.contains("did not acknowledge")),
        "Expected the worker timeout as the flush error, got {snapshot:?}"
    );
    let telemetry = peer.storage().telemetry().await?;
    ensure!(
        telemetry.file.timeouts - before.timeouts == 1,
        "Expected one timeout, telemetry went from {before:?} to {:?}",
        telemetry.file
    );
    ensure!(
        telemetry.recent_errors.iter().any(|error| error.kind
            == BridgeErrorKind::Timeout
            && error.operation == "set"
            && error.key == key),
        "Expected the timeout of the set in the recent errors, got {:?}",
        telemetry.recent_errors
    );

    let snapshot = document
        .wait_until_durable(DIRTY_RETRY_MAX + RETRY_BUDGET)
        .await?;
    ensure!(
        snapshot.entries == written
            && snapshot.unflushed_bytes == 0
            && snapshot.last_flush_error.is_none(),
        "Expected a healed document with both changes, got {snapshot:?}"
    );
    let sets = sets_of(&peer.storage().journal().await?, &name);
    ensure!(
        faults(&sets) == [None, Some("Delay"), None],
        "Expected the first set, the held-up set and the retry, got {sets:?}"
    );

    document.close().await?;
    let document = TestDocument::open(peer, &name).await?;
    let snapshot = document.inspect().await?;
    ensure!(
        snapshot.entries == written && snapshot.records == 2,
        "Expected both changes after reopen, got {snapshot:?}"
    );
    document.close().await
}

struct TestDocument<'a> {
    peer: &'a BrowserPeer,
    handle: u64,
}

impl<'a> TestDocument<'a> {
    async fn open(peer: &'a BrowserPeer, name: &str) -> Result<Self> {
        let reply = peer
            .call(Command::OpenDocument {
                name: name.to_owned(),
            })
            .await
            .context("OpenDocument RPC failed")?;
        let CommandResult::Handle(handle) = reply else {
            bail!("Expected Handle from OpenDocument {name}, got {reply:?}");
        };
        Ok(Self { peer, handle })
    }

    async fn close(self) -> Result<()> {
        let reply = self
            .call(Command::CloseDocument {
                handle: self.handle,
            })
            .await?;
        expect_done(reply, "CloseDocument")
    }

    async fn put(&self, key: &str, value: &str, durability: Durability) -> Result<()> {
        let reply = self.call(self.put_command(key, value, durability)).await?;
        expect_done(reply, &format!("put {key} ({durability:?})"))
    }

    async fn put_refused(&self, key: &str, value: &str, context: &str) -> Result<()> {
        let before = self.inspect().await?;
        let reply = self
            .call(self.put_command(key, value, Durability::Required))
            .await?;
        expect_error(reply, context)?;

        let after = self.inspect().await?;
        ensure!(
            after.entries == before.entries
                && after.records == before.records
                && after.is_durable == before.is_durable,
            "The {context} changed the document from {before:?} to {after:?}"
        );
        Ok(())
    }

    async fn inspect(&self) -> Result<DocumentSnapshot> {
        let reply = self
            .call(Command::DocumentInspect {
                handle: self.handle,
            })
            .await?;
        let CommandResult::Document(snapshot) = reply else {
            bail!("Expected Document from DocumentInspect, got {reply:?}");
        };
        Ok(snapshot)
    }

    async fn read_entries(&self) -> Result<BTreeMap<String, String>> {
        let reply = self
            .call(Command::ReadDocumentEntries {
                handle: self.handle,
            })
            .await?;
        let CommandResult::Entries(entries) = reply else {
            bail!("Expected Entries from ReadDocumentEntries, got {reply:?}");
        };
        Ok(entries)
    }

    async fn wait_until_durable(&self, limit: Duration) -> Result<DocumentSnapshot> {
        let started = Instant::now();
        loop {
            let snapshot = self.inspect().await?;
            if snapshot.is_durable {
                return Ok(snapshot);
            }
            ensure!(
                started.elapsed() < limit,
                "The document was not durable after {limit:?}: {snapshot:?}"
            );
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    }

    fn put_command(&self, key: &str, value: &str, durability: Durability) -> Command {
        Command::DocumentPut {
            handle: self.handle,
            key: key.to_owned(),
            value: value.to_owned(),
            durability,
        }
    }

    async fn call(&self, command: Command) -> Result<CommandResult> {
        self.peer.call(command).await
    }
}

fn document_name(label: &str) -> String {
    format!("e2e-{label}-{}", uuid::Uuid::new_v4())
}

fn file_key(name: &str) -> String {
    format!("file:{name}")
}

fn entries(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs
        .iter()
        .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
        .collect()
}

fn sets_of(journal: &[StorageCall], name: &str) -> Vec<StorageCall> {
    let key = file_key(name);
    journal
        .iter()
        .filter(|call| call.operation == StorageOperation::Set && call.key == key)
        .cloned()
        .collect()
}

async fn expect_held_up_set(peer: &BrowserPeer, name: &str, sets_before: usize) -> Result<()> {
    let started = Instant::now();
    loop {
        let sets = sets_of(&peer.storage().journal().await?, name);
        if let Some(set) = sets.get(sets_before) {
            ensure!(
                set.fault_applied.as_deref() == Some("Delay"),
                "Expected storage to hold up the set, got {set:?}"
            );
            return Ok(());
        }
        ensure!(
            started.elapsed() < SET_ARRIVAL_LIMIT,
            "No set of {name} reached storage within {SET_ARRIVAL_LIMIT:?}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn delay_fault(delay: Duration) -> Result<StorageFault> {
    Ok(StorageFault::Delay {
        ms: u64::try_from(delay.as_millis())?,
    })
}

fn faults(calls: &[StorageCall]) -> Vec<Option<&str>> {
    calls
        .iter()
        .map(|call| call.fault_applied.as_deref())
        .collect()
}

fn expect_done(reply: CommandResult, context: &str) -> Result<()> {
    let CommandResult::Done = reply else {
        bail!("Expected Done for {context}, got {reply:?}");
    };
    Ok(())
}
