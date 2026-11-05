use libp2p::{Multiaddr, PeerId};
use monero_oxide_ext::PrivateKey;
use swap_core::monero::{MoneroAddressPool, TransferProof, TxHash};
use swap_machine::{
    alice::AliceState,
    bob::{ApolloProgress, BobState},
    common::{Database, RecoveredSwap, State},
};
use uuid::Uuid;

const ADDRESS_A: &str = "44Ato7HveWidJYUAVw5QffEcEtSH1DwzSP3FPPkHxNAS4LX9CqgucphTisH978FLHE34YNEx7FcbBfQLQUU8m3NUC4VqsRa";
const ADDRESS_B: &str = "53gEuGZUhP9JMEBZoGaFNzhwEgiG7hwQdMCqFxiyiTeFPmkbt1mAoNybEUvYBKHcnrSgxnVWgZsTvRBaHBNXPa8tHiCU51a";

#[derive(Clone, Copy)]
#[allow(dead_code)]
pub(crate) enum InsertOnceExpectation {
    Replaces,
    Rejects,
}

pub(crate) async fn assert_database_contract(
    database: &(impl Database + Sync + ?Sized),
    writes: InsertOnceExpectation,
) {
    absent_values(database).await;
    peers_and_swap_presence(database, writes).await;
    monero_addresses(database, writes).await;
    peer_addresses(database).await;
    state_log_and_queries(database).await;
    transfer_proofs(database, writes).await;
    apollo_progress(database).await;
    recovered_swaps(database).await;
}

fn apollo_transaction(seed: u8) -> bitcoin::Transaction {
    bitcoin::Transaction {
        version: bitcoin::transaction::Version::TWO,
        lock_time: bitcoin::absolute::LockTime::ZERO,
        input: vec![bitcoin::TxIn {
            previous_output: bitcoin::OutPoint {
                txid: bitcoin::Txid::from_raw_hash(bitcoin::hashes::Hash::from_byte_array(
                    [seed; 32],
                )),
                vout: 1,
            },
            script_sig: bitcoin::ScriptBuf::new(),
            sequence: bitcoin::Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: bitcoin::Witness::new(),
        }],
        output: vec![],
    }
}

async fn apollo_progress(database: &(impl Database + Sync + ?Sized)) {
    let swap = uuid(40);
    let other = uuid(41);
    let tx = apollo_transaction(40);
    let other_tx = apollo_transaction(41);

    assert_eq!(
        database
            .get_apollo_progress(swap)
            .await
            .expect("read progress"),
        None
    );
    assert!(database
        .pending_apollo_progress()
        .await
        .expect("list pending")
        .ready
        .is_empty());

    assert!(database
        .insert_apollo_if_absent(swap, ApolloProgress::Constructed(tx.clone()))
        .await
        .expect("first insert"));
    assert!(!database
        .insert_apollo_if_absent(swap, ApolloProgress::Published(tx.clone()))
        .await
        .expect("second insert"));
    assert_eq!(
        database
            .get_apollo_progress(swap)
            .await
            .expect("read progress"),
        Some(ApolloProgress::Constructed(tx.clone()))
    );

    database
        .append_apollo_progress(swap, ApolloProgress::Published(tx.clone()))
        .await
        .expect("append published");
    database
        .insert_apollo_if_absent(other, ApolloProgress::Constructed(other_tx.clone()))
        .await
        .expect("insert other");
    let pending = database
        .pending_apollo_progress()
        .await
        .expect("list pending");
    let mut ready = pending.ready;
    ready.sort_by_key(|(swap_id, _)| *swap_id);
    assert_eq!(
        ready,
        vec![
            (swap, ApolloProgress::Published(tx.clone())),
            (other, ApolloProgress::Constructed(other_tx)),
        ]
    );
    assert!(pending.corrupt.is_empty());

    database
        .append_apollo_progress(swap, ApolloProgress::Confirmed(tx.clone()))
        .await
        .expect("append confirmed");
    assert_eq!(
        database
            .get_apollo_progress(swap)
            .await
            .expect("read progress"),
        Some(ApolloProgress::Confirmed(tx))
    );
    let pending = database
        .pending_apollo_progress()
        .await
        .expect("list pending");
    assert_eq!(pending.ready.len(), 1);
    assert_eq!(pending.ready[0].0, other);
}

async fn recovered_swaps(database: &(impl Database + Sync + ?Sized)) {
    let swap = uuid(42);
    let maker = peer(42);
    let tx = apollo_transaction(42);
    let recovered = || RecoveredSwap {
        swap_id: swap,
        alice_peer_id: maker,
        monero_receive_pool: MoneroAddressPool::from(monero_address(ADDRESS_A)),
        state: BobState::SafelyAborted,
        apollo: ApolloProgress::Published(tx.clone()),
    };

    assert!(database
        .insert_recovered_swap(recovered())
        .await
        .expect("insert recovered swap"));
    assert!(!database
        .insert_recovered_swap(recovered())
        .await
        .expect("insert recovered swap again"));
    assert!(database.has_swap(swap).await.expect("has swap"));
    assert_eq!(database.get_peer_id(swap).await.expect("peer"), maker);
    assert_eq!(
        database.get_state(swap).await.expect("state"),
        State::Bob(BobState::SafelyAborted)
    );
    assert_eq!(
        database.get_apollo_progress(swap).await.expect("progress"),
        Some(ApolloProgress::Published(tx))
    );
}

async fn absent_values(database: &(impl Database + Sync + ?Sized)) {
    let missing = uuid(1);

    assert!(database.get_peer_id(missing).await.is_err());
    assert!(database.get_monero_address_pool(missing).await.is_err());
    assert_eq!(
        database
            .get_buffered_transfer_proof(missing)
            .await
            .expect("read an absent proof"),
        None
    );
    assert!(!database
        .has_swap(missing)
        .await
        .expect("look up a missing swap"));
    assert!(database.get_swap_start_date(missing).await.is_err());
    assert!(database.get_state(missing).await.is_err());
    assert!(database
        .get_states(missing)
        .await
        .expect("read no states")
        .is_empty());
    assert!(database
        .get_current_and_starting_state(missing)
        .await
        .is_err());
}

async fn peers_and_swap_presence(
    database: &(impl Database + Sync + ?Sized),
    writes: InsertOnceExpectation,
) {
    let swap = uuid(2);
    let first = peer(1);
    let second = peer(2);

    database
        .insert_peer_id(swap, first)
        .await
        .expect("insert a peer id");
    database
        .insert_peer_id(swap, first)
        .await
        .expect("repeat an equal peer id");
    assert!(!database
        .has_swap(swap)
        .await
        .expect("look up metadata-only swap"));

    let outcome = database.insert_peer_id(swap, second).await;
    assert_insert_once(outcome, writes, "peer id");
    let expected = if matches!(writes, InsertOnceExpectation::Replaces) {
        second
    } else {
        first
    };
    assert_eq!(
        database.get_peer_id(swap).await.expect("read peer id"),
        expected
    );

    if matches!(writes, InsertOnceExpectation::Rejects) {
        let later_swap = uuid(200);
        let later_proof = transfer_proof("after-rejection", 200);
        database
            .insert_buffered_transfer_proof(later_swap, later_proof.clone())
            .await
            .expect("write after rejecting a known replacement");
        assert_eq!(
            database
                .get_buffered_transfer_proof(later_swap)
                .await
                .expect("read the later write"),
            Some(later_proof)
        );
    }
}

async fn monero_addresses(
    database: &(impl Database + Sync + ?Sized),
    writes: InsertOnceExpectation,
) {
    let first_swap = uuid(3);
    let second_swap = uuid(4);
    let first = monero_address(ADDRESS_A);
    let second = monero_address(ADDRESS_B);

    database
        .insert_monero_address_pool(first_swap, first.into())
        .await
        .expect("insert a Monero address");
    database
        .insert_monero_address_pool(first_swap, first.into())
        .await
        .expect("repeat an equal Monero address");
    let outcome = database
        .insert_monero_address_pool(first_swap, second.into())
        .await;
    assert_insert_once(outcome, writes, "Monero address");
    database
        .insert_monero_address_pool(second_swap, first.into())
        .await
        .expect("insert a duplicate address for another swap");

    let expected = if matches!(writes, InsertOnceExpectation::Replaces) {
        second
    } else {
        first
    };
    assert_eq!(
        database
            .get_monero_address_pool(first_swap)
            .await
            .expect("read Monero address"),
        crate::database::single_address_pool(expected).expect("build the expected pool")
    );

    let mut expected_all = vec![first, expected];
    expected_all.sort_by_key(ToString::to_string);
    expected_all.dedup();
    assert_eq!(
        database
            .get_monero_addresses()
            .await
            .expect("read all Monero addresses"),
        expected_all
    );

    let multiple = MoneroAddressPool::new(vec![
        first
            .into_iter()
            .next()
            .expect("one labeled address")
            .clone(),
        second
            .into_iter()
            .next()
            .expect("one labeled address")
            .clone(),
    ]);
    assert!(database
        .insert_monero_address_pool(uuid(5), multiple)
        .await
        .is_err());
}

async fn peer_addresses(database: &(impl Database + Sync + ?Sized)) {
    let first_peer = peer(3);
    let second_peer = peer(4);
    let first: Multiaddr = "/ip4/127.0.0.1/tcp/9002".parse().expect("valid multiaddr");
    let second: Multiaddr = "/ip4/127.0.0.1/tcp/9001".parse().expect("valid multiaddr");

    database
        .insert_address(first_peer, first.clone())
        .await
        .expect("insert address");
    database
        .insert_address(first_peer, second.clone())
        .await
        .expect("insert address");
    database
        .insert_address(first_peer, first.clone())
        .await
        .expect("deduplicate address");
    database
        .insert_address(second_peer, second.clone())
        .await
        .expect("insert address");

    assert_eq!(
        database
            .get_addresses(first_peer)
            .await
            .expect("read peer addresses"),
        vec![second.clone(), first.clone()]
    );
    assert!(database
        .get_addresses(peer(5))
        .await
        .expect("read absent addresses")
        .is_empty());
    let mut expected = vec![
        (first_peer, vec![second.clone(), first]),
        (second_peer, vec![second]),
    ];
    expected.sort_by_key(|(peer, _)| peer.to_string());
    assert_eq!(
        database
            .get_all_peer_addresses()
            .await
            .expect("read every peer address"),
        expected
    );
}

async fn state_log_and_queries(database: &(impl Database + Sync + ?Sized)) {
    let first_swap = uuid(10);
    let second_swap = uuid(11);
    let no_peer = uuid(12);
    let filtered = uuid(13);
    let first_peer = peer(10);
    let second_peer = peer(11);
    let first = State::Alice(AliceState::BtcRedeemed);
    let last = State::Alice(AliceState::SafelyAborted);
    let bob = State::Bob(BobState::SafelyAborted);

    database
        .insert_peer_id(first_swap, first_peer)
        .await
        .expect("insert peer");
    database
        .insert_peer_id(second_swap, second_peer)
        .await
        .expect("insert peer");
    database
        .insert_peer_id(filtered, peer(13))
        .await
        .expect("insert peer");
    database
        .insert_latest_state(first_swap, first.clone())
        .await
        .expect("insert first state");
    let start = database
        .get_swap_start_date(first_swap)
        .await
        .expect("read start date");
    assert!(!start.is_empty());
    database
        .insert_latest_state(first_swap, last.clone())
        .await
        .expect("insert last state");
    assert_eq!(
        database
            .get_swap_start_date(first_swap)
            .await
            .expect("re-read start date"),
        start
    );
    database
        .insert_latest_state(second_swap, bob.clone())
        .await
        .expect("insert Bob state");
    database
        .insert_latest_state(no_peer, first.clone())
        .await
        .expect("insert peerless state");
    database
        .insert_latest_state(filtered, last.clone())
        .await
        .expect("insert filtered state");

    assert!(database
        .has_swap(first_swap)
        .await
        .expect("look up swap with states"));
    assert_eq!(
        database
            .get_state(first_swap)
            .await
            .expect("read latest state"),
        last
    );
    assert_eq!(
        database
            .get_states(first_swap)
            .await
            .expect("read state log"),
        vec![first.clone(), State::Alice(AliceState::SafelyAborted)]
    );
    assert_eq!(
        database
            .get_current_and_starting_state(first_swap)
            .await
            .expect("read endpoints"),
        (State::Alice(AliceState::SafelyAborted), first.clone())
    );

    let all = database.all().await.expect("read all swaps");
    assert_eq!(all.len(), 3);
    assert!(all.iter().all(|(_, swap, _)| *swap != no_peer));
    assert!(all.windows(2).all(|pair| pair[0].1 < pair[1].1));

    let page = database
        .all_paginated(10, 0)
        .await
        .expect("read paginated swaps");
    assert_eq!(page.len(), 2);
    assert_eq!(
        page[0],
        (
            first_peer,
            first_swap,
            first,
            State::Alice(AliceState::SafelyAborted)
        )
    );
    assert_eq!(page[1], (second_peer, second_swap, bob.clone(), bob));
    assert_eq!(
        database
            .all_paginated(1, 1)
            .await
            .expect("read second page"),
        vec![page[1].clone()]
    );
}

async fn transfer_proofs(
    database: &(impl Database + Sync + ?Sized),
    writes: InsertOnceExpectation,
) {
    let swap = uuid(20);
    let first = transfer_proof("first", 1);
    let second = transfer_proof("second", 2);

    database
        .insert_buffered_transfer_proof(swap, first.clone())
        .await
        .expect("insert proof");
    database
        .insert_buffered_transfer_proof(swap, first.clone())
        .await
        .expect("repeat equal proof");
    let outcome = database
        .insert_buffered_transfer_proof(swap, second.clone())
        .await;
    assert_insert_once(outcome, writes, "transfer proof");
    let expected = if matches!(writes, InsertOnceExpectation::Replaces) {
        second
    } else {
        first
    };
    assert_eq!(
        database
            .get_buffered_transfer_proof(swap)
            .await
            .expect("read proof"),
        Some(expected)
    );
}

fn assert_insert_once(result: anyhow::Result<()>, expectation: InsertOnceExpectation, field: &str) {
    match expectation {
        InsertOnceExpectation::Replaces => result.expect("SQLite should replace the value"),
        InsertOnceExpectation::Rejects => assert!(result.is_err(), "Automerge replaced {field}"),
    }
}

fn uuid(last: u128) -> Uuid {
    Uuid::from_u128(last)
}

fn peer(last: u8) -> PeerId {
    let mut secret = [last; 32];
    libp2p::identity::Keypair::ed25519_from_bytes(&mut secret)
        .expect("valid Ed25519 secret key")
        .public()
        .to_peer_id()
}

fn monero_address(value: &str) -> monero_address::MoneroAddress {
    monero_address::MoneroAddress::from_str_with_unchecked_network(value)
        .expect("valid Monero address")
}

fn transfer_proof(name: &str, scalar: u64) -> TransferProof {
    use monero_oxide_wallet::ed25519::Scalar;

    TransferProof::new(
        TxHash(name.to_owned()),
        PrivateKey::from_scalar(Scalar::from(scalar.into())),
    )
}

trait OneAddress {
    fn into_iter(self) -> std::vec::IntoIter<swap_core::monero::LabeledMoneroAddress>;
}

impl OneAddress for monero_address::MoneroAddress {
    fn into_iter(self) -> std::vec::IntoIter<swap_core::monero::LabeledMoneroAddress> {
        let pool = MoneroAddressPool::from(self);
        pool.iter().cloned().collect::<Vec<_>>().into_iter()
    }
}
