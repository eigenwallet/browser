mod apollo;
mod conflict_policy;
mod history;
mod resumable;
mod scan;

use self::apollo::{
    after_stored_stamp, apollo_progress_in, apollo_swap_ids, apollo_txid_in, put_apollo_progress,
};
use self::conflict_policy::{
    observe_membership, observe_stamped, resolve_membership, resolve_write_once, StampedValue,
};
use self::history::{paginate_finished_records, past_swap_rows, wallet_transaction_swaps};
use self::resumable::{resumable_entries, resumable_swap_scan};
use self::scan::{
    auto_resume_scan, blocks, fail_blocked_swap, monero_address_scan, peer_address_scan,
    peer_scan, policy_error, report_issues, state_records_in, states_by_swap_in,
    swap_safety_issues, StorageScan,
};
use crate::document_keys::{StateEntryId, StateOrder, SwapDocumentKey, SwapField, WriteStamp};
use crate::SwapDbError;
use anyhow::{bail, Context};
use async_trait::async_trait;
use automerge::transaction::Transactable;
use automerge::{ActorId, AutoCommit, ReadDoc, ROOT};
use js_sys::Date;
use libp2p::{Multiaddr, PeerId};
use moksha_protocol::{
    PastSwapsPage, ResumableSwap, StorageIssueReason, StorageIssueSeverity, SwapStorageIssue,
    WalletTransactionSwap,
};
use moksha_store::document::Document;
use monero_address::MoneroAddress;
use rust_decimal::Decimal;
use send_wrapper::SendWrapper;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Mutex;
use std::time::Duration;
use swap_core::bitcoin::Txid;
use swap_core::monero::{LabeledMoneroAddress, MoneroAddressPool, TransferProof};
use swap_db::Swap;
use swap_machine::alice::AliceState;
use swap_machine::bob::{ApolloProgress, BobState};
use swap_machine::common::{Database, PendingApollo, RecoveredSwap, State};
use uuid::Uuid;
use wasm_bindgen::JsValue;

pub struct AutomergeDatabase {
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

#[derive(Default)]
struct WriterClock {
    greatest_observed: Option<i64>,
    last_allocated: Option<i64>,
}

pub fn validate_backup_document(document: &AutoCommit) -> Result<(), SwapDbError> {
    let issues = storage_issues_in(document)?;
    let valid = issues.iter().all(|issue| {
        issue.severity != StorageIssueSeverity::Blocked
            && issue.reason == StorageIssueReason::ConcurrentValues
    });
    if !valid {
        return Err(SwapDbError::InvalidBackupData(format!("{issues:?}")));
    }
    Ok(())
}

pub fn auto_resume_enabled(document: &Document, swap_id: Uuid) -> Result<bool, SwapDbError> {
    let scan = document.with_document(|doc| auto_resume_scan(doc, swap_id))??;
    resolve_auto_resume(scan, swap_id)
}

pub fn is_resumable(document: &Document, swap_id: Uuid) -> Result<bool, SwapDbError> {
    let scan = document.with_document(|doc| state_records_in(doc, swap_id))??;
    fail_blocked_swap(&scan.issues, swap_id)?;
    report_issues(&scan.issues);
    let (_, state) = current_state(swap_id, &scan.values)?;
    Ok(matches!(state, State::Bob(state) if swap_machine::bob::is_resumable(&state)))
}

pub fn storage_issues(document: &Document) -> Result<Vec<SwapStorageIssue>, SwapDbError> {
    document.with_document(storage_issues_in)?
}

fn storage_issues_in(document: &AutoCommit) -> Result<Vec<SwapStorageIssue>, SwapDbError> {
    let mut swaps = BTreeSet::new();
    for key in document.keys(ROOT) {
        let Ok(key) = SwapDocumentKey::decode(&key) else {
            continue;
        };
        match key {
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
    Ok(issues)
}

impl AutomergeDatabase {
    pub fn new(document: Document) -> Result<Self, SwapDbError> {
        let actor = document.actor()?;
        StateEntryId::new(0, actor.clone())?;
        let greatest_observed = document.with_document(greatest_valid_state_micros)?;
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
    async fn for_contract_test() -> Result<Self, SwapDbError> {
        Self::new(tests::temporary_document(ActorId::from([7_u8; 16])).await?)
    }

    pub(super) fn read<T>(
        &self,
        operation: impl FnOnce(&AutoCommit) -> Result<T, SwapDbError>,
    ) -> Result<T, SwapDbError> {
        self.document.with_document(operation)?
    }

    pub async fn insert_swap_metadata(
        &self,
        swap_id: Uuid,
        peer_id: PeerId,
        monero_redeem_address: MoneroAddress,
    ) -> Result<(), SwapDbError> {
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
            .change_best_effort(|document| {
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
            .await?;
        Ok(())
    }

    fn state_records(&self, swap_id: Uuid) -> Result<Vec<StateRecord>, SwapDbError> {
        let scan = self.read(|document| state_records_in(document, swap_id))?;
        self.observe_states(scan.values.iter().map(|record| record.order.micros()))?;
        fail_blocked_swap(&scan.issues, swap_id)?;
        report_issues(&scan.issues);
        Ok(scan.values)
    }

    fn states_by_swap(&self) -> Result<StorageScan<(Uuid, Vec<StateRecord>)>, SwapDbError> {
        let scan = self.read(states_by_swap_in)?;
        self.observe_states(
            scan.values
                .iter()
                .flat_map(|(_, records)| records)
                .map(|record| record.order.micros()),
        )?;
        Ok(scan)
    }

    fn monero_redeem_address(&self, swap_id: Uuid) -> Result<MoneroAddress, SwapDbError> {
        let key = SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::MoneroAddress,
        };
        let address = self.read(|document| {
            resolve_write_once(observe_stamped(document, &key)?)
                .map_err(|error| policy_error("Monero redeem address", error))?
                .ok_or_else(|| {
                    SwapDbError::InvalidData(format!(
                        "No Monero redeem address is stored for swap {swap_id}"
                    ))
                })
        })?;
        parse_monero_address(&address, swap_id)
    }

    fn apollo_txid(&self, swap_id: Uuid) -> Result<Option<Txid>, SwapDbError> {
        self.read(|document| apollo_txid_in(document, swap_id))
    }

    fn peer(&self, swap_id: Uuid) -> Result<Option<PeerId>, SwapDbError> {
        let scan = self.read(|document| peer_scan(document, swap_id))?;
        fail_blocked_swap(&scan.issues, swap_id)?;
        report_issues(&scan.issues);
        Ok(scan.values.into_iter().next())
    }

    #[cfg(test)]
    fn auto_resume(&self, swap_id: Uuid) -> Result<bool, SwapDbError> {
        auto_resume_enabled(&self.document, swap_id)
    }

    pub async fn set_auto_resume(
        &self,
        swap_id: Uuid,
        auto_resume: bool,
    ) -> Result<(), SwapDbError> {
        let stamp = self.write_stamp()?;
        self.document
            .change_best_effort(|document| {
                put_auto_resume(document, swap_id, stamp, auto_resume).map_err(Into::into)
            })
            .await?;
        Ok(())
    }

    fn auto_resume_candidates(&self, candidates: Vec<Uuid>) -> Result<Vec<Uuid>, SwapDbError> {
        self.read(|document| auto_resume_candidates_in(document, candidates))
    }

    fn swap_scan(&self) -> Result<StorageScan<(PeerId, Uuid, Vec<StateRecord>)>, SwapDbError> {
        let states = self.states_by_swap()?;
        let mut scan = StorageScan {
            values: Vec::new(),
            issues: states.issues,
        };
        for (swap_id, records) in states.values {
            let (peer, safety_issues) = self.read(|document| {
                Ok((
                    peer_scan(document, swap_id)?,
                    swap_safety_issues(document, swap_id)?,
                ))
            })?;
            let peer_id = peer.values.into_iter().next();
            scan.issues.extend(peer.issues);
            scan.issues.extend(safety_issues);
            if scan.issues.iter().any(|issue| blocks(issue, swap_id)) {
                continue;
            }
            let Some(peer_id) = peer_id else {
                continue;
            };
            scan.values.push((peer_id, swap_id, records));
        }
        Ok(scan)
    }

    fn all_swaps(&self) -> Result<Vec<(PeerId, Uuid, State)>, SwapDbError> {
        let scan = self.swap_scan()?;
        report_issues(&scan.issues);
        let mut swaps = Vec::new();
        for (peer_id, swap_id, states) in scan.values {
            let (_, current) = current_state(swap_id, &states)?;
            swaps.push((peer_id, swap_id, current));
        }
        Ok(swaps)
    }

    fn ordered_swap_records(&self) -> Result<Vec<SwapRecord>, SwapDbError> {
        let scan = self.swap_scan()?;
        report_issues(&scan.issues);
        let mut swaps = Vec::new();
        for (peer_id, swap_id, mut states) in scan.values {
            let (last, last_state) = current_state(swap_id, &states)?;
            states.truncate(last + 1);
            let first_state = parse_state(&states[0].blob)?;
            if safely_aborted(&first_state) && safely_aborted(&last_state) {
                continue;
            }
            swaps.push(SwapRecord {
                order: states[0].order.clone(),
                last_order: states[last].order.clone(),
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

    fn past_swaps_page(&self, limit: u32, offset: u32) -> Result<PastSwapsPage, SwapDbError> {
        let (finished, next_offset) =
            paginate_finished_records(self.ordered_swap_records()?, limit, offset)?;
        let swaps = past_swap_rows(
            finished,
            |id| self.monero_redeem_address(id),
            |id| self.apollo_txid(id),
        );

        Ok(PastSwapsPage {
            swaps,
            offset,
            next_offset,
        })
    }

    fn write_stamp(&self) -> Result<WriteStamp, SwapDbError> {
        WriteStamp::new(current_micros(), self.actor.clone())
    }

    fn allocate_state_entry(&self, now_micros: i64) -> Result<StateEntryId, SwapDbError> {
        if now_micros < 0 {
            return Err(SwapDbError::InvalidData(
                "The state clock is before the Unix epoch".to_owned(),
            ));
        }
        let clock = self
            .clock
            .lock()
            .map_err(|_| SwapDbError::StateClockPoisoned)?;
        let observed_next = clock
            .greatest_observed
            .map(|micros| {
                micros.checked_add(1).ok_or_else(|| {
                    SwapDbError::InvalidData(
                        "The observed state timestamp range is exhausted".to_owned(),
                    )
                })
            })
            .transpose()?;
        let local_next = clock
            .last_allocated
            .map(|micros| {
                micros.checked_add(1).ok_or_else(|| {
                    SwapDbError::InvalidData(
                        "The local state timestamp range is exhausted".to_owned(),
                    )
                })
            })
            .transpose()?;
        let micros = [Some(now_micros), observed_next, local_next]
            .into_iter()
            .flatten()
            .max()
            .ok_or_else(|| {
                SwapDbError::InvalidData("No state timestamp candidate was available".to_owned())
            })?;
        StateEntryId::new(micros, self.actor.clone())
    }

    fn mark_state_allocated(&self, entry_id: &StateEntryId) -> Result<(), SwapDbError> {
        let mut clock = self
            .clock
            .lock()
            .map_err(|_| SwapDbError::StateClockPoisoned)?;
        clock.last_allocated = Some(entry_id.order().micros());
        Ok(())
    }

    fn observe_states(&self, micros: impl Iterator<Item = i64>) -> Result<(), SwapDbError> {
        let Some(greatest) = micros.max() else {
            return Ok(());
        };
        let mut clock = self
            .clock
            .lock()
            .map_err(|_| SwapDbError::StateClockPoisoned)?;
        clock.greatest_observed = Some(
            clock
                .greatest_observed
                .map_or(greatest, |observed| observed.max(greatest)),
        );
        Ok(())
    }

    async fn insert_state_at(
        &self,
        swap_id: Uuid,
        state: State,
        now_micros: i64,
    ) -> Result<(), SwapDbError> {
        let blob = serde_json::to_string(&Swap::from(state))?;
        self.document
            .change_best_effort(|document| {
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
                self.mark_state_allocated(&entry_id).map_err(Into::into)
            })
            .await?;
        Ok(())
    }
}

impl AutomergeDatabase {
    pub fn resumable_swaps(&self) -> Result<Vec<ResumableSwap>, SwapDbError> {
        let scan = resumable_swap_scan(self)?;
        report_issues(&scan.issues);
        resumable_entries(scan)
    }

    pub fn past_swaps(&self, limit: u32, offset: u32) -> Result<PastSwapsPage, SwapDbError> {
        self.past_swaps_page(limit, offset)
    }

    pub fn swaps_by_bitcoin_txid(
        &self,
    ) -> Result<HashMap<String, WalletTransactionSwap>, SwapDbError> {
        let records = self.ordered_swap_records()?;
        wallet_transaction_swaps(
            records,
            |id| self.monero_redeem_address(id),
            |id| self.apollo_txid(id),
        )
    }

    pub async fn auto_resumable_swap_ids(&self) -> Result<Vec<Uuid>, SwapDbError> {
        let swaps = self.all_swaps()?;
        let candidates = swaps.into_iter().filter_map(|(_, swap_id, state)| {
            let State::Bob(state) = state else {
                return None;
            };
            swap_machine::bob::is_resumable(&state).then_some(swap_id)
        });

        self.auto_resume_candidates(candidates.collect())
    }
}

#[async_trait]
impl Database for AutomergeDatabase {
    async fn insert_peer_id(&self, swap_id: Uuid, peer_id: PeerId) -> anyhow::Result<()> {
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
            .await?;
            Ok(())
        })
        .await
    }

    async fn get_peer_id(&self, swap_id: Uuid) -> anyhow::Result<PeerId> {
        self.peer(swap_id)?
            .with_context(|| format!("No peer id in the database for swap {swap_id}"))
    }

    async fn insert_monero_address_pool(
        &self,
        swap_id: Uuid,
        address_pool: MoneroAddressPool,
    ) -> anyhow::Result<()> {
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
            .await?;
            Ok(())
        })
        .await
    }

    async fn get_monero_address_pool(&self, swap_id: Uuid) -> anyhow::Result<MoneroAddressPool> {
        Ok(single_address_pool(self.monero_redeem_address(swap_id)?)?)
    }

    async fn get_monero_addresses(&self) -> anyhow::Result<Vec<MoneroAddress>> {
        let scan = self.read(monero_address_scan)?;
        report_issues(&scan.issues);
        let mut unique = BTreeMap::new();
        for address in scan.values {
            unique.insert(address.to_string(), address);
        }
        Ok(unique.into_values().collect())
    }

    async fn insert_address(&self, peer_id: PeerId, address: Multiaddr) -> anyhow::Result<()> {
        SendWrapper::new(async {
            insert_set_member(
                &self.document,
                SwapDocumentKey::PeerAddress { peer_id, address },
            )
            .await?;
            Ok(())
        })
        .await
    }

    async fn get_addresses(&self, peer_id: PeerId) -> anyhow::Result<Vec<Multiaddr>> {
        let scan = self.read(|document| peer_address_scan(document, Some(&peer_id)))?;
        report_issues(&scan.issues);
        let mut addresses = scan
            .values
            .into_iter()
            .map(|(_, address)| address)
            .collect::<Vec<_>>();
        addresses.sort_by_key(ToString::to_string);
        Ok(addresses)
    }

    async fn get_all_peer_addresses(&self) -> anyhow::Result<Vec<(PeerId, Vec<Multiaddr>)>> {
        let scan = self.read(|document| peer_address_scan(document, None))?;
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

    async fn get_swap_start_date(&self, swap_id: Uuid) -> anyhow::Result<String> {
        let records = self.state_records(swap_id)?;
        let first = records
            .first()
            .with_context(|| format!("No state in database for swap: {swap_id}"))?;
        Ok(format_state_time(first.order.micros()))
    }

    async fn insert_latest_state(&self, swap_id: Uuid, state: State) -> anyhow::Result<()> {
        SendWrapper::new(async {
            self.insert_state_at(swap_id, state, current_micros())
                .await?;
            Ok(())
        })
        .await
    }

    async fn get_state(&self, swap_id: Uuid) -> anyhow::Result<State> {
        let records = self.state_records(swap_id)?;
        Ok(current_state(swap_id, &records)?.1)
    }

    async fn get_current_and_starting_state(
        &self,
        swap_id: Uuid,
    ) -> anyhow::Result<(State, State)> {
        let records = self.state_records(swap_id)?;
        let (_, current) = current_state(swap_id, &records)?;
        let starting = parse_state(&records[0].blob)?;
        anyhow::ensure!(
            std::mem::discriminant(&current) == std::mem::discriminant(&starting),
            "Current and starting states have mismatched roles"
        );
        Ok((current, starting))
    }

    async fn get_states(&self, swap_id: Uuid) -> anyhow::Result<Vec<State>> {
        self.state_records(swap_id)?
            .iter()
            .map(|record| parse_state(&record.blob).map_err(Into::into))
            .collect()
    }

    async fn all(&self) -> anyhow::Result<Vec<(PeerId, Uuid, State)>> {
        Ok(self.all_swaps()?)
    }

    async fn all_paginated(
        &self,
        limit: u32,
        offset: u32,
    ) -> anyhow::Result<Vec<(PeerId, Uuid, State, State)>> {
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
    ) -> anyhow::Result<()> {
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
            .await?;
            Ok(())
        })
        .await
    }

    async fn get_buffered_transfer_proof(
        &self,
        swap_id: Uuid,
    ) -> anyhow::Result<Option<TransferProof>> {
        let key = SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::TransferProof,
        };
        let proof = self.read(|document| {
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

    async fn has_swap(&self, swap_id: Uuid) -> anyhow::Result<bool> {
        Ok(!self.state_records(swap_id)?.is_empty())
    }

    async fn insert_recovered_swap(&self, recovered: RecoveredSwap) -> anyhow::Result<bool> {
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
            let now_micros = current_micros();
            let inserted = self
                .document
                .change_best_effort(|document| {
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
                .await?;
            Ok(inserted)
        })
        .await
    }

    async fn get_apollo_progress(&self, swap_id: Uuid) -> anyhow::Result<Option<ApolloProgress>> {
        Ok(self.read(|document| apollo_progress_in(document, swap_id))?)
    }

    async fn insert_apollo_if_absent(
        &self,
        swap_id: Uuid,
        progress: ApolloProgress,
    ) -> anyhow::Result<bool> {
        SendWrapper::new(async {
            let stamp = self.write_stamp()?;
            let inserted = self
                .document
                .change_best_effort(|document| {
                    if apollo_progress_in(document, swap_id)?.is_some() {
                        return Ok(false);
                    }
                    put_apollo_progress(document, swap_id, stamp, &progress)?;
                    Ok(true)
                })
                .await?;
            Ok(inserted)
        })
        .await
    }

    async fn append_apollo_progress(
        &self,
        swap_id: Uuid,
        progress: ApolloProgress,
    ) -> anyhow::Result<()> {
        SendWrapper::new(async {
            let stamp = self.write_stamp()?;
            self.document
                .change_best_effort(|document| {
                    let stamp = after_stored_stamp(document, swap_id, stamp, &self.actor)?;
                    put_apollo_progress(document, swap_id, stamp, &progress).map_err(Into::into)
                })
                .await?;
            Ok(())
        })
        .await
    }

    async fn pending_apollo_progress(&self) -> anyhow::Result<PendingApollo> {
        Ok(self.document.with_document(|document| {
            let mut pending = PendingApollo::default();
            for swap_id in apollo_swap_ids(document) {
                match apollo_progress_in(document, swap_id) {
                    Ok(Some(progress)) if !progress.is_complete() => {
                        pending.ready.push((swap_id, progress));
                    }
                    Ok(_) => {}
                    Err(error) => pending.corrupt.push((swap_id.to_string(), error.into())),
                }
            }
            pending
        })?)
    }

    async fn get_alice_swaps_with_pending_tx_lock(
        &self,
        _updated_since: i64,
    ) -> anyhow::Result<Vec<(Uuid, State)>> {
        bail!("The browser database stores no maker swaps")
    }

    async fn insert_new_swap(
        &self,
        _swap_id: Uuid,
        _peer_id: PeerId,
        _state: State,
        _timeout: Duration,
    ) -> anyhow::Result<()> {
        bail!("The browser database stores no maker swaps")
    }
}

async fn insert_once(
    document: &Document,
    key: SwapDocumentKey,
    value: String,
    field: &str,
    stamp: WriteStamp,
) -> Result<(), SwapDbError> {
    document
        .change_best_effort(|document| {
            if !ensure_insertable(document, &key, &value, field)? {
                return Ok(());
            }
            let stored = StampedValue::new(stamp, value).encode()?;
            document
                .put(ROOT, key.encode()?, stored)
                .map_err(Into::into)
        })
        .await?;
    Ok(())
}

async fn insert_set_member(document: &Document, key: SwapDocumentKey) -> Result<(), SwapDbError> {
    document
        .change_best_effort(|document| {
            if address_present(document, &key)? {
                return Ok(());
            }
            document.put(ROOT, key.encode()?, true).map_err(Into::into)
        })
        .await?;
    Ok(())
}

fn ensure_insertable(
    document: &AutoCommit,
    key: &SwapDocumentKey,
    value: &str,
    field: &str,
) -> Result<bool, SwapDbError> {
    let stored = resolve_write_once(observe_stamped(document, key)?)
        .map_err(|error| policy_error(field, error))?;
    let Some(stored) = stored else {
        return Ok(true);
    };
    if stored != value {
        return Err(SwapDbError::InvalidData(format!(
            "A different {field} is already stored at {}",
            key.encode()?
        )));
    }
    Ok(false)
}

fn address_present(document: &AutoCommit, key: &SwapDocumentKey) -> Result<bool, SwapDbError> {
    resolve_membership(observe_membership(document, key)?)
        .map_err(|error| policy_error("peer address", error))
}

fn put_auto_resume(
    document: &mut AutoCommit,
    swap_id: Uuid,
    stamp: WriteStamp,
    auto_resume: bool,
) -> Result<(), SwapDbError> {
    let key = SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::AutoResume,
    };
    let stored = StampedValue::new(stamp, auto_resume.to_string()).encode()?;
    document.put(ROOT, key.encode()?, stored)?;
    Ok(())
}

fn resolve_auto_resume(scan: StorageScan<bool>, swap_id: Uuid) -> Result<bool, SwapDbError> {
    report_issues(&scan.issues);

    if let Some(preference) = scan.values.into_iter().next() {
        return Ok(preference);
    }
    if scan.issues.is_empty() {
        return Ok(true);
    }

    Err(SwapDbError::InvalidData(format!(
        "The auto-resume preference for swap {swap_id} is invalid"
    )))
}

fn auto_resume_candidates_in(
    document: &AutoCommit,
    candidates: Vec<Uuid>,
) -> Result<Vec<Uuid>, SwapDbError> {
    let mut selected = Vec::new();
    for swap_id in candidates {
        let preference = resolve_auto_resume(auto_resume_scan(document, swap_id)?, swap_id)?;
        if preference {
            selected.push(swap_id);
        }
    }
    Ok(selected)
}

fn greatest_valid_state_micros(document: &AutoCommit) -> Option<i64> {
    document
        .keys(ROOT)
        .filter_map(|encoded_key| {
            let Ok(SwapDocumentKey::StateEntry { entry_id, .. }) =
                SwapDocumentKey::decode(&encoded_key)
            else {
                return None;
            };
            Some(entry_id.order().micros())
        })
        .max()
}

fn single_redeem_address(
    address_pool: MoneroAddressPool,
    swap_id: Uuid,
) -> Result<MoneroAddress, SwapDbError> {
    let mut addresses = address_pool.iter();
    let first = addresses.next().ok_or_else(|| {
        SwapDbError::InvalidData(format!(
            "The Monero address pool of swap {swap_id} is empty"
        ))
    })?;
    if addresses.next().is_some() {
        return Err(SwapDbError::InvalidData(format!(
            "The browser database cannot store multiple Monero addresses for swap {swap_id}"
        )));
    }
    first.address().ok_or_else(|| {
        SwapDbError::InvalidData(format!(
            "The Monero address of swap {swap_id} is not concrete"
        ))
    })
}

pub(crate) fn single_address_pool(address: MoneroAddress) -> Result<MoneroAddressPool, SwapDbError> {
    let labeled = LabeledMoneroAddress::with_address(address, Decimal::ONE, String::new())
        .map_err(|error| SwapDbError::InvalidData(error.to_string()))?;
    Ok(MoneroAddressPool::new(vec![labeled]))
}

fn parse_monero_address(address: &str, swap_id: Uuid) -> Result<MoneroAddress, SwapDbError> {
    MoneroAddress::from_str_with_unchecked_network(address).map_err(|error| {
        SwapDbError::InvalidData(format!(
            "Invalid Monero address stored for swap {swap_id}: {error}"
        ))
    })
}

fn current_state(swap_id: Uuid, records: &[StateRecord]) -> Result<(usize, State), SwapDbError> {
    let (last, earlier) = records.split_last().ok_or_else(|| {
        SwapDbError::InvalidData(format!("No state in database for swap: {swap_id}"))
    })?;
    let mut later = vec![parse_state(&last.blob)?];
    for (index, record) in earlier.iter().enumerate().rev() {
        if !later.last().is_some_and(can_be_replayed) {
            break;
        }
        let state = parse_state(&record.blob)?;
        if later.iter().all(|replay| completes(&state, replay)) {
            return Ok((index, state));
        }
        later.push(state);
    }
    Ok((earlier.len(), later.swap_remove(0)))
}

fn can_be_replayed(state: &State) -> bool {
    matches!(
        state,
        State::Bob(
            BobState::BtcLocked { .. }
                | BobState::BtcRefundPublished(_)
                | BobState::BtcEarlyRefundPublished(_)
                | BobState::BtcReclaimPublished(_)
                | BobState::BtcMercyPublished(_)
                | BobState::XmrRedeemPublished { .. }
        )
    )
}

fn completes(state: &State, replay: &State) -> bool {
    use BobState::*;

    let (State::Bob(state), State::Bob(replay)) = (state, replay) else {
        return false;
    };
    match (replay, state) {
        (BtcLocked { state3, .. }, XmrRedeemed { tx_lock_id }) => {
            state3.tx_lock.txid() == *tx_lock_id
        }
        (XmrRedeemPublished { state, .. }, XmrRedeemed { tx_lock_id }) => {
            state.tx_lock_id() == *tx_lock_id
        }
        (
            BtcLocked { state3, .. },
            BtcRefunded(s) | BtcEarlyRefunded(s) | BtcReclaimConfirmed(s) | BtcMercyConfirmed(s),
        ) => state3.tx_lock.txid() == s.tx_lock.txid(),
        (BtcRefundPublished(a), BtcRefunded(b))
        | (BtcEarlyRefundPublished(a), BtcEarlyRefunded(b))
        | (BtcReclaimPublished(a), BtcReclaimConfirmed(b))
        | (BtcMercyPublished(a), BtcMercyConfirmed(b)) => a == b,
        _ => false,
    }
}

fn parse_state(state: &str) -> Result<State, SwapDbError> {
    let swap: Swap = serde_json::from_str(state)?;
    Ok(swap.into())
}

fn safely_aborted(state: &State) -> bool {
    matches!(state, State::Alice(AliceState::SafelyAborted))
}

fn current_micros() -> i64 {
    moksha_time::now_micros()
}

fn format_state_time(id: i64) -> String {
    let date = Date::new(&JsValue::from_f64(id as f64 / 1_000.0));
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

#[cfg(test)]
mod browser_tests_contract;

#[cfg(test)]
mod tests;
