use anyhow::{Context, Result, ensure};
use bitcoin::bip32::{DerivationPath, Xpriv, Xpub};
use bitcoin::secp256k1::Secp256k1;
use bitcoin::{Address, Network};
use moksha_e2e::{Run, steps};
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;

const SWAP: Duration = Duration::from_secs(900);

const PHRASE: &str =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

#[tokio::test]
async fn restore_wallet() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let btc = ctx.btc_amount();
        let funding = btc * 10;
        let address = first_receive_address(PHRASE)?;
        ctx.fund_bitcoin(&address.to_string(), funding)
            .await
            .context("Could not fund the phrase's first address")?;

        let run = Run::start(
            "restore_wallet",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::restore_wallet(firefox, tabs, PHRASE).await?;
        steps::wait_for_balance(firefox, tabs, funding..=funding).await?;

        steps::request_funded_swap(firefox, tabs, btc, &ctx.bob_monero_receive_address().await)
            .await?;
        steps::wait_for_offer(firefox, tabs).await?;
        steps::approve_lock(firefox, tabs).await?;
        let swap = ctx.alice_next_swap().await;

        let (alice, ()) = tokio::try_join!(
            async { alice::run(swap, FixedRate::default()).await },
            steps::wait_for_result(firefox, tabs, "Completed", SWAP),
        )?;

        ensure!(
            matches!(alice, AliceState::BtcRedeemed),
            "Alice ended in {alice} rather than redeeming"
        );
        ctx.assert_bob_received_xmr().await;

        Ok(())
    })
    .await;
}

fn first_receive_address(phrase: &str) -> Result<Address> {
    let mnemonic: bip39::Mnemonic = phrase.parse().context("Not a BIP39 phrase")?;
    let secp = Secp256k1::new();
    let master = Xpriv::new_master(Network::Regtest, &mnemonic.to_seed(""))
        .context("Could not derive the master key")?;
    let path: DerivationPath = "m/84'/1'/0'/0/0".parse().context("Not a derivation path")?;
    let key = master
        .derive_priv(&secp, &path)
        .context("Could not derive the first receive key")?;

    Ok(Address::p2wpkh(
        &Xpub::from_priv(&secp, &key).to_pub(),
        Network::Regtest,
    ))
}
