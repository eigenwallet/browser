//! Scanner utilities for view-only wallets.
//!
//! This module provides a helper similar to `confirmations::subscribe`: it spawns
//! background tasks which (1) fetch scannable blocks from an RPC provider and
//! (2) scan them using a `ViewPair`, emitting `WalletOutput`s as they are found.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use monero_interface::{ProvidesBlockchainMeta, ProvidesScannableBlocks, ScannableBlock};
use monero_oxide::ed25519::{Point, Scalar};
use monero_oxide_wallet::{ViewPair, ViewPairError, WalletOutput};
use serde::Serialize;
use tracing::{Instrument, Span};
use typeshare::typeshare;
use zeroize::Zeroizing;

/// A subscription to the scanner.
///
/// The `outputs` receiver yields outputs as they are discovered.
#[derive(Debug)]
pub struct Subscription {
    pub outputs: tokio::sync::mpsc::UnboundedReceiver<WalletOutput>,
    pub restore_height: usize,
}

/// Error returned when waiting for a subscription condition.
#[derive(Debug, thiserror::Error)]
#[error("Subscription closed before matching output was found")]
pub struct SubscriptionClosed;

impl Subscription {
    /// Wait until an output matching the predicate is found.
    ///
    /// This consumes outputs from the subscription until one matches the predicate.
    /// Non-matching outputs are discarded.
    ///
    /// # Returns
    /// * `Ok(output)` when a matching output is found
    /// * `Err(SubscriptionClosed)` if the background task stopped before finding a match
    pub async fn wait_until(
        &mut self,
        mut predicate: impl FnMut(&WalletOutput) -> bool,
    ) -> Result<WalletOutput, SubscriptionClosed> {
        loop {
            let output = self.outputs.recv().await.ok_or(SubscriptionClosed)?;

            if predicate(&output) {
                return Ok(output);
            }
        }
    }
}

#[derive(Debug)]
struct BlockAtHeight {
    height: usize,
    block: ScannableBlock,
}

#[derive(Debug, Clone)]
pub struct ScanJobLabel {
    name: String,
    description: String,
}

impl ScanJobLabel {
    pub fn new(name: impl Into<String>, description: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            description: description.into(),
        }
    }
}

#[typeshare]
#[derive(Debug, Clone, Serialize)]
pub struct MoneroScannerWorkloadStatus {
    pub jobs: HashMap<String, MoneroScanJob>,
}

#[typeshare]
#[derive(Debug, Clone, Serialize)]
pub struct MoneroScanJob {
    pub name: String,
    pub description: String,
    #[typeshare(serialized_as = "number")]
    pub start_height: u64,
    pub workload: MoneroScanWorkload,
    pub progress: MoneroScanProgress,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum MoneroScanWorkload {
    Range {
        #[typeshare(serialized_as = "number")]
        end_height: u64,
    },
    Continuous,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum MoneroScanProgress {
    Starting,
    CatchingUp {
        #[typeshare(serialized_as = "number")]
        scanned_height: u64,
        #[typeshare(serialized_as = "number")]
        target_height: u64,
    },
    FollowingTip {
        #[typeshare(serialized_as = "number")]
        height: u64,
    },
}

#[derive(Debug)]
struct Job {
    label: ScanJobLabel,
    start_height: u64,
    workload: MoneroScanWorkload,
    scanned_height: Option<u64>,
    chain_tip: Option<u64>,
}

impl Job {
    fn progress(&self) -> MoneroScanProgress {
        let Some(scanned_height) = self.scanned_height else {
            return MoneroScanProgress::Starting;
        };

        match self.workload {
            MoneroScanWorkload::Range { end_height } => MoneroScanProgress::CatchingUp {
                scanned_height,
                target_height: end_height,
            },
            MoneroScanWorkload::Continuous => {
                let Some(chain_tip) = self.chain_tip else {
                    return MoneroScanProgress::Starting;
                };

                if chain_tip.saturating_sub(scanned_height) > 1 {
                    MoneroScanProgress::CatchingUp {
                        scanned_height,
                        target_height: chain_tip,
                    }
                } else {
                    MoneroScanProgress::FollowingTip {
                        height: scanned_height,
                    }
                }
            }
        }
    }
}

static JOBS: Mutex<BTreeMap<u64, Job>> = Mutex::new(BTreeMap::new());

static NEXT_JOB_ID: AtomicU64 = AtomicU64::new(0);

fn jobs() -> MutexGuard<'static, BTreeMap<u64, Job>> {
    JOBS.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn workload_status() -> MoneroScannerWorkloadStatus {
    let jobs = jobs()
        .iter()
        .map(|(id, job)| {
            let status = MoneroScanJob {
                name: job.label.name.clone(),
                description: job.label.description.clone(),
                start_height: job.start_height,
                workload: job.workload.clone(),
                progress: job.progress(),
            };

            (id.to_string(), status)
        })
        .collect();

    MoneroScannerWorkloadStatus { jobs }
}

#[derive(Debug)]
struct Registration {
    id: u64,
}

impl Registration {
    fn new(label: ScanJobLabel, start_height: u64, workload: MoneroScanWorkload) -> Arc<Self> {
        let id = NEXT_JOB_ID.fetch_add(1, Ordering::Relaxed);

        jobs().insert(
            id,
            Job {
                label,
                start_height,
                workload,
                scanned_height: None,
                chain_tip: None,
            },
        );

        Arc::new(Self { id })
    }

    fn record_chain_tip(&self, tip: usize) {
        if let Some(job) = jobs().get_mut(&self.id) {
            job.chain_tip = Some(tip as u64);
        }
    }

    fn record_scanned(&self, height: usize) {
        if let Some(job) = jobs().get_mut(&self.id) {
            job.scanned_height = Some(height as u64);
        }
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        jobs().remove(&self.id);
    }
}

// How many blocks to fetch per batch
const BLOCKS_PER_BATCH: usize = 10;

// How many blocks to queue up before blocking the fetcher
const BLOCK_QUEUE_SIZE: usize = BLOCKS_PER_BATCH * 5;

/// Starts a background scan from `restore_height` to the current tip and follows new blocks; catching up can take a long time.
///
/// The returned subscription yields `WalletOutput`s as they are discovered.
/// The background tasks automatically stop when the `Subscription` is dropped.
///
/// NOTE: This scanner is naive because it does not detect re-orgs.
/// It might miss outputs in some edge cases. It should not be relied upon when one cannot miss an output.
pub fn naive_scanner<P>(
    provider: P,
    public_spend_key: Point,
    private_view_key: Zeroizing<Scalar>,
    restore_height: usize,
    poll_interval: Duration,
    label: ScanJobLabel,
) -> Result<Subscription, ViewPairError>
where
    P: ProvidesScannableBlocks + ProvidesBlockchainMeta + Send + 'static,
{
    let view_pair = ViewPair::new(public_spend_key, private_view_key)?;

    let (outputs_sender, outputs) = tokio::sync::mpsc::unbounded_channel();
    let (blocks_sender, blocks_receiver) =
        tokio::sync::mpsc::channel::<BlockAtHeight>(BLOCK_QUEUE_SIZE);

    let registration = Registration::new(
        label,
        restore_height as u64,
        MoneroScanWorkload::Continuous,
    );

    // We do not need to keep the handles around
    // as they will kill themselves once all subscribers are dropped.

    // Task that fetches blocks
    crate::util::spawn(
        fetcher::run(
            provider,
            restore_height,
            poll_interval,
            blocks_sender,
            Arc::clone(&registration),
        )
        .instrument(Span::current()),
    );

    // Task that scans blocks
    crate::util::spawn(
        scanner::run(view_pair, blocks_receiver, outputs_sender, registration)
            .instrument(Span::current()),
    );

    tracing::trace!(restore_height, "Started scanner");

    Ok(Subscription {
        outputs,
        restore_height,
    })
}

mod fetcher {
    use std::time::Duration;

    use std::sync::Arc;

    use monero_interface::{ProvidesBlockchainMeta, ProvidesScannableBlocks, ScannableBlock};

    use super::{BLOCKS_PER_BATCH, BlockAtHeight, Registration};
    use crate::retry::Backoff;

    pub(super) async fn run<P>(
        provider: P,
        restore_height: usize,
        poll_interval: Duration,
        blocks_sender: tokio::sync::mpsc::Sender<BlockAtHeight>,
        registration: Arc<Registration>,
    ) where
        P: ProvidesScannableBlocks + ProvidesBlockchainMeta + Send + 'static,
    {
        let mut backoff = Backoff::new();
        let mut next_height = restore_height;

        while !blocks_sender.is_closed() {
            let tip = match provider.latest_block_number().await {
                Ok(tip) => {
                    backoff.reset();
                    registration.record_chain_tip(tip);
                    tip
                }
                Err(err) => {
                    backoff
                        .sleep_on_error(&err, "Failed to fetch latest block height")
                        .await;
                    continue;
                }
            };

            if next_height > tip {
                crate::util::sleep(poll_interval).await;
                continue;
            }

            next_height =
                match fetch_until_tip(&provider, next_height, tip, &blocks_sender, &mut backoff)
                    .await
                {
                    Some(next) => next,
                    None => return,
                };
        }
    }

    // TODO: This needs to handle re-orgs
    async fn fetch_until_tip<P>(
        provider: &P,
        mut next_height: usize,
        tip: usize,
        blocks_sender: &tokio::sync::mpsc::Sender<BlockAtHeight>,
        backoff: &mut Backoff,
    ) -> Option<usize>
    where
        P: ProvidesScannableBlocks,
    {
        while !blocks_sender.is_closed() {
            let Some((start, end)) = batch_range(next_height, tip) else {
                return Some(next_height);
            };

            let blocks = match provider.contiguous_scannable_blocks(start..=end).await {
                Ok(blocks) => {
                    backoff.reset();
                    blocks
                }
                Err(err) => {
                    backoff
                        .sleep_on_error(&err, "Failed to fetch scannable blocks")
                        .await;
                    continue;
                }
            };

            tracing::trace!(blocks = blocks.len(), start, end, "Fetched blocks");

            send_blocks(blocks_sender, start, blocks).await?;

            next_height = end.saturating_add(1);
        }

        None
    }

    fn batch_range(next_height: usize, tip: usize) -> Option<(usize, usize)> {
        if next_height > tip {
            return None;
        }

        let end = next_height
            .saturating_add(BLOCKS_PER_BATCH.saturating_sub(1))
            .min(tip);

        Some((next_height, end))
    }

    async fn send_blocks(
        sender: &tokio::sync::mpsc::Sender<BlockAtHeight>,
        start_height: usize,
        blocks: Vec<ScannableBlock>,
    ) -> Option<()> {
        for (i, block) in blocks.into_iter().enumerate() {
            let height = start_height.saturating_add(i);
            let msg = BlockAtHeight { height, block };

            if sender.send(msg).await.is_err() {
                return None;
            }
        }

        Some(())
    }
}

mod scanner {
    use std::sync::Arc;

    use monero_oxide_wallet::{Scanner, ViewPair, WalletOutput};

    use super::{BLOCKS_PER_BATCH, BlockAtHeight, Registration};

    pub(super) async fn run(
        view_pair: ViewPair,
        mut blocks_receiver: tokio::sync::mpsc::Receiver<BlockAtHeight>,
        outputs_sender: tokio::sync::mpsc::UnboundedSender<WalletOutput>,
        registration: Arc<Registration>,
    ) {
        let mut scanner = Scanner::new(view_pair);

        while !outputs_sender.is_closed() {
            let mut batch = Vec::with_capacity(BLOCKS_PER_BATCH);

            let received_blocks = blocks_receiver
                .recv_many(&mut batch, BLOCKS_PER_BATCH)
                .await;

            // If no blocks were received, fetcher is dead
            if received_blocks == 0 {
                return;
            }

            // Scan all blocks in the batch
            let mut all_outputs = Vec::new();
            let mut highest = None;

            for BlockAtHeight { height, block } in batch {
                highest = Some(height);

                match scanner.scan(block) {
                    Ok(scanned) => {
                        // Swallow any timelocked outputs to protect against unspendable outputs
                        let outputs = scanned.not_additionally_locked();
                        all_outputs.extend(outputs);
                    }
                    Err(err) => {
                        // TODO: Retry here?
                        tracing::warn!(error = ?err, height, "Failed to scan block");
                    }
                }
            }

            if let Some(height) = highest {
                registration.record_scanned(height);
            }

            tracing::trace!(
                found_outputs = all_outputs.len(),
                batch_size = received_blocks,
                "Scanned batch of blocks"
            );

            // Send the outputs to subscribers
            if send_outputs(&outputs_sender, all_outputs).is_none() {
                return;
            }
        }
    }

    fn send_outputs(
        sender: &tokio::sync::mpsc::UnboundedSender<WalletOutput>,
        outputs: Vec<WalletOutput>,
    ) -> Option<()> {
        for output in outputs {
            if sender.send(output).is_err() {
                return None;
            }
        }

        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(workload: MoneroScanWorkload, scanned: Option<u64>, tip: Option<u64>) -> Job {
        Job {
            label: ScanJobLabel::new("test", "test"),
            start_height: 100,
            workload,
            scanned_height: scanned,
            chain_tip: tip,
        }
    }

    #[test]
    fn a_scan_that_has_read_nothing_yet_has_no_bar_to_draw() {
        let job = job(MoneroScanWorkload::Continuous, None, Some(500));

        assert_eq!(job.progress(), MoneroScanProgress::Starting);
    }

    #[test]
    fn a_continuous_scan_without_a_known_tip_has_nothing_to_measure_against() {
        let job = job(MoneroScanWorkload::Continuous, Some(120), None);

        assert_eq!(job.progress(), MoneroScanProgress::Starting);
    }

    #[test]
    fn a_continuous_scan_behind_the_tip_is_catching_up() {
        let job = job(MoneroScanWorkload::Continuous, Some(120), Some(500));

        assert_eq!(
            job.progress(),
            MoneroScanProgress::CatchingUp {
                scanned_height: 120,
                target_height: 500,
            }
        );
    }

    #[test]
    fn one_block_of_lag_is_keeping_up_rather_than_a_backlog() {
        let job = job(MoneroScanWorkload::Continuous, Some(499), Some(500));

        assert_eq!(
            job.progress(),
            MoneroScanProgress::FollowingTip { height: 499 }
        );
    }

    #[test]
    fn a_scan_level_with_the_tip_is_following_it() {
        let job = job(MoneroScanWorkload::Continuous, Some(500), Some(500));

        assert_eq!(
            job.progress(),
            MoneroScanProgress::FollowingTip { height: 500 }
        );
    }

    #[test]
    fn a_scan_past_a_stale_tip_is_following_it_rather_than_underflowing() {
        let job = job(MoneroScanWorkload::Continuous, Some(502), Some(500));

        assert_eq!(
            job.progress(),
            MoneroScanProgress::FollowingTip { height: 502 }
        );
    }

    #[test]
    fn a_bounded_scan_is_measured_even_on_its_last_block() {
        let job = job(
            MoneroScanWorkload::Range { end_height: 500 },
            Some(499),
            None,
        );

        assert_eq!(
            job.progress(),
            MoneroScanProgress::CatchingUp {
                scanned_height: 499,
                target_height: 500,
            }
        );
    }

    #[test]
    fn a_job_leaves_the_registry_when_the_last_task_drops_it() {
        let registration = Registration::new(
            ScanJobLabel::new("Monero lock", "watching for a payment"),
            100,
            MoneroScanWorkload::Continuous,
        );
        let id = registration.id.to_string();

        let second = Arc::clone(&registration);
        drop(registration);
        assert!(workload_status().jobs.contains_key(&id));

        drop(second);
        assert!(!workload_status().jobs.contains_key(&id));
    }

    #[test]
    fn a_registered_job_reports_the_label_its_caller_supplied() {
        let registration = Registration::new(
            ScanJobLabel::new("Monero lock", "watching for a payment"),
            100,
            MoneroScanWorkload::Continuous,
        );
        let id = registration.id.to_string();

        registration.record_chain_tip(500);
        registration.record_scanned(120);

        let status = workload_status();
        let job = status.jobs.get(&id).expect("the job is registered");

        assert_eq!(job.name, "Monero lock");
        assert_eq!(job.description, "watching for a payment");
        assert_eq!(job.start_height, 100);
        assert_eq!(
            job.progress,
            MoneroScanProgress::CatchingUp {
                scanned_height: 120,
                target_height: 500,
            }
        );
    }
}
