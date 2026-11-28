use super::*;

#[wasm_bindgen_test::wasm_bindgen_test]
async fn persisted_database_contract() {
    use moksha_store::log::Record;

    moksha_test_storage::install();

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
            Document::open(name, actor, || Ok(()))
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
        let document = Document::open(name, actor.clone(), || Ok(()))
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
        Document::open(&left_name, left_actor.clone(), || Ok(()))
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
        Document::open(&right_name, right_actor.clone(), || Ok(()))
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
        assert_eq!(
            database
                .auto_resume_candidates(vec![healthy_swap, divergent_swap])
                .expect("select the startup auto-resume candidates"),
            vec![divergent_swap]
        );
        let page = database
            .all_paginated(10, 0)
            .await
            .expect("page the healthy merged swap");
        assert_eq!(page.len(), 1);
        assert_eq!(page[0].1, healthy_swap);
        assert_eq!(page[0].3, current_state);
    }
}
