use crate::bitcoin_address;
use crate::wallet::DUST_AMOUNT;
use anyhow::{Context, Result, bail};
use bdk_wallet::KeychainKind;
use bitcoin::{Address, Amount, Network, OutPoint, Psbt, ScriptBuf, Transaction, Weight};
use std::collections::HashSet;

pub fn build_psbt(
    wallet: &mut bdk_wallet::Wallet,
    network: Network,
    address: Address,
    amount: Amount,
    spending_fee: Amount,
    change_override: Option<Address>,
    unspendable: &HashSet<OutPoint>,
) -> Result<Psbt> {
    let address = bitcoin_address::revalidate_network(address, network)?;

    let change_override = change_override
        .map(|address| bitcoin_address::revalidate_network(address, network))
        .transpose()
        .context("Change address is not on the correct network")?;

    let script = address.script_pubkey();

    let mut tx_builder = wallet.build_tx();
    for outpoint in unspendable {
        tx_builder.add_unspendable(*outpoint);
    }
    tx_builder.add_recipient(script.clone(), amount);
    tx_builder.fee_absolute(spending_fee);

    let mut psbt = tx_builder.finish()?;

    match psbt.unsigned_tx.output.as_mut_slice() {
        [_, second_txout] if second_txout.script_pubkey == script => {
            psbt.outputs.reverse();
            psbt.unsigned_tx.output.reverse();
        }
        [first_txout, _] if first_txout.script_pubkey == script => {
        }
        [_] => {
        }
        _ => bail!("Unexpected transaction layout"),
    }

    if let ([_, change], [_, psbt_output], Some(change_override)) = (
        &mut psbt.unsigned_tx.output.as_mut_slice(),
        &mut psbt.outputs.as_mut_slice(),
        change_override,
    ) {
        tracing::info!(change_override = ?change_override, "Overwriting change address");
        change.script_pubkey = change_override.script_pubkey();
        psbt_output.bip32_derivation.clear();
    }

    Ok(psbt)
}

pub fn weight_of_send_to(
    wallet: &mut bdk_wallet::Wallet,
    script: ScriptBuf,
    amount: Amount,
) -> Result<Weight> {
    let mut tx_builder = wallet.build_tx();
    tx_builder.add_recipient(script, amount);
    tx_builder.fee_absolute(Amount::ZERO);

    let psbt = tx_builder
        .finish()
        .context("Failed to build a transaction to figure out its weight")?;

    Ok(psbt.unsigned_tx.weight())
}

pub fn dummy_drain(
    wallet: &mut bdk_wallet::Wallet,
    locking_script_size: usize,
) -> Result<(Option<Amount>, Weight)> {
    let dummy_script = ScriptBuf::from(vec![0u8; locking_script_size]);

    let mut tx_builder = wallet.build_tx();
    tx_builder.drain_to(dummy_script.clone());
    tx_builder.fee_absolute(Amount::ZERO);
    tx_builder.drain_wallet();

    match tx_builder.finish() {
        Ok(psbt) => {
            let [output] = psbt.unsigned_tx.output.as_slice() else {
                bail!("Expected a single output in the dummy transaction");
            };

            Ok((Some(output.value), psbt.unsigned_tx.weight()))
        }
        Err(bdk_wallet::error::CreateTxError::CoinSelection(_)) => {
            let dummy_deposit_address = wallet.peek_address(KeychainKind::External, 0);

            let fake_deposit_txout = bitcoin::TxOut {
                value: DUST_AMOUNT * 5,
                script_pubkey: dummy_deposit_address.script_pubkey(),
            };
            let fake_deposit_tx = Transaction {
                version: bitcoin::transaction::Version::TWO,
                lock_time: bitcoin::absolute::LockTime::ZERO,
                input: vec![bitcoin::TxIn {
                    previous_output: bitcoin::OutPoint::null(),
                    script_sig: Default::default(),
                    sequence: bitcoin::Sequence::ENABLE_RBF_NO_LOCKTIME,
                    witness: Default::default(),
                }],
                output: vec![fake_deposit_txout.clone()],
            };
            let fake_deposit_outpoint = bitcoin::OutPoint {
                txid: fake_deposit_tx.compute_txid(),
                vout: 0,
            };
            let fake_deposit_input = bitcoin::psbt::Input {
                witness_utxo: Some(fake_deposit_txout),
                non_witness_utxo: Some(fake_deposit_tx),
                ..Default::default()
            };

            const DUMMY_SATISFACTION_WEIGHT: Weight = Weight::from_wu(107 * 10);

            let mut tx_builder = wallet.build_tx();
            tx_builder.drain_to(dummy_script);
            tx_builder.fee_absolute(Amount::ZERO);
            tx_builder.drain_wallet();
            tx_builder
                .add_foreign_utxo(
                    fake_deposit_outpoint,
                    fake_deposit_input,
                    DUMMY_SATISFACTION_WEIGHT,
                )
                .context("Failed to add dummy foreign utxo to calculate fee for max_giveable if we had one more utxo")?;

            let psbt = tx_builder.finish()?;
            let weight = psbt.unsigned_tx.weight();

            tracing::trace!(
                weight = weight.to_wu(),
                "Built dummy drain transaction with fake UTXO, max giveable is 0"
            );

            Ok((None, weight))
        }
        Err(e) => Err(e),
    }
    .context("Failed to build transaction to figure out max giveable")
}

pub fn max_giveable_from(dummy_max_giveable: Option<Amount>, fee: Amount) -> (Amount, Amount) {
    let Some(max_giveable) = dummy_max_giveable else {
        return (Amount::ZERO, fee);
    };

    if max_giveable < DUST_AMOUNT {
        return (Amount::ZERO, fee);
    }

    let Some(max_giveable) = max_giveable.checked_sub(fee) else {
        return (Amount::ZERO, fee);
    };

    (max_giveable, fee)
}

pub fn sign_and_finalize(wallet: &bdk_wallet::Wallet, mut psbt: Psbt) -> Result<Transaction> {
    let finalized = wallet.sign(&mut psbt, Default::default())?;

    if !finalized {
        bail!("PSBT is not finalized")
    }

    psbt.extract_tx()
        .context("Failed to extract the transaction from the PSBT")
}
