#[cfg(test)]
mod automerge_contract;
mod conflict_policy;

use self::conflict_policy::{
    latest_stamp, observe_membership, observe_stamped, observe_string, resolve_lww,
    resolve_membership, resolve_state_entry, resolve_write_once, PolicyError, StampedValue,
};
use crate::{
    channel::{
        BlockedResumableSwap, PastSwap, PastSwapsPage, ReadyResumableSwap, ResumableSwap,
        StorageIssueReason, StorageKeyClass, StorageWarning, SwapTransaction, SwapTransactionKind,
        WalletTransactionSwap,
    },
    document::Document,
    document_keys::{StateEntryId, StateOrder, SwapDocumentKey, SwapField, WriteStamp},
};
use anyhow::{bail, Context, Result};
use async_trait::async_trait;
use automerge::{transaction::Transactable, ActorId, AutoCommit, ReadDoc, ROOT};
use libp2p::{Multiaddr, PeerId};
use send_wrapper::SendWrapper;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    str::FromStr,
    sync::{Arc, Mutex},
};
use swap_core::monero::{MoneroAddressPool, TransferProof};
use swap_db::Swap;
use swap_machine::bob::ApolloProgress;
use swap_machine::common::{Database, PendingApollo, RecoveredSwap, State};
use uuid::Uuid;

pub(crate) struct AutomergeDatabase {
    document: SendWrapper<Document>,
    actor: ActorId,
    clock: Mutex<WriterClock>,
}

#[derive(Clone)]
struct StateRecord {
    order: StateOrder,
    blob: String,
}

struct SwapRecord {
    order: StateOrder,
    last_order: StateOrder,
    peer_id: PeerId,
    swap_id: Uuid,
    states: Vec<StateRecord>,
    first_state: State,
    last_state: State,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct StorageScan<T> {
    pub(crate) values: Vec<T>,
    pub(crate) issues: Vec<StorageIssue>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct StorageIssue {
    pub(crate) swap_id: Option<Uuid>,
    pub(crate) key_class: StorageKeyClass,
    pub(crate) reason: StorageIssueReason,
    pub(crate) severity: StorageIssueSeverity,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum StorageIssueSeverity {
    Warning,
    Blocked,
}

#[derive(Default)]
struct WriterClock {
    greatest_observed: Option<i64>,
    last_allocated: Option<i64>,
}

impl<T> StorageScan<T> {
    fn new() -> Self {
        Self {
            values: Vec::new(),
            issues: Vec::new(),
        }
    }
}

impl StorageIssue {
    fn blocks(&self, swap_id: Uuid) -> bool {
        self.severity == StorageIssueSeverity::Blocked && self.swap_id == Some(swap_id)
    }
}

pub(crate) fn validate_backup_document(document: &AutoCommit) -> Result<()> {
    let mut swaps = BTreeSet::new();
    for key in document.keys(ROOT) {
        match SwapDocumentKey::decode(&key)? {
            SwapDocumentKey::SwapField { swap_id, .. }
            | SwapDocumentKey::StateEntry { swap_id, .. } => {
                swaps.insert(swap_id);
            }
            SwapDocumentKey::PeerAddress { .. } => {}
        }
    }
    let mut issues = states_by_swap_in(document)?.issues;
    issues.extend(peer_address_scan(document, None)?.issues);
    for swap_id in swaps {
        issues.extend(peer_scan(document, swap_id)?.issues);
        issues.extend(swap_safety_issues(document, swap_id)?);
    }
    anyhow::ensure!(
        issues.iter().all(|issue| {
            issue.severity != StorageIssueSeverity::Blocked
                && issue.reason == StorageIssueReason::ConcurrentValues
        }),
        "Backup contains invalid or conflicting swap data: {issues:?}"
    );
    Ok(())
}

impl AutomergeDatabase {
    pub(crate) async fn open() -> Result<Self> {
        Self::new(crate::storage::active_wallet()?)
    }

    fn new(document: Document) -> Result<Self> {
        let actor = document.actor()?;
        StateEntryId::new(0, actor.clone()).context("The swap document has an invalid actor")?;
        let greatest_observed = document.read(greatest_valid_state_micros)?;
        Ok(Self {
            document: SendWrapper::new(document),
            actor,
            clock: Mutex::new(WriterClock {
                greatest_observed,
                last_allocated: None,
            }),
        })
    }

    #[cfg(test)]
    async fn for_contract_test() -> Result<Self> {
        Self::new(Document::temporary(ActorId::from([7_u8; 16])).await?)
    }

    pub(crate) async fn insert_swap_metadata(
        &self,
        swap_id: Uuid,
        peer_id: PeerId,
        monero_redeem_address: monero_address::MoneroAddress,
    ) -> Result<()> {
        let peer_key = SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::MakerPeer,
        };
        let peer_id = peer_id.to_string();
        let address_key = SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::MoneroAddress,
        };
        let address = monero_redeem_address.to_string();
        let stamp = self.write_stamp()?;
        self.document
            .change(|document| {
                let write_peer = ensure_insertable(document, &peer_key, &peer_id, "maker")?;
                let write_address =
                    ensure_insertable(document, &address_key, &address, "Monero address")?;
                if write_peer {
                    document.put(
                        ROOT,
                        peer_key.encode()?,
                        StampedValue::new(stamp.clone(), peer_id).encode()?,
                    )?;
                }
                if write_address {
                    document.put(
                        ROOT,
                        address_key.encode()?,
                        StampedValue::new(stamp, address).encode()?,
                    )?;
                }
                Ok(())
            })
            .await
    }

    fn state_records(&self, swap_id: Uuid) -> Result<Vec<StateRecord>> {
        let scan = self
            .document
            .read(|document| state_records_in(document, swap_id))?;
        self.observe_states(scan.values.iter().map(|record| record.order.micros()))?;
        fail_blocked_swap(&scan.issues, swap_id, "Could not read swap states")?;
        report_issues(&scan.issues);
        Ok(scan.values)
    }

    fn states_by_swap(&self) -> Result<StorageScan<(Uuid, Vec<StateRecord>)>> {
        let scan = self.document.read(states_by_swap_in)?;
        self.observe_states(
            scan.values
                .iter()
                .flat_map(|(_, records)| records)
                .map(|record| record.order.micros()),
        )?;
        Ok(scan)
    }

    fn peer(&self, swap_id: Uuid) -> Result<Option<PeerId>> {
        let scan = self
            .document
            .read(|document| peer_scan(document, swap_id))?;
        fail_blocked_swap(&scan.issues, swap_id, "Could not read the maker peer")?;
        report_issues(&scan.issues);
        Ok(scan.values.into_iter().next())
    }

    #[cfg(test)]
    fn auto_resume(&self, swap_id: Uuid) -> Result<bool> {
        let scan = self
            .document
            .read(|document| auto_resume_scan(document, swap_id))?;
        resolve_auto_resume(scan, swap_id)
    }

    async fn set_auto_resume(&self, swap_id: Uuid, auto_resume: bool) -> Result<()> {
        let stamp = self.write_stamp()?;
        self.document
            .change(|document| put_auto_resume(document, swap_id, stamp, auto_resume))
            .await
    }

    fn auto_resume_candidates(&self, candidates: Vec<Uuid>) -> Result<Vec<Uuid>> {
        self.document
            .read(|document| auto_resume_candidates_in(document, candidates))
    }

    fn swap_scan(&self) -> Result<StorageScan<(PeerId, Uuid, Vec<StateRecord>)>> {
        let states = self.states_by_swap()?;
        let mut scan = StorageScan {
            values: Vec::new(),
            issues: states.issues,
        };
        for (swap_id, records) in states.values {
            let (peer, safety_issues) = self.document.read(|document| {
                Ok((
                    peer_scan(document, swap_id)?,
                    swap_safety_issues(document, swap_id)?,
                ))
            })?;
            let peer_id = peer.values.into_iter().next();
            scan.issues.extend(peer.issues);
            scan.issues.extend(safety_issues);
            if scan.issues.iter().any(|issue| issue.blocks(swap_id)) {
                continue;
            }
            let Some(peer_id) = peer_id else {
                continue;
            };
            scan.values.push((peer_id, swap_id, records));
        }
        Ok(scan)
    }

    fn ordered_swap_records(&self) -> Result<Vec<SwapRecord>> {
        let scan = self.swap_scan()?;
        report_issues(&scan.issues);
        let mut swaps = Vec::new();
        for (peer_id, swap_id, states) in scan.values {
            let first = states
                .first()
                .with_context(|| format!("No state in database for swap: {swap_id}"))?;
            let last = states
                .last()
                .with_context(|| format!("No state in database for swap: {swap_id}"))?;
            let first_state = parse_state(&first.blob, swap_id)?;
            let last_state = parse_state(&last.blob, swap_id)?;
            if safely_aborted(&first_state) && safely_aborted(&last_state) {
                continue;
            }
            swaps.push(SwapRecord {
                order: first.order.clone(),
                last_order: last.order.clone(),
                peer_id,
                swap_id,
                states,
                first_state,
                last_state,
            });
        }
        swaps.sort_by(|left, right| left.order.cmp(&right.order));
        Ok(swaps)
    }

    fn past_swaps_page(&self, limit: u32, offset: u32) -> Result<PastSwapsPage> {
        let (finished, next_offset) =
            paginate_finished_records(self.ordered_swap_records()?, limit, offset)?;
        let swaps = finished
            .into_iter()
            .map(past_swap_row)
            .collect::<Result<Vec<_>>>()?;

        Ok(PastSwapsPage {
            swaps,
            offset,
            next_offset,
        })
    }

    fn write_stamp(&self) -> Result<WriteStamp> {
        WriteStamp::new(current_micros()?, self.actor.clone())
            .context("Could not create a document write stamp")
    }

    fn allocate_state_entry(&self, now_micros: i64) -> Result<StateEntryId> {
        anyhow::ensure!(now_micros >= 0, "The state clock is before the Unix epoch");
        let clock = self
            .clock
            .lock()
            .map_err(|_| anyhow::anyhow!("The state clock lock was poisoned"))?;
        let observed_next = clock
            .greatest_observed
            .map(|micros| {
                micros
                    .checked_add(1)
                    .context("The observed state timestamp range is exhausted")
            })
            .transpose()?;
        let local_next = clock
            .last_allocated
            .map(|micros| {
                micros
                    .checked_add(1)
                    .context("The local state timestamp range is exhausted")
            })
            .transpose()?;
        let micros = [Some(now_micros), observed_next, local_next]
            .into_iter()
            .flatten()
            .max()
            .context("No state timestamp candidate was available")?;
        StateEntryId::new(micros, self.actor.clone())
    }

    fn mark_state_allocated(&self, entry_id: &StateEntryId) -> Result<()> {
        let mut clock = self
            .clock
            .lock()
            .map_err(|_| anyhow::anyhow!("The state clock lock was poisoned"))?;
        clock.last_allocated = Some(entry_id.order().micros());
        Ok(())
    }

    fn observe_states(&self, micros: impl Iterator<Item = i64>) -> Result<()> {
        let Some(greatest) = micros.max() else {
            return Ok(());
        };
        let mut clock = self
            .clock
            .lock()
            .map_err(|_| anyhow::anyhow!("The state clock lock was poisoned"))?;
        clock.greatest_observed = Some(
            clock
                .greatest_observed
                .map_or(greatest, |observed| observed.max(greatest)),
        );
        Ok(())
    }

    async fn insert_state_at(&self, swap_id: Uuid, state: State, now_micros: i64) -> Result<()> {
        let blob = serde_json::to_string(&Swap::from(state))
            .with_context(|| format!("Failed to serialize the state of swap {swap_id}"))?;
        self.document
            .change(|document| {
                let entry_id = self.allocate_state_entry(now_micros)?;
                let key = SwapDocumentKey::StateEntry {
                    swap_id,
                    entry_id: entry_id.clone(),
                };
                let encoded_key = key.encode()?;
                anyhow::ensure!(
                    document.get_all(ROOT, &encoded_key)?.is_empty(),
                    "The actor-owned state entry {encoded_key} is already occupied"
                );
                document.put(ROOT, encoded_key, blob)?;
                self.mark_state_allocated(&entry_id)
            })
            .await
    }
}

pub(crate) async fn resumable_swaps() -> Result<Vec<ResumableSwap>> {
    let scan = resumable_swap_scan().await?;
    report_issues(&scan.issues);
    resumable_entries(scan)
}

pub(crate) async fn past_swaps(limit: u32, offset: u32) -> Result<PastSwapsPage> {
    AutomergeDatabase::open()
        .await
        .context("Failed to open the swap database for history")?
        .past_swaps_page(limit, offset)
        .context("Failed to read past swaps")
}

pub(crate) async fn swaps_by_bitcoin_txid() -> Result<HashMap<String, WalletTransactionSwap>> {
    let records = AutomergeDatabase::open()
        .await
        .context("Failed to open the swap database for the wallet transactions")?
        .ordered_swap_records()
        .context("Failed to read the swaps")?;
    wallet_transaction_swaps(records)
}

pub(crate) async fn set_auto_resume(swap_id: Uuid, auto_resume: bool) -> Result<()> {
    AutomergeDatabase::open()
        .await?
        .set_auto_resume(swap_id, auto_resume)
        .await
}

pub(crate) async fn auto_resumable_swap_ids() -> Result<Vec<Uuid>> {
    let database = AutomergeDatabase::open().await?;
    let swaps = database
        .all()
        .await
        .context("Failed to load swaps for automatic resume")?;
    let candidates = swaps.into_iter().filter_map(|(_, swap_id, state)| {
        let State::Bob(state) = state else {
            return None;
        };
        swap_machine::bob::is_resumable(&state).then_some(swap_id)
    });

    database.auto_resume_candidates(candidates.collect())
}

pub(crate) async fn resumable_swap_scan() -> Result<StorageScan<ReadyResumableSwap>> {
    let database = AutomergeDatabase::open().await?;
    let states = database.states_by_swap()?;
    let mut scan = StorageScan {
        values: Vec::new(),
        issues: states.issues,
    };

    for (swap_id, states) in states.values {
        let (peer, safety_issues) = database.document.read(|document| {
            Ok((
                peer_scan(document, swap_id)?,
                swap_safety_issues(document, swap_id)?,
            ))
        })?;
        let has_peer = !peer.values.is_empty();
        scan.issues.extend(peer.issues);
        scan.issues.extend(safety_issues);
        if !has_peer || scan.issues.iter().any(|issue| issue.blocks(swap_id)) {
            continue;
        }
        let latest = states
            .last()
            .with_context(|| format!("No state in database for swap: {swap_id}"))?;
        let latest_state = parse_state(&latest.blob, swap_id)?;
        let State::Bob(latest_state) = latest_state else {
            continue;
        };
        if !swap_machine::bob::is_resumable(&latest_state) {
            continue;
        }
        let mut terms = None;
        for record in &states {
            let State::Bob(state) = parse_state(&record.blob, swap_id)? else {
                continue;
            };
            if let swap_machine::bob::BobState::SwapSetupCompleted(setup) = state {
                let Ok(lock_fee) = setup.tx_lock.fee() else {
                    continue;
                };
                terms = Some((
                    setup.tx_lock.lock_amount(),
                    setup.xmr,
                    lock_fee,
                    u32::from(setup.cancel_timelock),
                    u32::from(setup.punish_timelock),
                ));
                break;
            }
        }
        let Some((btc_amount, xmr_amount, btc_lock_fee, cancel_timelock, punish_timelock)) = terms
        else {
            scan.issues.push(StorageIssue {
                swap_id: Some(swap_id),
                key_class: StorageKeyClass::StateEntry,
                reason: StorageIssueReason::InvalidState,
                severity: StorageIssueSeverity::Blocked,
            });
            continue;
        };
        scan.values.push(ReadyResumableSwap {
            swap_id: swap_id.to_string(),
            btc_amount: btc_amount.to_sat(),
            xmr_amount: xmr_amount.as_pico(),
            btc_lock_fee: btc_lock_fee.to_sat(),
            cancel_timelock,
            punish_timelock,
            state_name: latest_state.to_string(),
            updated_at: format_state_time(latest.order.micros()),
            warnings: Vec::new(),
        });
    }

    Ok(scan)
}

fn resumable_entries(scan: StorageScan<ReadyResumableSwap>) -> Result<Vec<ResumableSwap>> {
    let mut entries = Vec::new();
    for mut ready in scan.values {
        let swap_id = Uuid::parse_str(&ready.swap_id)
            .context("A resumable row contains an invalid internal swap id")?;
        let warnings = scan
            .issues
            .iter()
            .filter(|issue| {
                issue.severity == StorageIssueSeverity::Warning && issue.swap_id == Some(swap_id)
            })
            .map(|issue| (issue.key_class, issue.reason))
            .collect::<BTreeSet<_>>();
        ready.warnings = warnings
            .into_iter()
            .map(|(key_class, reason)| StorageWarning { key_class, reason })
            .collect();
        entries.push(ResumableSwap::Ready(ready));
    }

    let blocked = scan
        .issues
        .into_iter()
        .filter(|issue| issue.severity == StorageIssueSeverity::Blocked)
        .map(|issue| (issue.swap_id, issue.key_class, issue.reason))
        .collect::<BTreeSet<_>>();
    entries.extend(blocked.into_iter().map(|(swap_id, key_class, reason)| {
        ResumableSwap::Blocked(BlockedResumableSwap {
            swap_id: swap_id.map(|swap_id| swap_id.to_string()),
            key_class,
            reason,
        })
    }));
    Ok(entries)
}

#[async_trait]
impl Database for AutomergeDatabase {
    async fn insert_peer_id(&self, swap_id: Uuid, peer_id: PeerId) -> Result<()> {
        SendWrapper::new(async {
            insert_once(
                &self.document,
                SwapDocumentKey::SwapField {
                    swap_id,
                    field: SwapField::MakerPeer,
                },
                peer_id.to_string(),
                "maker",
                self.write_stamp()?,
            )
            .await
        })
        .await
    }

    async fn get_peer_id(&self, swap_id: Uuid) -> Result<PeerId> {
        self.peer(swap_id)?
            .with_context(|| format!("No peer id in the database for swap {swap_id}"))
    }

    async fn insert_monero_address_pool(
        &self,
        swap_id: Uuid,
        address_pool: MoneroAddressPool,
    ) -> Result<()> {
        SendWrapper::new(async {
            let address = single_redeem_address(address_pool, swap_id)?.to_string();
            insert_once(
                &self.document,
                SwapDocumentKey::SwapField {
                    swap_id,
                    field: SwapField::MoneroAddress,
                },
                address,
                "Monero address",
                self.write_stamp()?,
            )
            .await
        })
        .await
    }

    async fn get_monero_address_pool(&self, swap_id: Uuid) -> Result<MoneroAddressPool> {
        let key = SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::MoneroAddress,
        };
        let address = self.document.read(|document| {
            resolve_write_once(observe_stamped(document, &key)?)
                .map_err(|error| policy_error("Monero redeem address", error))?
                .context("No Monero redeem address is stored")
        })?;
        Ok(parse_monero_address(&address, swap_id)?.into())
    }

    async fn get_monero_addresses(&self) -> Result<Vec<monero_address::MoneroAddress>> {
        let scan = self.document.read(monero_address_scan)?;
        report_issues(&scan.issues);
        let mut unique = BTreeMap::new();
        for address in scan.values {
            unique.insert(address.to_string(), address);
        }
        Ok(unique.into_values().collect())
    }

    async fn insert_address(&self, peer_id: PeerId, address: Multiaddr) -> Result<()> {
        SendWrapper::new(async {
            insert_set_member(
                &self.document,
                SwapDocumentKey::PeerAddress { peer_id, address },
            )
            .await
        })
        .await
    }

    async fn get_addresses(&self, peer_id: PeerId) -> Result<Vec<Multiaddr>> {
        let scan = self
            .document
            .read(|document| peer_address_scan(document, Some(&peer_id)))?;
        report_issues(&scan.issues);
        let mut addresses = scan
            .values
            .into_iter()
            .map(|(_, address)| address)
            .collect::<Vec<_>>();
        addresses.sort_by_key(ToString::to_string);
        Ok(addresses)
    }

    async fn get_all_peer_addresses(&self) -> Result<Vec<(PeerId, Vec<Multiaddr>)>> {
        let scan = self
            .document
            .read(|document| peer_address_scan(document, None))?;
        report_issues(&scan.issues);
        let mut grouped: BTreeMap<String, (PeerId, BTreeMap<String, Multiaddr>)> = BTreeMap::new();
        for (peer_id, address) in scan.values {
            grouped
                .entry(peer_id.to_string())
                .or_insert_with(|| (peer_id, BTreeMap::new()))
                .1
                .insert(address.to_string(), address);
        }
        Ok(grouped
            .into_values()
            .map(|(peer_id, addresses)| (peer_id, addresses.into_values().collect()))
            .collect())
    }

    async fn get_swap_start_date(&self, swap_id: Uuid) -> Result<String> {
        let records = self.state_records(swap_id)?;
        let first = records
            .first()
            .with_context(|| format!("No state in database for swap: {swap_id}"))?;
        Ok(format_state_time(first.order.micros()))
    }

    async fn insert_latest_state(&self, swap_id: Uuid, state: State) -> Result<()> {
        SendWrapper::new(async {
            self.insert_state_at(swap_id, state, current_micros()?)
                .await
        })
        .await
    }

    async fn get_state(&self, swap_id: Uuid) -> Result<State> {
        let records = self.state_records(swap_id)?;
        let latest = records
            .last()
            .with_context(|| format!("No state in database for swap: {swap_id}"))?;
        parse_state(&latest.blob, swap_id)
    }

    async fn get_states(&self, swap_id: Uuid) -> Result<Vec<State>> {
        self.state_records(swap_id)?
            .iter()
            .map(|record| parse_state(&record.blob, swap_id))
            .collect()
    }

    async fn all(&self) -> Result<Vec<(PeerId, Uuid, State)>> {
        let scan = self.swap_scan()?;
        report_issues(&scan.issues);
        let mut swaps = Vec::new();
        for (peer_id, swap_id, states) in scan.values {
            let latest = states
                .last()
                .with_context(|| format!("No state in database for swap: {swap_id}"))?;
            swaps.push((peer_id, swap_id, parse_state(&latest.blob, swap_id)?));
        }
        Ok(swaps)
    }

    async fn all_paginated(
        &self,
        limit: u32,
        offset: u32,
    ) -> Result<Vec<(PeerId, Uuid, State, State)>> {
        Ok(self
            .ordered_swap_records()?
            .into_iter()
            .skip(offset as usize)
            .take(limit as usize)
            .map(|record| {
                (
                    record.peer_id,
                    record.swap_id,
                    record.first_state,
                    record.last_state,
                )
            })
            .collect())
    }

    async fn insert_buffered_transfer_proof(
        &self,
        swap_id: Uuid,
        proof: TransferProof,
    ) -> Result<()> {
        SendWrapper::new(async {
            let proof = serde_json::to_string(&proof).with_context(|| {
                format!("Failed to serialize the transfer proof of swap {swap_id}")
            })?;
            insert_once(
                &self.document,
                SwapDocumentKey::SwapField {
                    swap_id,
                    field: SwapField::TransferProof,
                },
                proof,
                "transfer proof",
                self.write_stamp()?,
            )
            .await
        })
        .await
    }

    async fn get_buffered_transfer_proof(&self, swap_id: Uuid) -> Result<Option<TransferProof>> {
        let key = SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::TransferProof,
        };
        let proof = self.document.read(|document| {
            resolve_write_once(observe_stamped(document, &key)?)
                .map_err(|error| policy_error("transfer proof", error))
        })?;
        proof
            .map(|proof| {
                serde_json::from_str(&proof)
                    .with_context(|| format!("Failed to deserialize the proof of swap {swap_id}"))
            })
            .transpose()
    }

    async fn has_swap(&self, swap_id: Uuid) -> Result<bool> {
        Ok(!self.state_records(swap_id)?.is_empty())
    }

    async fn insert_recovered_swap(&self, recovered: RecoveredSwap) -> Result<bool> {
        SendWrapper::new(async {
            let RecoveredSwap {
                swap_id,
                alice_peer_id,
                monero_receive_pool,
                state,
                apollo,
            } = recovered;
            let peer_key = SwapDocumentKey::SwapField {
                swap_id,
                field: SwapField::MakerPeer,
            };
            let peer_id = alice_peer_id.to_string();
            let address_key = SwapDocumentKey::SwapField {
                swap_id,
                field: SwapField::MoneroAddress,
            };
            let address = single_redeem_address(monero_receive_pool, swap_id)?.to_string();
            let blob = serde_json::to_string(&Swap::from(State::Bob(state)))
                .with_context(|| format!("Failed to serialize the state of swap {swap_id}"))?;
            let stamp = self.write_stamp()?;
            let now_micros = current_micros()?;
            self.document
                .change(|document| {
                    if !state_records_in(document, swap_id)?.values.is_empty() {
                        return Ok(false);
                    }
                    if ensure_insertable(document, &peer_key, &peer_id, "maker")? {
                        document.put(
                            ROOT,
                            peer_key.encode()?,
                            StampedValue::new(stamp.clone(), peer_id.clone()).encode()?,
                        )?;
                    }
                    if ensure_insertable(document, &address_key, &address, "Monero address")? {
                        document.put(
                            ROOT,
                            address_key.encode()?,
                            StampedValue::new(stamp.clone(), address.clone()).encode()?,
                        )?;
                    }
                    let entry_id = self.allocate_state_entry(now_micros)?;
                    let key = SwapDocumentKey::StateEntry {
                        swap_id,
                        entry_id: entry_id.clone(),
                    };
                    let encoded_key = key.encode()?;
                    anyhow::ensure!(
                        document.get_all(ROOT, &encoded_key)?.is_empty(),
                        "The actor-owned state entry {encoded_key} is already occupied"
                    );
                    document.put(ROOT, encoded_key, blob.clone())?;
                    self.mark_state_allocated(&entry_id)?;
                    put_apollo_progress(document, swap_id, stamp.clone(), &apollo)?;
                    Ok(true)
                })
                .await
        })
        .await
    }

    async fn get_apollo_progress(&self, swap_id: Uuid) -> Result<Option<ApolloProgress>> {
        self.document
            .read(|document| apollo_progress_in(document, swap_id))
    }

    async fn insert_apollo_if_absent(
        &self,
        swap_id: Uuid,
        progress: ApolloProgress,
    ) -> Result<bool> {
        SendWrapper::new(async {
            let stamp = self.write_stamp()?;
            self.document
                .change(|document| {
                    if apollo_progress_in(document, swap_id)?.is_some() {
                        return Ok(false);
                    }
                    put_apollo_progress(document, swap_id, stamp, &progress)?;
                    Ok(true)
                })
                .await
        })
        .await
    }

    async fn append_apollo_progress(&self, swap_id: Uuid, progress: ApolloProgress) -> Result<()> {
        SendWrapper::new(async {
            let stamp = self.write_stamp()?;
            self.document
                .change(|document| {
                    let stamp = after_stored_stamp(document, swap_id, stamp, &self.actor)?;
                    put_apollo_progress(document, swap_id, stamp, &progress)
                })
                .await
        })
        .await
    }

    async fn pending_apollo_progress(&self) -> Result<PendingApollo> {
        self.document.read(|document| {
            let mut pending = PendingApollo::default();
            for swap_id in apollo_swap_ids(document)? {
                match apollo_progress_in(document, swap_id) {
                    Ok(Some(progress)) if !progress.is_complete() => {
                        pending.ready.push((swap_id, progress));
                    }
                    Ok(_) => {}
                    Err(error) => pending.corrupt.push((swap_id.to_string(), error)),
                }
            }
            Ok(pending)
        })
    }

    async fn get_alice_swaps_with_pending_tx_lock(
        &self,
        _updated_since: i64,
    ) -> Result<Vec<(Uuid, State)>> {
        bail!("The browser database stores no maker swaps")
    }

    async fn insert_new_swap(
        &self,
        _swap_id: Uuid,
        _peer_id: PeerId,
        _state: State,
        _timeout: std::time::Duration,
    ) -> Result<()> {
        bail!("The browser database stores no maker swaps")
    }
}

async fn insert_once(
    document: &Document,
    key: SwapDocumentKey,
    value: String,
    field: &str,
    stamp: WriteStamp,
) -> Result<()> {
    document
        .change(|document| {
            if !ensure_insertable(document, &key, &value, field)? {
                return Ok(());
            }
            let stored = StampedValue::new(stamp, value).encode()?;
            document
                .put(ROOT, key.encode()?, stored)
                .map_err(Into::into)
        })
        .await
}

async fn insert_set_member(document: &Document, key: SwapDocumentKey) -> Result<()> {
    document
        .change(|document| {
            if address_present(document, &key)? {
                return Ok(());
            }
            document.put(ROOT, key.encode()?, true).map_err(Into::into)
        })
        .await
}

fn monero_address_scan(
    document: &AutoCommit,
) -> Result<StorageScan<monero_address::MoneroAddress>> {
    let mut scan = StorageScan::new();
    for encoded_key in document.keys(ROOT) {
        let Ok(key) = SwapDocumentKey::decode(&encoded_key) else {
            scan.issues.push(StorageIssue {
                swap_id: None,
                key_class: StorageKeyClass::DocumentKey,
                reason: StorageIssueReason::MalformedKey,
                severity: StorageIssueSeverity::Blocked,
            });
            continue;
        };
        let SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::MoneroAddress,
        } = &key
        else {
            continue;
        };
        let address = match resolve_write_once(observe_stamped(document, &key)?) {
            Ok(Some(address)) => address,
            Ok(None) => {
                scan.issues.push(StorageIssue {
                    swap_id: Some(*swap_id),
                    key_class: StorageKeyClass::MoneroAddress,
                    reason: StorageIssueReason::InvalidValue,
                    severity: StorageIssueSeverity::Blocked,
                });
                continue;
            }
            Err(error) => {
                scan.issues.push(policy_issue(
                    Some(*swap_id),
                    StorageKeyClass::MoneroAddress,
                    StorageIssueSeverity::Blocked,
                    error,
                ));
                continue;
            }
        };
        let Ok(address) = monero_address::MoneroAddress::from_str_with_unchecked_network(&address)
        else {
            scan.issues.push(StorageIssue {
                swap_id: Some(*swap_id),
                key_class: StorageKeyClass::MoneroAddress,
                reason: StorageIssueReason::InvalidValue,
                severity: StorageIssueSeverity::Blocked,
            });
            continue;
        };
        scan.values.push(address);
    }
    Ok(scan)
}

fn peer_address_scan(
    document: &AutoCommit,
    peer_filter: Option<&PeerId>,
) -> Result<StorageScan<(PeerId, Multiaddr)>> {
    let mut scan = StorageScan::new();
    for encoded_key in document.keys(ROOT) {
        let Ok(key) = SwapDocumentKey::decode(&encoded_key) else {
            scan.issues.push(StorageIssue {
                swap_id: None,
                key_class: StorageKeyClass::DocumentKey,
                reason: StorageIssueReason::MalformedKey,
                severity: StorageIssueSeverity::Blocked,
            });
            continue;
        };
        let SwapDocumentKey::PeerAddress { peer_id, address } = &key else {
            continue;
        };
        if peer_filter.is_some_and(|filter| filter != peer_id) {
            continue;
        }
        match resolve_membership(observe_membership(document, &key)?) {
            Ok(true) => scan.values.push((peer_id.clone(), address.clone())),
            Ok(false) => scan.issues.push(StorageIssue {
                swap_id: None,
                key_class: StorageKeyClass::PeerAddress,
                reason: StorageIssueReason::InvalidValue,
                severity: StorageIssueSeverity::Warning,
            }),
            Err(error) => scan.issues.push(policy_issue(
                None,
                StorageKeyClass::PeerAddress,
                StorageIssueSeverity::Warning,
                error,
            )),
        }
    }
    Ok(scan)
}

fn ensure_insertable(
    document: &AutoCommit,
    key: &SwapDocumentKey,
    value: &str,
    field: &str,
) -> Result<bool> {
    let stored = resolve_write_once(observe_stamped(document, key)?)
        .map_err(|error| policy_error(field, error))?;
    let Some(stored) = stored else {
        return Ok(true);
    };
    anyhow::ensure!(
        stored == value,
        "A different {field} is already stored at {}",
        key.encode()?
    );
    Ok(false)
}

fn address_present(document: &AutoCommit, key: &SwapDocumentKey) -> Result<bool> {
    resolve_membership(observe_membership(document, key)?)
        .map_err(|error| policy_error("peer address", error))
}

fn peer_scan(document: &AutoCommit, swap_id: Uuid) -> Result<StorageScan<PeerId>> {
    let key = SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::MakerPeer,
    };
    let resolution = match resolve_lww(observe_stamped(document, &key)?) {
        Ok(resolution) => resolution,
        Err(error) => {
            return Ok(StorageScan {
                values: Vec::new(),
                issues: vec![policy_issue(
                    Some(swap_id),
                    StorageKeyClass::MakerPeer,
                    StorageIssueSeverity::Blocked,
                    error,
                )],
            });
        }
    };
    let mut scan = StorageScan::new();
    if resolution.used_concurrent_rule {
        scan.issues.push(StorageIssue {
            swap_id: Some(swap_id),
            key_class: StorageKeyClass::MakerPeer,
            reason: StorageIssueReason::ConcurrentValues,
            severity: StorageIssueSeverity::Warning,
        });
    }
    let Some(peer) = resolution.value else {
        return Ok(scan);
    };
    let Ok(peer) = PeerId::from_str(&peer) else {
        scan.issues.push(StorageIssue {
            swap_id: Some(swap_id),
            key_class: StorageKeyClass::MakerPeer,
            reason: StorageIssueReason::InvalidValue,
            severity: StorageIssueSeverity::Blocked,
        });
        return Ok(scan);
    };
    scan.values.push(peer);
    Ok(scan)
}

fn auto_resume_scan(document: &AutoCommit, swap_id: Uuid) -> Result<StorageScan<bool>> {
    let key = SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::AutoResume,
    };
    let resolution = match resolve_lww(observe_stamped(document, &key)?) {
        Ok(resolution) => resolution,
        Err(error) => {
            return Ok(StorageScan {
                values: Vec::new(),
                issues: vec![policy_issue(
                    Some(swap_id),
                    StorageKeyClass::AutoResume,
                    StorageIssueSeverity::Warning,
                    error,
                )],
            });
        }
    };
    let mut scan = StorageScan::new();
    if resolution.used_concurrent_rule {
        scan.issues.push(StorageIssue {
            swap_id: Some(swap_id),
            key_class: StorageKeyClass::AutoResume,
            reason: StorageIssueReason::ConcurrentValues,
            severity: StorageIssueSeverity::Warning,
        });
    }
    let Some(preference) = resolution.value else {
        return Ok(scan);
    };
    let Ok(preference) = preference.parse() else {
        scan.issues.push(StorageIssue {
            swap_id: Some(swap_id),
            key_class: StorageKeyClass::AutoResume,
            reason: StorageIssueReason::InvalidValue,
            severity: StorageIssueSeverity::Warning,
        });
        return Ok(scan);
    };
    scan.values.push(preference);
    Ok(scan)
}

fn put_auto_resume(
    document: &mut AutoCommit,
    swap_id: Uuid,
    stamp: WriteStamp,
    auto_resume: bool,
) -> Result<()> {
    let key = SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::AutoResume,
    };
    let stored = StampedValue::new(stamp, auto_resume.to_string()).encode()?;
    document
        .put(ROOT, key.encode()?, stored)
        .map_err(Into::into)
}

fn apollo_progress_key(swap_id: Uuid) -> SwapDocumentKey {
    SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::ApolloProgress,
    }
}

fn apollo_progress_in(document: &AutoCommit, swap_id: Uuid) -> Result<Option<ApolloProgress>> {
    let key = apollo_progress_key(swap_id);
    let resolution = resolve_lww(observe_stamped(document, &key)?)
        .map_err(|error| policy_error("Apollo progress", error))?;
    if resolution.used_concurrent_rule {
        tracing::warn!(
            target: "moksha_engine",
            %swap_id,
            "Concurrent Apollo progress rows, using the latest"
        );
    }
    resolution
        .value
        .map(|value| {
            serde_json::from_str::<ApolloProgress>(&value)
                .with_context(|| format!("Failed to decode the Apollo progress of swap {swap_id}"))
        })
        .transpose()
}

fn put_apollo_progress(
    document: &mut AutoCommit,
    swap_id: Uuid,
    stamp: WriteStamp,
    progress: &ApolloProgress,
) -> Result<()> {
    let value = serde_json::to_string(progress)
        .with_context(|| format!("Failed to encode the Apollo progress of swap {swap_id}"))?;
    let stored = StampedValue::new(stamp, value).encode()?;
    document
        .put(ROOT, apollo_progress_key(swap_id).encode()?, stored)
        .map_err(Into::into)
}

fn after_stored_stamp(
    document: &AutoCommit,
    swap_id: Uuid,
    stamp: WriteStamp,
    actor: &ActorId,
) -> Result<WriteStamp> {
    let key = apollo_progress_key(swap_id);
    let Some(stored) = latest_stamp(observe_stamped(document, &key)?)
        .map_err(|error| policy_error("Apollo progress", error))?
    else {
        return Ok(stamp);
    };
    if stored.order() < stamp.order() {
        return Ok(stamp);
    }
    let micros = stored
        .order()
        .micros()
        .checked_add(1)
        .context("The Apollo progress timestamp range is exhausted")?;
    WriteStamp::new(micros, actor.clone()).context("Could not create a document write stamp")
}

fn apollo_swap_ids(document: &AutoCommit) -> Result<Vec<Uuid>> {
    let mut swap_ids = Vec::new();
    for encoded_key in document.keys(ROOT) {
        let Ok(SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::ApolloProgress,
        }) = SwapDocumentKey::decode(&encoded_key)
        else {
            continue;
        };
        swap_ids.push(swap_id);
    }
    Ok(swap_ids)
}

fn resolve_auto_resume(scan: StorageScan<bool>, swap_id: Uuid) -> Result<bool> {
    report_issues(&scan.issues);

    if let Some(preference) = scan.values.into_iter().next() {
        return Ok(preference);
    }
    if scan.issues.is_empty() {
        return Ok(true);
    }

    bail!("The auto-resume preference for swap {swap_id} is invalid")
}

fn auto_resume_candidates_in(document: &AutoCommit, candidates: Vec<Uuid>) -> Result<Vec<Uuid>> {
    let mut selected = Vec::new();
    for swap_id in candidates {
        let preference = resolve_auto_resume(auto_resume_scan(document, swap_id)?, swap_id)
            .with_context(|| format!("Failed to read auto-resume preference for swap {swap_id}"))?;
        if preference {
            selected.push(swap_id);
        }
    }
    Ok(selected)
}

fn swap_safety_issues(document: &AutoCommit, swap_id: Uuid) -> Result<Vec<StorageIssue>> {
    let mut issues = Vec::new();
    let address_key = SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::MoneroAddress,
    };
    match resolve_write_once(observe_stamped(document, &address_key)?) {
        Ok(Some(address)) => {
            if monero_address::MoneroAddress::from_str_with_unchecked_network(&address).is_err() {
                issues.push(StorageIssue {
                    swap_id: Some(swap_id),
                    key_class: StorageKeyClass::MoneroAddress,
                    reason: StorageIssueReason::InvalidValue,
                    severity: StorageIssueSeverity::Blocked,
                });
            }
        }
        Ok(None) => {}
        Err(error) => issues.push(policy_issue(
            Some(swap_id),
            StorageKeyClass::MoneroAddress,
            StorageIssueSeverity::Blocked,
            error,
        )),
    }

    let proof_key = SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::TransferProof,
    };
    match resolve_write_once(observe_stamped(document, &proof_key)?) {
        Ok(Some(proof)) => {
            if serde_json::from_str::<TransferProof>(&proof).is_err() {
                issues.push(StorageIssue {
                    swap_id: Some(swap_id),
                    key_class: StorageKeyClass::TransferProof,
                    reason: StorageIssueReason::InvalidValue,
                    severity: StorageIssueSeverity::Blocked,
                });
            }
        }
        Ok(None) => {}
        Err(error) => issues.push(policy_issue(
            Some(swap_id),
            StorageKeyClass::TransferProof,
            StorageIssueSeverity::Blocked,
            error,
        )),
    }

    let apollo_key = apollo_progress_key(swap_id);
    match resolve_lww(observe_stamped(document, &apollo_key)?) {
        Ok(resolution) => {
            if resolution
                .value
                .is_some_and(|value| serde_json::from_str::<ApolloProgress>(&value).is_err())
            {
                issues.push(StorageIssue {
                    swap_id: Some(swap_id),
                    key_class: StorageKeyClass::ApolloProgress,
                    reason: StorageIssueReason::InvalidValue,
                    severity: StorageIssueSeverity::Warning,
                });
            }
        }
        Err(error) => issues.push(policy_issue(
            Some(swap_id),
            StorageKeyClass::ApolloProgress,
            StorageIssueSeverity::Warning,
            error,
        )),
    }
    issues.extend(auto_resume_scan(document, swap_id)?.issues);
    Ok(issues)
}

fn state_records_in(document: &AutoCommit, swap_id: Uuid) -> Result<StorageScan<StateRecord>> {
    let mut scan = StorageScan::new();
    for entry in document.map_range(ROOT, SwapDocumentKey::state_range(swap_id)?) {
        let encoded_key = entry.key.into_owned();
        let Ok(key) = SwapDocumentKey::decode(&encoded_key) else {
            scan.issues.push(StorageIssue {
                swap_id: Some(swap_id),
                key_class: StorageKeyClass::DocumentKey,
                reason: StorageIssueReason::MalformedKey,
                severity: StorageIssueSeverity::Blocked,
            });
            continue;
        };
        let SwapDocumentKey::StateEntry {
            swap_id: candidate,
            entry_id,
        } = &key
        else {
            scan.issues.push(StorageIssue {
                swap_id: Some(swap_id),
                key_class: StorageKeyClass::DocumentKey,
                reason: StorageIssueReason::MalformedKey,
                severity: StorageIssueSeverity::Blocked,
            });
            continue;
        };
        if *candidate != swap_id {
            scan.issues.push(StorageIssue {
                swap_id: Some(swap_id),
                key_class: StorageKeyClass::DocumentKey,
                reason: StorageIssueReason::MalformedKey,
                severity: StorageIssueSeverity::Blocked,
            });
            continue;
        }
        scan_state_entry(document, &key, swap_id, entry_id, &mut scan)?;
    }
    scan.values
        .sort_by(|left, right| left.order.cmp(&right.order));
    Ok(scan)
}

fn states_by_swap_in(document: &AutoCommit) -> Result<StorageScan<(Uuid, Vec<StateRecord>)>> {
    let mut grouped: BTreeMap<Uuid, Vec<StateRecord>> = BTreeMap::new();
    let mut issues = Vec::new();
    for encoded_key in document.keys(ROOT) {
        let Ok(key) = SwapDocumentKey::decode(&encoded_key) else {
            issues.push(StorageIssue {
                swap_id: None,
                key_class: StorageKeyClass::DocumentKey,
                reason: StorageIssueReason::MalformedKey,
                severity: StorageIssueSeverity::Blocked,
            });
            continue;
        };
        let SwapDocumentKey::StateEntry { swap_id, entry_id } = &key else {
            continue;
        };
        let mut entry = StorageScan::new();
        scan_state_entry(document, &key, *swap_id, entry_id, &mut entry)?;
        grouped.entry(*swap_id).or_default().extend(entry.values);
        issues.extend(entry.issues);
    }
    for records in grouped.values_mut() {
        records.sort_by(|left, right| left.order.cmp(&right.order));
    }
    Ok(StorageScan {
        values: grouped.into_iter().collect(),
        issues,
    })
}

fn scan_state_entry(
    document: &AutoCommit,
    key: &SwapDocumentKey,
    swap_id: Uuid,
    entry_id: &StateEntryId,
    scan: &mut StorageScan<StateRecord>,
) -> Result<()> {
    let blob = match resolve_state_entry(observe_string(document, key)?) {
        Ok(Some(blob)) => blob,
        Ok(None) => {
            scan.issues.push(StorageIssue {
                swap_id: Some(swap_id),
                key_class: StorageKeyClass::StateEntry,
                reason: StorageIssueReason::InvalidValue,
                severity: StorageIssueSeverity::Blocked,
            });
            return Ok(());
        }
        Err(error) => {
            scan.issues.push(policy_issue(
                Some(swap_id),
                StorageKeyClass::StateEntry,
                StorageIssueSeverity::Blocked,
                error,
            ));
            return Ok(());
        }
    };
    if serde_json::from_str::<Swap>(&blob).is_err() {
        scan.issues.push(StorageIssue {
            swap_id: Some(swap_id),
            key_class: StorageKeyClass::StateEntry,
            reason: StorageIssueReason::InvalidState,
            severity: StorageIssueSeverity::Blocked,
        });
        return Ok(());
    }
    scan.values.push(StateRecord {
        order: entry_id.order(),
        blob,
    });
    Ok(())
}

fn policy_error(field: &str, error: PolicyError) -> anyhow::Error {
    anyhow::anyhow!("The stored {field} violates {:?}", policy_reason(error))
}

fn policy_issue(
    swap_id: Option<Uuid>,
    key_class: StorageKeyClass,
    severity: StorageIssueSeverity,
    error: PolicyError,
) -> StorageIssue {
    StorageIssue {
        swap_id,
        key_class,
        reason: policy_reason(error),
        severity,
    }
}

fn policy_reason(error: PolicyError) -> StorageIssueReason {
    match error {
        PolicyError::Invalid(_) => StorageIssueReason::InvalidValue,
        PolicyError::ConcurrentValues => StorageIssueReason::ConcurrentValues,
        PolicyError::AmbiguousStamp => StorageIssueReason::AmbiguousStamp,
    }
}

fn fail_blocked_swap(issues: &[StorageIssue], swap_id: Uuid, context: &str) -> Result<()> {
    let Some(issue) = issues.iter().find(|issue| issue.blocks(swap_id)) else {
        return Ok(());
    };
    bail!(
        "{context} for {swap_id}: {:?} has {:?}",
        issue.key_class,
        issue.reason
    )
}

fn report_issues(issues: &[StorageIssue]) {
    for issue in issues {
        tracing::warn!(
            target: "moksha_engine",
            swap_id = ?issue.swap_id,
            key_class = ?issue.key_class,
            reason = ?issue.reason,
            severity = ?issue.severity,
            "Browser storage issue"
        );
    }
}

fn greatest_valid_state_micros(document: &AutoCommit) -> Result<Option<i64>> {
    Ok(document
        .keys(ROOT)
        .filter_map(|encoded_key| {
            let Ok(SwapDocumentKey::StateEntry { entry_id, .. }) =
                SwapDocumentKey::decode(&encoded_key)
            else {
                return None;
            };
            Some(entry_id.order().micros())
        })
        .max())
}

fn single_redeem_address(
    address_pool: MoneroAddressPool,
    swap_id: Uuid,
) -> Result<monero_address::MoneroAddress> {
    let mut addresses = address_pool.iter();
    let first = addresses
        .next()
        .with_context(|| format!("The Monero address pool of swap {swap_id} is empty"))?;
    if addresses.next().is_some() {
        bail!("The browser database cannot store multiple Monero addresses for swap {swap_id}");
    }
    first
        .address()
        .with_context(|| format!("The Monero address of swap {swap_id} is not concrete"))
}

fn parse_monero_address(address: &str, swap_id: Uuid) -> Result<monero_address::MoneroAddress> {
    monero_address::MoneroAddress::from_str_with_unchecked_network(address)
        .with_context(|| format!("Invalid Monero address stored for swap {swap_id}"))
}

fn parse_state(state: &str, swap_id: Uuid) -> Result<State> {
    let swap: Swap = serde_json::from_str(state)
        .with_context(|| format!("Failed to deserialize a state of swap {swap_id}"))?;
    Ok(swap.into())
}

fn is_finished_taker_swap(record: &SwapRecord) -> bool {
    let State::Bob(state) = &record.last_state else {
        return false;
    };

    swap_machine::bob::is_swap_complete(state)
        && !matches!(state, swap_machine::bob::BobState::SafelyAborted)
}

fn paginate_finished_records(
    mut records: Vec<SwapRecord>,
    limit: u32,
    offset: u32,
) -> Result<(Vec<SwapRecord>, Option<u32>)> {
    anyhow::ensure!(limit > 0, "A past-swap page limit must be positive");
    let take = limit
        .checked_add(1)
        .context("The past-swap page limit is too large")?;
    records.sort_by(|left, right| left.last_order.cmp(&right.last_order));
    let mut finished = records
        .into_iter()
        .rev()
        .filter(is_finished_taker_swap)
        .skip(offset as usize)
        .take(take as usize)
        .collect::<Vec<_>>();
    let has_more = finished.len() > limit as usize;
    if has_more {
        finished.truncate(limit as usize);
    }
    let next_offset = has_more
        .then(|| {
            offset
                .checked_add(limit)
                .context("The past-swap page offset is exhausted")
        })
        .transpose()?;

    Ok((finished, next_offset))
}

fn past_swap_row(record: SwapRecord) -> Result<PastSwap> {
    let State::Bob(last_state) = &record.last_state else {
        bail!(
            "Past swap {} does not contain a taker state",
            record.swap_id
        );
    };
    let states = bob_states(&record)?;
    let (btc_amount, xmr_amount) = setup_amounts(&states).with_context(|| {
        format!(
            "Completed swap {} has no setup state containing its amounts",
            record.swap_id
        )
    })?;
    let transactions = swap_transactions(&states, last_state)
        .with_context(|| format!("Failed to read the transactions of swap {}", record.swap_id))?;

    Ok(PastSwap {
        swap_id: record.swap_id.to_string(),
        btc_amount,
        xmr_amount,
        state_name: last_state.to_string(),
        finished_at_micros: record.last_order.micros(),
        transactions,
    })
}

fn bob_states(record: &SwapRecord) -> Result<Vec<swap_machine::bob::BobState>> {
    let mut states = Vec::new();
    for state in &record.states {
        if let State::Bob(state) = parse_state(&state.blob, record.swap_id)? {
            states.push(state);
        }
    }
    Ok(states)
}

fn setup_amounts(states: &[swap_machine::bob::BobState]) -> Option<(u64, u64)> {
    states.iter().find_map(|state| {
        let swap_machine::bob::BobState::SwapSetupCompleted(setup) = state else {
            return None;
        };
        Some((setup.tx_lock.lock_amount().to_sat(), setup.xmr.as_pico()))
    })
}

fn wallet_transaction_swaps(
    records: Vec<SwapRecord>,
) -> Result<HashMap<String, WalletTransactionSwap>> {
    let mut swaps = HashMap::new();
    for record in records {
        let State::Bob(last_state) = &record.last_state else {
            continue;
        };
        let states = bob_states(&record)?;
        let Some((btc_amount, xmr_amount)) = setup_amounts(&states) else {
            continue;
        };
        let transactions = swap_transactions(&states, last_state).with_context(|| {
            format!("Failed to read the transactions of swap {}", record.swap_id)
        })?;
        let finished_at_micros =
            swap_machine::bob::is_swap_complete(last_state).then(|| record.last_order.micros());
        for transaction in transactions.iter().filter(|tx| tx.kind.is_bitcoin()) {
            let swap = WalletTransactionSwap {
                swap_id: record.swap_id.to_string(),
                kind: transaction.kind,
                btc_amount,
                xmr_amount,
                state_name: last_state.to_string(),
                finished_at_micros,
                transactions: transactions.clone(),
            };
            if let Some(other) = swaps.insert(transaction.txid.clone(), swap) {
                bail!(
                    "Bitcoin transaction {} belongs to swap {} and to swap {}",
                    transaction.txid,
                    other.swap_id,
                    record.swap_id
                );
            }
        }
    }
    Ok(swaps)
}

fn swap_transaction(kind: SwapTransactionKind, txid: impl ToString) -> SwapTransaction {
    SwapTransaction {
        kind,
        txid: txid.to_string(),
    }
}

fn swap_transactions(
    states: &[swap_machine::bob::BobState],
    last_state: &swap_machine::bob::BobState,
) -> Result<Vec<SwapTransaction>> {
    use swap_machine::bob::BobState;
    use SwapTransactionKind as Kind;

    let mut transactions = Vec::new();
    if let Some(setup) = states.iter().find_map(|state| match state {
        BobState::SwapSetupCompleted(setup) => Some(setup),
        _ => None,
    }) {
        transactions.push(swap_transaction(Kind::BitcoinLock, setup.tx_lock.txid()));
    }
    if let Some(proof) = states.iter().find_map(|state| match state {
        BobState::XmrLockTransactionSeen {
            lock_transfer_proof,
            ..
        } => Some(lock_transfer_proof),
        BobState::XmrRedeemConstructed { state, .. }
        | BobState::XmrRedeemPublished { state, .. } => Some(&state.lock_transfer_proof),
        _ => None,
    }) {
        transactions.push(swap_transaction(Kind::MoneroLock, &proof.tx_hash.0));
    }
    if let Some(tx) = states.iter().find_map(|state| match state {
        BobState::XmrRedeemConstructed { xmr_redeem_tx, .. }
        | BobState::XmrRedeemPublished { xmr_redeem_tx, .. } => Some(xmr_redeem_tx),
        _ => None,
    }) {
        transactions.push(swap_transaction(
            Kind::MoneroRedeem,
            swap_core::monero::TxHash::from_tx(tx).0,
        ));
    }

    let Some((state, published)) = std::iter::once(last_state)
        .chain(states.iter().rev())
        .find_map(published_after_lock)
    else {
        return Ok(transactions);
    };
    for &kind in published {
        let txid = match kind {
            Kind::BitcoinCancel => state
                .construct_tx_cancel()
                .context("Failed to rebuild the cancel transaction")?
                .txid(),
            Kind::BitcoinRefund => state
                .construct_tx_refund()
                .context("Failed to rebuild the refund transaction")?
                .txid(),
            Kind::BitcoinPartialRefund => state
                .construct_tx_partial_refund()
                .context("Failed to rebuild the partial refund transaction")?
                .txid(),
            Kind::BitcoinEarlyRefund => state.construct_tx_early_refund().txid(),
            Kind::BitcoinAmnesty => state
                .construct_tx_amnesty()
                .context("Failed to rebuild the amnesty transaction")?
                .txid(),
            Kind::BitcoinWithhold => state
                .construct_tx_withhold()
                .context("Failed to rebuild the withhold transaction")?
                .txid(),
            Kind::BitcoinMercy => state
                .construct_tx_mercy()
                .context("Failed to rebuild the mercy transaction")?
                .txid(),
            Kind::BitcoinLock | Kind::MoneroLock | Kind::MoneroRedeem => {
                bail!("A {kind:?} transaction is not rebuilt from the cancel state")
            }
        };
        transactions.push(swap_transaction(kind, txid));
    }

    Ok(transactions)
}

fn published_after_lock(
    state: &swap_machine::bob::BobState,
) -> Option<(&swap_machine::bob::State6, &'static [SwapTransactionKind])> {
    use swap_machine::bob::BobState;
    use SwapTransactionKind::*;

    Some(match state {
        BobState::BtcCancelPublished(state)
        | BobState::BtcCancelled(state)
        | BobState::BtcPunished { state, .. } => (state, &[BitcoinCancel]),
        BobState::BtcRefundPublished(state) | BobState::BtcRefunded(state) => {
            (state, &[BitcoinCancel, BitcoinRefund])
        }
        BobState::BtcEarlyRefundPublished(state) | BobState::BtcEarlyRefunded(state) => {
            (state, &[BitcoinEarlyRefund])
        }
        BobState::BtcPartialRefundPublished(state)
        | BobState::BtcPartiallyRefunded(state)
        | BobState::WaitingForReclaimTimelockExpiration(state)
        | BobState::ReclaimTimelockExpired(state) => {
            (state, &[BitcoinCancel, BitcoinPartialRefund])
        }
        BobState::BtcReclaimPublished(state) | BobState::BtcReclaimConfirmed(state) => (
            state,
            &[BitcoinCancel, BitcoinPartialRefund, BitcoinAmnesty],
        ),
        BobState::BtcWithholdPublished(state) | BobState::BtcWithheld(state) => (
            state,
            &[BitcoinCancel, BitcoinPartialRefund, BitcoinWithhold],
        ),
        BobState::BtcMercyPublished(state) | BobState::BtcMercyConfirmed(state) => (
            state,
            &[
                BitcoinCancel,
                BitcoinPartialRefund,
                BitcoinWithhold,
                BitcoinMercy,
            ],
        ),
        _ => return None,
    })
}

fn safely_aborted(state: &State) -> bool {
    matches!(
        state,
        State::Alice(swap_machine::alice::AliceState::SafelyAborted)
    )
}

fn current_micros() -> Result<i64> {
    Ok(crate::wallet::now_micros())
}

fn format_state_time(id: i64) -> String {
    let date = js_sys::Date::new(&wasm_bindgen::JsValue::from_f64(id as f64 / 1_000.0));
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}.{:03} +00:00:00",
        date.get_utc_full_year(),
        date.get_utc_month() + 1,
        date.get_utc_date(),
        date.get_utc_hours(),
        date.get_utc_minutes(),
        date.get_utc_seconds(),
        date.get_utc_milliseconds(),
    )
}

#[allow(dead_code)]
async fn assert_usable_by_event_loop(
    swarm: libp2p::Swarm<swap_bob::Behaviour>,
    emitter: Arc<dyn swap_bob::EventLoopEmitter>,
) -> Result<(swap_bob::EventLoop, swap_bob::EventLoopHandle)> {
    let database: Arc<dyn Database + Send + Sync> = Arc::new(AutomergeDatabase::open().await?);
    swap_bob::EventLoop::new(swarm, database, emitter, Default::default())
}

#[cfg(test)]
mod browser_tests_contract {
    use super::*;

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires browser storage fixture"]
    async fn persisted_database_contract() {
        use crate::log::Record;

        fn actor(value: u8) -> ActorId {
            ActorId::from([value; 16])
        }

        fn peer(value: u8) -> PeerId {
            let mut secret = [value; 32];
            libp2p::identity::Keypair::ed25519_from_bytes(&mut secret)
                .expect("valid browser-contract peer key")
                .public()
                .to_peer_id()
        }

        fn changes(database: &AutomergeDatabase) -> Vec<Vec<u8>> {
            database
                .document
                .log_records()
                .expect("read persisted database changes")
                .into_iter()
                .filter_map(|record| match record.record {
                    Record::Change(change) => Some(change.bytes),
                    _ => None,
                })
                .collect()
        }

        async fn reload(name: &str, actor: ActorId) -> AutomergeDatabase {
            AutomergeDatabase::new(
                Document::open(name, actor)
                    .await
                    .expect("reload extension storage database document"),
            )
            .expect("open reloaded database")
        }

        async fn merge(
            name: &str,
            actor: ActorId,
            first: &[Vec<u8>],
            second: &[Vec<u8>],
        ) -> AutomergeDatabase {
            let document = Document::open(name, actor.clone())
                .await
                .expect("open merge target");
            for change in first.iter().chain(second) {
                document
                    .receive(change.clone())
                    .await
                    .expect("persist a merged database change");
            }
            drop(document);
            reload(name, actor).await
        }

        let suffix = Uuid::new_v4();
        let left_name = format!("database-contract-left-{suffix}");
        let right_name = format!("database-contract-right-{suffix}");
        let left_actor = actor(1);
        let right_actor = actor(2);
        let healthy_swap = Uuid::new_v4();
        let divergent_swap = Uuid::new_v4();
        let maker = peer(41);
        let first_state = State::Alice(swap_machine::alice::AliceState::BtcRedeemed);
        let current_state = State::Alice(swap_machine::alice::AliceState::SafelyAborted);
        let left_address = monero_address::MoneroAddress::from_str_with_unchecked_network(
        "44Ato7HveWidJYUAVw5QffEcEtSH1DwzSP3FPPkHxNAS4LX9CqgucphTisH978FLHE34YNEx7FcbBfQLQUU8m3NUC4VqsRa",
    )
    .expect("valid left Monero address");
        let right_address = monero_address::MoneroAddress::from_str_with_unchecked_network(
        "53gEuGZUhP9JMEBZoGaFNzhwEgiG7hwQdMCqFxiyiTeFPmkbt1mAoNybEUvYBKHcnrSgxnVWgZsTvRBaHBNXPa8tHiCU51a",
    )
    .expect("valid right Monero address");

        let left = AutomergeDatabase::new(
            Document::open(&left_name, left_actor.clone())
                .await
                .expect("open left extension storage database document"),
        )
        .expect("open left database");
        left.insert_peer_id(healthy_swap, maker)
            .await
            .expect("insert the healthy maker");
        left.insert_state_at(healthy_swap, first_state.clone(), 10)
            .await
            .expect("append the left actor's healthy state");
        left.set_auto_resume(healthy_swap, false)
            .await
            .expect("disable automatic resume for the healthy swap");
        left.insert_peer_id(divergent_swap, maker)
            .await
            .expect("insert the divergent swap maker");
        left.insert_state_at(divergent_swap, first_state.clone(), 30)
            .await
            .expect("append the divergent swap state");
        left.insert_monero_address_pool(divergent_swap, MoneroAddressPool::from(left_address))
            .await
            .expect("insert the left divergent property");

        let right = AutomergeDatabase::new(
            Document::open(&right_name, right_actor.clone())
                .await
                .expect("open right extension storage database document"),
        )
        .expect("open right database");
        right
            .insert_state_at(healthy_swap, current_state.clone(), 20)
            .await
            .expect("append the right actor's healthy state");
        right
            .insert_monero_address_pool(divergent_swap, MoneroAddressPool::from(right_address))
            .await
            .expect("insert the right divergent property");

        drop(left);
        drop(right);
        let left = reload(&left_name, left_actor).await;
        let right = reload(&right_name, right_actor).await;
        assert_eq!(
            left.get_state(healthy_swap)
                .await
                .expect("read the reloaded left state"),
            first_state
        );
        assert!(!left
            .auto_resume(healthy_swap)
            .expect("read the reloaded auto-resume preference"));
        assert_eq!(
            right
                .get_state(healthy_swap)
                .await
                .expect("read the reloaded right state"),
            current_state
        );

        let left_changes = changes(&left);
        let right_changes = changes(&right);
        drop(left);
        drop(right);
        let left_then_right = merge(
            &format!("database-contract-left-right-{suffix}"),
            actor(3),
            &left_changes,
            &right_changes,
        )
        .await;
        let right_then_left = merge(
            &format!("database-contract-right-left-{suffix}"),
            actor(4),
            &right_changes,
            &left_changes,
        )
        .await;

        for database in [&left_then_right, &right_then_left] {
            let states = database
                .get_states(healthy_swap)
                .await
                .expect("read the merged state union");
            assert_eq!(states.len(), 2);
            assert_eq!(
                database
                    .get_state(healthy_swap)
                    .await
                    .expect("read the merged current state"),
                current_state
            );
            assert!(database
                .get_monero_address_pool(divergent_swap)
                .await
                .is_err());

            let all = database.all().await.expect("list the healthy merged swap");
            assert_eq!(all.len(), 1);
            assert_eq!(all[0].1, healthy_swap);
            assert_eq!(all[0].2, current_state);
            assert!(!database
                .auto_resume(healthy_swap)
                .expect("read the merged auto-resume preference"));
            let page = database
                .all_paginated(10, 0)
                .await
                .expect("page the healthy merged swap");
            assert_eq!(page.len(), 1);
            assert_eq!(page[0].1, healthy_swap);
            assert_eq!(page[0].3, current_state);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database_contract::{assert_database_contract, InsertOnceExpectation};
    use automerge::{ScalarValue, Value};
    async fn assert_automerge_satisfies_the_database_contract() {
        let database = AutomergeDatabase::for_contract_test()
            .await
            .expect("create Automerge database");
        assert_database_contract(&database, InsertOnceExpectation::Rejects).await;
    }

    async fn assert_same_millisecond_appends_receive_distinct_orders() {
        let database = AutomergeDatabase::for_contract_test()
            .await
            .expect("create database");
        let swap_id = Uuid::from_u128(100);
        let micros = 1_786_207_822_978_000;
        database
            .insert_state_at(swap_id, first_state(), micros)
            .await
            .expect("insert first state");
        database
            .insert_state_at(swap_id, last_state(), micros)
            .await
            .expect("insert second state");

        let records = database.state_records(swap_id).expect("read states");
        assert_eq!(records[0].order.micros(), micros);
        assert_eq!(records[1].order.micros(), micros + 1);
    }

    async fn assert_an_observed_remote_stamp_monotonizes_a_rolled_back_clock() {
        let database = AutomergeDatabase::for_contract_test()
            .await
            .expect("create database");
        let swap_id = Uuid::from_u128(101);
        let remote = state_blob(first_state());
        put_raw_state(
            &database.document,
            swap_id,
            100,
            ActorId::from([9_u8; 16]),
            &remote,
        )
        .await;
        database
            .state_records(swap_id)
            .expect("observe remote state");
        database
            .insert_state_at(swap_id, first_state(), 1)
            .await
            .expect("append after clock rollback");

        let records = database.state_records(swap_id).expect("read states");
        assert_eq!(records[1].order.micros(), 101);
    }

    async fn assert_state_clock_overflow_is_reported_before_mutation() {
        let document = Document::temporary(ActorId::from([8_u8; 16]))
            .await
            .expect("open document");
        let swap_id = Uuid::from_u128(102);
        let last = state_blob(last_state());
        put_raw_state(
            &document,
            swap_id,
            i64::MAX,
            ActorId::from([9_u8; 16]),
            &last,
        )
        .await;
        let database = AutomergeDatabase::new(document).expect("open database");

        assert!(database
            .insert_state_at(swap_id, first_state(), 1)
            .await
            .is_err());
        assert_eq!(
            database
                .state_records(swap_id)
                .expect("read last state")
                .len(),
            1
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn past_swap_transactions_omit_what_the_states_do_not_contain() {
        let last = swap_machine::bob::BobState::XmrRedeemed {
            tx_lock_id: bitcoin::Txid::from_raw_hash(bitcoin::hashes::Hash::from_byte_array(
                [7; 32],
            )),
        };
        let transactions =
            swap_transactions(std::slice::from_ref(&last), &last).expect("read transactions");
        assert_eq!(transactions, Vec::new());
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn actor_bytes_break_equal_timestamp_ties() {
        let left = StateOrder::new(42, ActorId::from([1_u8; 16])).expect("left order");
        let right = StateOrder::new(42, ActorId::from([2_u8; 16])).expect("right order");

        assert!(left < right);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn past_swap_boundary_is_complete_and_never_resumable() {
        let terminal = swap_machine::bob::BobState::XmrRedeemed {
            tx_lock_id: "0000000000000000000000000000000000000000000000000000000000000000"
                .parse()
                .expect("valid transaction id"),
        };
        let record = SwapRecord {
            order: StateOrder::new(1, ActorId::from([1_u8; 16])).expect("valid first order"),
            last_order: StateOrder::new(2, ActorId::from([1_u8; 16])).expect("valid last order"),
            peer_id: test_peer(30),
            swap_id: Uuid::from_u128(115),
            states: Vec::new(),
            first_state: State::Bob(swap_machine::bob::BobState::SafelyAborted),
            last_state: State::Bob(terminal.clone()),
        };

        assert!(is_finished_taker_swap(&record));
        assert!(!swap_machine::bob::is_resumable(&terminal));

        let safely_aborted = SwapRecord {
            last_state: State::Bob(swap_machine::bob::BobState::SafelyAborted),
            ..record
        };
        assert!(!is_finished_taker_swap(&safely_aborted));
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn past_swap_pages_reach_the_oldest_completed_record() {
        let oldest = Uuid::from_u128(116);
        let middle = Uuid::from_u128(117);
        let newest = Uuid::from_u128(118);
        let mut omitted = finished_test_record(Uuid::from_u128(119), 40);
        omitted.last_state = State::Bob(swap_machine::bob::BobState::SafelyAborted);
        let records = vec![
            finished_test_record(oldest, 10),
            finished_test_record(middle, 20),
            finished_test_record(newest, 30),
            omitted,
        ];

        let (first, next) = paginate_finished_records(records, 2, 0).expect("read newest page");
        assert_eq!(
            first
                .iter()
                .map(|record| record.swap_id)
                .collect::<Vec<_>>(),
            vec![newest, middle]
        );
        assert_eq!(next, Some(2));

        let (last, next) = paginate_finished_records(
            vec![
                finished_test_record(oldest, 10),
                finished_test_record(middle, 20),
                finished_test_record(newest, 30),
            ],
            2,
            next.expect("older page offset"),
        )
        .expect("read oldest page");
        assert_eq!(
            last.iter().map(|record| record.swap_id).collect::<Vec<_>>(),
            vec![oldest]
        );
        assert_eq!(next, None);
    }

    fn finished_test_record(swap_id: Uuid, micros: i64) -> SwapRecord {
        SwapRecord {
            order: StateOrder::new(micros - 1, ActorId::from([1_u8; 16]))
                .expect("valid first order"),
            last_order: StateOrder::new(micros, ActorId::from([1_u8; 16]))
                .expect("valid last order"),
            peer_id: test_peer(30),
            swap_id,
            states: Vec::new(),
            first_state: State::Bob(swap_machine::bob::BobState::SafelyAborted),
            last_state: State::Bob(swap_machine::bob::BobState::XmrRedeemed {
                tx_lock_id: "0000000000000000000000000000000000000000000000000000000000000000"
                    .parse()
                    .expect("valid transaction id"),
            }),
        }
    }

    async fn assert_a_state_entry_is_one_opaque_json_scalar() {
        let database = AutomergeDatabase::for_contract_test()
            .await
            .expect("create database");
        let swap_id = Uuid::from_u128(103);
        let state = first_state();
        let expected =
            serde_json::to_string(&Swap::from(state.clone())).expect("serialize expected state");
        database
            .insert_state_at(swap_id, state, 42)
            .await
            .expect("insert state");
        let key = SwapDocumentKey::StateEntry {
            swap_id,
            entry_id: StateEntryId::new(42, database.actor.clone()).expect("entry id"),
        };

        database
            .document
            .read(|document| {
                let candidates = document.get_all(ROOT, &key.encode()?)?;
                assert_eq!(candidates.len(), 1);
                let (Value::Scalar(value), _) = &candidates[0] else {
                    panic!("state is an Automerge container");
                };
                let ScalarValue::Str(value) = value.as_ref() else {
                    panic!("state is not an Automerge string");
                };
                assert_eq!(value.as_str(), expected);
                Ok(())
            })
            .expect("inspect state shape");
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn state_union_and_current_order_converge_in_both_merge_orders() {
        let swap_id = Uuid::from_u128(104);
        let left_blob = state_blob(first_state());
        let right_blob = state_blob(last_state());
        let left = raw_state_change(swap_id, 42, 1, &left_blob);
        let right = raw_state_change(swap_id, 42, 2, &right_blob);

        let left_then_right = merge_changes(&left, &right);
        let right_then_left = merge_changes(&right, &left);
        let first = state_records_in(&left_then_right, swap_id).expect("read first merge");
        let second = state_records_in(&right_then_left, swap_id).expect("read second merge");

        assert_eq!(first.values.len(), 2);
        assert_eq!(second.values.len(), 2);
        assert_eq!(first.values.last().expect("current state").blob, right_blob);
        assert_eq!(
            second.values.last().expect("current state").blob,
            right_blob
        );
        assert_eq!(
            first.values.last().expect("current order").order,
            second.values[1].order
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn maker_lww_converges_in_both_merge_orders_and_reports_use() {
        let swap_id = Uuid::from_u128(105);
        let key = SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::MakerPeer,
        };
        let left_peer = test_peer(31).to_string();
        let right_peer = test_peer(32);
        let right_peer_text = right_peer.to_string();
        let left = raw_change(1, |document| {
            put_stamped_raw(document, &key, 42, 1, &left_peer)
        });
        let right = raw_change(2, |document| {
            put_stamped_raw(document, &key, 42, 2, &right_peer_text)
        });

        for merged in [merge_changes(&left, &right), merge_changes(&right, &left)] {
            let scan = peer_scan(&merged, swap_id).expect("resolve maker");
            assert_eq!(scan.values, vec![right_peer]);
            assert_eq!(
                scan.issues,
                vec![StorageIssue {
                    swap_id: Some(swap_id),
                    key_class: StorageKeyClass::MakerPeer,
                    reason: StorageIssueReason::ConcurrentValues,
                    severity: StorageIssueSeverity::Warning,
                }]
            );
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn auto_resume_lww_converges_in_both_merge_orders_and_reports_use() {
        let swap_id = Uuid::from_u128(106);
        let key = SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::AutoResume,
        };
        let left = raw_change(1, |document| put_stamped_raw(document, &key, 42, 1, "true"));
        let right = raw_change(2, |document| {
            put_stamped_raw(document, &key, 42, 2, "false")
        });

        for merged in [merge_changes(&left, &right), merge_changes(&right, &left)] {
            let scan = auto_resume_scan(&merged, swap_id).expect("resolve preference");
            assert_eq!(scan.values, vec![false]);
            assert_eq!(
                scan.issues,
                vec![StorageIssue {
                    swap_id: Some(swap_id),
                    key_class: StorageKeyClass::AutoResume,
                    reason: StorageIssueReason::ConcurrentValues,
                    severity: StorageIssueSeverity::Warning,
                }]
            );
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn cancel_opt_out_survives_reload_and_is_not_auto_resumed_on_startup() {
        let disabled = Uuid::from_u128(107);
        let enabled_by_default = Uuid::from_u128(108);
        let actor = ActorId::from([7_u8; 16]);
        let stamp = WriteStamp::new(42, actor.clone()).expect("create preference stamp");
        let mut document = AutoCommit::new().with_actor(actor);
        put_auto_resume(&mut document, disabled, stamp, false)
            .expect("persist cancellation opt-out");
        let bytes = document.save();
        let reloaded = AutoCommit::load(&bytes).expect("reload the swap document");

        assert_eq!(
            auto_resume_candidates_in(&reloaded, vec![disabled, enabled_by_default])
                .expect("select startup auto-resume candidates"),
            vec![enabled_by_default]
        );
    }

    async fn assert_auto_resume_defaults_on_and_persists_opt_out() {
        let database = AutomergeDatabase::for_contract_test()
            .await
            .expect("create database");
        let swap_id = Uuid::from_u128(109);

        assert!(database
            .auto_resume(swap_id)
            .expect("read the default preference"));
        database
            .set_auto_resume(swap_id, false)
            .await
            .expect("disable automatic resume");
        assert!(!database
            .auto_resume(swap_id)
            .expect("read the disabled preference"));
    }

    async fn assert_differing_write_once_registers_select_no_candidate() {
        let swap_id = Uuid::from_u128(110);
        let address_key = SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::MoneroAddress,
        };
        let proof_key = SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::TransferProof,
        };
        let left = raw_change(1, |document| {
            put_stamped_raw(document, &address_key, 1, 1, ADDRESS_A);
            put_stamped_raw(document, &proof_key, 1, 1, "sensitive-proof-left");
        });
        let right = raw_change(2, |document| {
            put_stamped_raw(document, &address_key, 1, 2, ADDRESS_B);
            put_stamped_raw(document, &proof_key, 1, 2, "sensitive-proof-right");
        });
        let database = database_from_changes(&left, &right).await;

        let address_error = database
            .get_monero_address_pool(swap_id)
            .await
            .expect_err("reject concurrent payout destinations");
        let proof_error = database
            .get_buffered_transfer_proof(swap_id)
            .await
            .expect_err("reject concurrent proofs");
        let rendered = format!("{address_error:#}\n{proof_error:#}");
        assert!(!rendered.contains(ADDRESS_A), "{rendered}");
        assert!(!rendered.contains(ADDRESS_B), "{rendered}");
        assert!(!rendered.contains("sensitive-proof"), "{rendered}");
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn equal_concurrent_write_once_values_are_idempotent() {
        let swap_id = Uuid::from_u128(109);
        let address_key = SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::MoneroAddress,
        };
        let proof_key = SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::TransferProof,
        };
        let left = raw_change(1, |document| {
            put_stamped_raw(document, &address_key, 1, 1, ADDRESS_A);
            put_stamped_raw(document, &proof_key, 1, 1, "identical-proof");
        });
        let right = raw_change(2, |document| {
            put_stamped_raw(document, &address_key, 2, 2, ADDRESS_A);
            put_stamped_raw(document, &proof_key, 2, 2, "identical-proof");
        });

        for merged in [merge_changes(&left, &right), merge_changes(&right, &left)] {
            assert_eq!(
                resolve_write_once(
                    observe_stamped(&merged, &address_key).expect("observe address")
                )
                .expect("resolve equal addresses"),
                Some(ADDRESS_A.to_owned())
            );
            assert_eq!(
                resolve_write_once(observe_stamped(&merged, &proof_key).expect("observe proof"))
                    .expect("resolve equal proofs"),
                Some("identical-proof".to_owned())
            );
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn peer_address_membership_converges_by_union() {
        let peer_id = test_peer(33);
        let left_address: Multiaddr = "/ip4/127.0.0.1/tcp/9002".parse().expect("address");
        let right_address: Multiaddr = "/ip4/127.0.0.1/tcp/9001".parse().expect("address");
        let left_key = SwapDocumentKey::PeerAddress {
            peer_id,
            address: left_address.clone(),
        };
        let right_key = SwapDocumentKey::PeerAddress {
            peer_id,
            address: right_address.clone(),
        };
        let left = raw_change(1, |document| put_membership_raw(document, &left_key));
        let right = raw_change(2, |document| put_membership_raw(document, &right_key));

        for merged in [merge_changes(&left, &right), merge_changes(&right, &left)] {
            let scan = peer_address_scan(&merged, Some(&peer_id)).expect("scan addresses");
            assert!(scan.issues.is_empty());
            let mut addresses = scan
                .values
                .into_iter()
                .map(|(_, address)| address)
                .collect::<Vec<_>>();
            addresses.sort_by_key(ToString::to_string);
            assert_eq!(addresses, vec![right_address.clone(), left_address.clone()]);
        }
    }

    async fn assert_aggregate_reads_quarantine_only_affected_swaps() {
        let swaps = [
            Uuid::from_u128(110),
            Uuid::from_u128(111),
            Uuid::from_u128(112),
            Uuid::from_u128(113),
            Uuid::from_u128(114),
        ];
        let left = isolation_change(1, true, swaps);
        let right = isolation_change(2, false, swaps);

        for database in [
            database_from_changes(&left, &right).await,
            database_from_changes(&right, &left).await,
        ] {
            assert_isolated_aggregates(&database, swaps).await;
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn resumable_protocol_keeps_warnings_ready_and_blocked_issues_redacted() {
        let ready_id = Uuid::from_u128(120);
        let blocked_id = Uuid::from_u128(121);
        let warning = StorageIssue {
            swap_id: Some(ready_id),
            key_class: StorageKeyClass::MakerPeer,
            reason: StorageIssueReason::ConcurrentValues,
            severity: StorageIssueSeverity::Warning,
        };
        let blocked = StorageIssue {
            swap_id: Some(blocked_id),
            key_class: StorageKeyClass::StateEntry,
            reason: StorageIssueReason::ConcurrentValues,
            severity: StorageIssueSeverity::Blocked,
        };
        let entries = resumable_entries(StorageScan {
            values: vec![ReadyResumableSwap {
                swap_id: ready_id.to_string(),
                btc_amount: 42,
                xmr_amount: 84,
                btc_lock_fee: 2,
                cancel_timelock: 20,
                punish_timelock: 40,
                state_name: "started".to_owned(),
                updated_at: "now".to_owned(),
                warnings: Vec::new(),
            }],
            issues: vec![
                warning.clone(),
                warning,
                blocked.clone(),
                blocked,
                StorageIssue {
                    swap_id: None,
                    key_class: StorageKeyClass::DocumentKey,
                    reason: StorageIssueReason::MalformedKey,
                    severity: StorageIssueSeverity::Blocked,
                },
            ],
        })
        .expect("build browser rows");

        assert_eq!(
            entries,
            vec![
                ResumableSwap::Ready(ReadyResumableSwap {
                    swap_id: ready_id.to_string(),
                    btc_amount: 42,
                    xmr_amount: 84,
                    btc_lock_fee: 2,
                    cancel_timelock: 20,
                    punish_timelock: 40,
                    state_name: "started".to_owned(),
                    updated_at: "now".to_owned(),
                    warnings: vec![StorageWarning {
                        key_class: StorageKeyClass::MakerPeer,
                        reason: StorageIssueReason::ConcurrentValues,
                    }],
                }),
                ResumableSwap::Blocked(BlockedResumableSwap {
                    swap_id: None,
                    key_class: StorageKeyClass::DocumentKey,
                    reason: StorageIssueReason::MalformedKey,
                }),
                ResumableSwap::Blocked(BlockedResumableSwap {
                    swap_id: Some(blocked_id.to_string()),
                    key_class: StorageKeyClass::StateEntry,
                    reason: StorageIssueReason::ConcurrentValues,
                }),
            ]
        );
    }

    async fn assert_isolated_aggregates(database: &AutomergeDatabase, swaps: [Uuid; 5]) {
        let scan = database.swap_scan().expect("scan swaps");
        assert_eq!(scan.values.len(), 1);
        assert_eq!(scan.values[0].1, swaps[0]);
        assert!(scan.issues.iter().any(|issue| {
            issue.swap_id == Some(swaps[1])
                && issue.key_class == StorageKeyClass::StateEntry
                && issue.reason == StorageIssueReason::ConcurrentValues
        }));
        assert!(scan.issues.iter().any(|issue| {
            issue.swap_id == Some(swaps[2])
                && issue.key_class == StorageKeyClass::StateEntry
                && issue.reason == StorageIssueReason::InvalidState
        }));
        assert!(scan.issues.iter().any(|issue| {
            issue.swap_id == Some(swaps[3]) && issue.key_class == StorageKeyClass::MoneroAddress
        }));
        assert!(scan.issues.iter().any(|issue| {
            issue.swap_id == Some(swaps[4]) && issue.key_class == StorageKeyClass::TransferProof
        }));
        assert!(scan.issues.iter().any(|issue| {
            issue.swap_id.is_none() && issue.key_class == StorageKeyClass::DocumentKey
        }));

        let all = database.all().await.expect("read healthy swaps");
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].1, swaps[0]);
        let page = database
            .all_paginated(10, 0)
            .await
            .expect("read healthy page");
        assert_eq!(page.len(), 1);
        assert_eq!(page[0].1, swaps[0]);

        assert!(database.get_state(swaps[1]).await.is_err());
        assert!(database.get_state(swaps[2]).await.is_err());
        assert!(database.get_monero_address_pool(swaps[3]).await.is_err());
        assert!(database
            .get_buffered_transfer_proof(swaps[4])
            .await
            .is_err());
    }

    fn isolation_change(actor_byte: u8, left: bool, swaps: [Uuid; 5]) -> Vec<automerge::Change> {
        let peer = test_peer(34).to_string();
        let valid = state_blob(first_state());
        let divergent = if left {
            state_blob(first_state())
        } else {
            state_blob(last_state())
        };
        raw_change(actor_byte, |document| {
            for swap_id in swaps {
                put_stamped_raw(
                    document,
                    &SwapDocumentKey::SwapField {
                        swap_id,
                        field: SwapField::MakerPeer,
                    },
                    1,
                    9,
                    &peer,
                );
            }
            put_string_raw(document, &state_key(swaps[0]), &valid);
            put_string_raw(document, &state_key(swaps[1]), &divergent);
            put_string_raw(document, &state_key(swaps[2]), "sensitive-invalid-state");
            put_string_raw(document, &state_key(swaps[3]), &valid);
            put_string_raw(document, &state_key(swaps[4]), &valid);
            put_stamped_raw(
                document,
                &SwapDocumentKey::SwapField {
                    swap_id: swaps[3],
                    field: SwapField::MoneroAddress,
                },
                1,
                actor_byte,
                if left { ADDRESS_A } else { ADDRESS_B },
            );
            put_stamped_raw(
                document,
                &SwapDocumentKey::SwapField {
                    swap_id: swaps[4],
                    field: SwapField::TransferProof,
                },
                1,
                actor_byte,
                if left {
                    "sensitive-proof-left"
                } else {
                    "sensitive-proof-right"
                },
            );
            if left {
                document
                    .put(ROOT, "malformed-document-key", "sensitive-malformed-value")
                    .expect("put malformed key");
            }
        })
    }

    fn state_key(swap_id: Uuid) -> SwapDocumentKey {
        SwapDocumentKey::StateEntry {
            swap_id,
            entry_id: StateEntryId::new(1, ActorId::from([9_u8; 16])).expect("state entry"),
        }
    }

    fn put_stamped_raw(
        document: &mut AutoCommit,
        key: &SwapDocumentKey,
        micros: i64,
        actor_byte: u8,
        value: &str,
    ) {
        let stamp = WriteStamp::new(micros, ActorId::from([actor_byte; 16])).expect("stamp");
        document
            .put(
                ROOT,
                key.encode().expect("encode key"),
                StampedValue::new(stamp, value.to_owned())
                    .encode()
                    .expect("encode value"),
            )
            .expect("put stamped value");
    }

    fn put_string_raw(document: &mut AutoCommit, key: &SwapDocumentKey, value: &str) {
        document
            .put(ROOT, key.encode().expect("encode key"), value)
            .expect("put string");
    }

    fn put_membership_raw(document: &mut AutoCommit, key: &SwapDocumentKey) {
        document
            .put(ROOT, key.encode().expect("encode key"), true)
            .expect("put membership");
    }

    fn raw_change(
        actor_byte: u8,
        operation: impl FnOnce(&mut AutoCommit),
    ) -> Vec<automerge::Change> {
        let mut document = AutoCommit::new().with_actor(ActorId::from([actor_byte; 16]));
        operation(&mut document);
        document.commit();
        document.get_changes(&[])
    }

    async fn database_from_changes(
        first: &[automerge::Change],
        second: &[automerge::Change],
    ) -> AutomergeDatabase {
        let document = Document::temporary(ActorId::from([99_u8; 16]))
            .await
            .expect("open merged document");
        for change in first.iter().chain(second) {
            document
                .receive(change.raw_bytes().to_vec())
                .await
                .expect("receive forked change");
        }
        AutomergeDatabase::new(document).expect("open merged database")
    }

    fn test_peer(last: u8) -> PeerId {
        let mut secret = [last; 32];
        libp2p::identity::Keypair::ed25519_from_bytes(&mut secret)
            .expect("valid Ed25519 secret key")
            .public()
            .to_peer_id()
    }

    const ADDRESS_A: &str = "44Ato7HveWidJYUAVw5QffEcEtSH1DwzSP3FPPkHxNAS4LX9CqgucphTisH978FLHE34YNEx7FcbBfQLQUU8m3NUC4VqsRa";
    const ADDRESS_B: &str = "53gEuGZUhP9JMEBZoGaFNzhwEgiG7hwQdMCqFxiyiTeFPmkbt1mAoNybEUvYBKHcnrSgxnVWgZsTvRBaHBNXPa8tHiCU51a";

    async fn put_raw_state(
        document: &Document,
        swap_id: Uuid,
        micros: i64,
        actor: ActorId,
        blob: &str,
    ) {
        let key = SwapDocumentKey::StateEntry {
            swap_id,
            entry_id: StateEntryId::new(micros, actor).expect("valid entry id"),
        };
        document
            .change(|document| document.put(ROOT, key.encode()?, blob).map_err(Into::into))
            .await
            .expect("put raw state");
    }

    fn raw_state_change(
        swap_id: Uuid,
        micros: i64,
        actor_byte: u8,
        blob: &str,
    ) -> Vec<automerge::Change> {
        let actor = ActorId::from([actor_byte; 16]);
        let key = SwapDocumentKey::StateEntry {
            swap_id,
            entry_id: StateEntryId::new(micros, actor.clone()).expect("valid entry id"),
        };
        let mut document = AutoCommit::new().with_actor(actor);
        document
            .put(ROOT, key.encode().expect("encode state key"), blob)
            .expect("put state");
        document.commit();
        document.get_changes(&[])
    }

    fn merge_changes(first: &[automerge::Change], second: &[automerge::Change]) -> AutoCommit {
        let mut merged = AutoCommit::new();
        merged
            .apply_changes(first.iter().cloned().chain(second.iter().cloned()))
            .expect("merge states");
        merged
    }

    fn first_state() -> State {
        State::Alice(swap_machine::alice::AliceState::BtcRedeemed)
    }

    fn last_state() -> State {
        State::Alice(swap_machine::alice::AliceState::SafelyAborted)
    }

    fn state_blob(state: State) -> String {
        serde_json::to_string(&Swap::from(state)).expect("serialize state")
    }

    mod browser_tests {
        use super::*;

        #[wasm_bindgen_test::wasm_bindgen_test]
        #[ignore = "requires browser storage fixture"]
        async fn automerge_satisfies_the_database_contract() {
            assert_automerge_satisfies_the_database_contract().await;
        }

        #[wasm_bindgen_test::wasm_bindgen_test]
        #[ignore = "requires browser storage fixture"]
        async fn same_millisecond_appends_receive_distinct_orders() {
            assert_same_millisecond_appends_receive_distinct_orders().await;
        }

        #[wasm_bindgen_test::wasm_bindgen_test]
        #[ignore = "requires browser storage fixture"]
        async fn an_observed_remote_stamp_monotonizes_a_rolled_back_clock() {
            assert_an_observed_remote_stamp_monotonizes_a_rolled_back_clock().await;
        }

        #[wasm_bindgen_test::wasm_bindgen_test]
        #[ignore = "requires browser storage fixture"]
        async fn state_clock_overflow_is_reported_before_mutation() {
            assert_state_clock_overflow_is_reported_before_mutation().await;
        }

        #[wasm_bindgen_test::wasm_bindgen_test]
        #[ignore = "requires browser storage fixture"]
        async fn a_state_entry_is_one_opaque_json_scalar() {
            assert_a_state_entry_is_one_opaque_json_scalar().await;
        }

        #[wasm_bindgen_test::wasm_bindgen_test]
        #[ignore = "requires browser storage fixture"]
        async fn differing_write_once_registers_select_no_candidate() {
            assert_differing_write_once_registers_select_no_candidate().await;
        }

        #[wasm_bindgen_test::wasm_bindgen_test]
        #[ignore = "requires browser storage fixture"]
        async fn auto_resume_defaults_on_and_persists_opt_out() {
            assert_auto_resume_defaults_on_and_persists_opt_out().await;
        }

        #[wasm_bindgen_test::wasm_bindgen_test]
        #[ignore = "requires browser storage fixture"]
        async fn aggregate_reads_quarantine_only_affected_swaps() {
            assert_aggregate_reads_quarantine_only_affected_swaps().await;
        }
    }
}
