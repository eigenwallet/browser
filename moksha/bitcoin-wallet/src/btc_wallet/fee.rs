use super::FEE_TARGET_BLOCK;
use crate::esplora;
use crate::wallet;
use anyhow::{bail, Context, Result};
use bdk_esplora::esplora_client;
use bdk_wallet::bitcoin::{Amount, FeeRate, Weight};
use bitcoin_wallet::{estimate_fee, max_giveable_from};

pub(super) async fn fee_rate(client: &esplora::Client, target_block: u32) -> Result<FeeRate> {
    let estimates = client
        .fee_estimates()
        .await
        .context("Failed to fetch fee estimates from esplora")?;

    let Some(sat_per_vb) = esplora_client::convert_fee_rate(target_block as usize, estimates)
    else {
        tracing::debug!(
            target_block,
            "esplora has no fee estimate; using the minimum relay fee rate"
        );

        return Ok(FeeRate::BROADCAST_MIN);
    };

    if sat_per_vb <= 0.0 {
        bail!("esplora returned a fee rate of {sat_per_vb} sat/vbyte");
    }

    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let sat_per_kwu = (f64::from(sat_per_vb) * 250.0).ceil() as u64;
    Ok(FeeRate::from_sat_per_kwu(sat_per_kwu))
}

pub(super) async fn estimate_fee_for_target(
    wallet: &wallet::BitcoinWallet,
    target_block: u32,
    weight: Weight,
    transfer_amount: Option<Amount>,
) -> Result<Amount> {
    let client = wallet.client();
    let fee_rate = fee_rate(&client, target_block).await?;

    estimate_fee(weight, transfer_amount, fee_rate, FeeRate::BROADCAST_MIN)
}

pub(crate) async fn status_fee_rate(wallet: &wallet::BitcoinWallet) -> Result<FeeRate> {
    let client = wallet.client();
    fee_rate(&client, FEE_TARGET_BLOCK).await
}

pub(crate) fn max_giveable_from_snapshot(
    dummy_max_giveable: Option<Amount>,
    weight: Weight,
    fee_rate: FeeRate,
) -> Result<(Amount, Amount)> {
    let fee = estimate_fee(weight, dummy_max_giveable, fee_rate, FeeRate::BROADCAST_MIN)?;

    Ok(max_giveable_from(dummy_max_giveable, fee))
}
