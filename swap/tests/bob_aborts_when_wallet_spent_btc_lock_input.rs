pub mod harness;

use harness::SlowCancelConfig;
use harness::bob;
use swap::asb::FixedRate;
use swap::protocol::alice;
use swap::protocol::alice::AliceState;
use swap::protocol::bob::BobState;

#[tokio::test]
async fn given_bob_wallet_spent_a_lock_input_then_he_aborts_without_locking_btc() {
    harness::setup_test(SlowCancelConfig, None, None, |mut ctx| async move {
        let (mut bob_swap, _bob_join_handle) = ctx.bob_swap().await;
        let bob_state = bob::run_swap_until(&mut bob_swap, |state| {
            matches!(
                state,
                BobState::BtcLockReadyToPublish {
                    broadcast_attempted: true,
                    ..
                }
            )
        })
        .await?;
        let BobState::BtcLockReadyToPublish {
            btc_lock_tx_signed, ..
        } = bob_state
        else {
            panic!(
                "Bob must stop before he broadcasts the lock transaction, but is in {bob_state}"
            );
        };

        let bob_wallet = bob_swap.desktop().bitcoin_wallet.clone();
        let address = bob_wallet.new_address().await?;
        let psbt = bob_wallet
            .sweep_balance_to_address_dynamic_fee(address)
            .await?;
        let sweep = bob_wallet.sign_and_finalize(psbt).await?;
        let (_, sweep_subscription) = bob_wallet.broadcast(sweep, "sweep").await?;
        sweep_subscription.wait_until_final().await?;

        let bob_state = bob::run(bob_swap).await?;
        assert!(matches!(bob_state, BobState::SafelyAborted));

        let lock_txid = btc_lock_tx_signed.compute_txid();
        assert!(bob_wallet.get_raw_transaction(lock_txid).await?.is_none());

        let alice_swap = ctx.alice_next_swap().await;
        let alice_state = alice::run(alice_swap, FixedRate::default()).await?;
        assert!(matches!(alice_state, AliceState::SafelyAborted));

        Ok(())
    })
    .await;
}
