use crate::ApolloOutputShape;
use crate::bitcoin_address;
use crate::coin_selection;
use crate::wallet::DUST_AMOUNT;
use anyhow::ensure;
use anyhow::{Context, Result, bail};
use bdk_chain::ChainPosition;
use bdk_wallet::KeychainKind;
use bitcoin::bip32::Xpriv;
use bitcoin::transaction::{InputWeightPrediction, predict_weight};
use bitcoin::{Address, Amount, Network, OutPoint, Psbt, ScriptBuf, Transaction, Txid, Weight};
use std::collections::HashSet;
use std::sync::Arc;

pub fn build_psbt(
    wallet: &mut bdk_wallet::Wallet,
    network: Network,
    address: Address,
    amount: Amount,
    spending_fee: Amount,
    change_override: Option<Address>,
    max_inputs: Option<usize>,
    unspendable: &HashSet<OutPoint>,
) -> Result<Psbt> {
    let address = bitcoin_address::revalidate_network(address, network)?;

    let change_override = change_override
        .map(|address| bitcoin_address::revalidate_network(address, network))
        .transpose()
        .context("Change address is not on the correct network")?;

    let script = address.script_pubkey();

    let mut tx_builder = coin_selection::build_tx(wallet, max_inputs, false)?;
    exclude_unspendable(&mut tx_builder, unspendable);
    tx_builder.add_recipient(script.clone(), amount);
    tx_builder.fee_absolute(spending_fee);

    let mut psbt = tx_builder
        .finish()
        .context("Failed to select transaction inputs")?;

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
    max_inputs: Option<usize>,
    unspendable: &HashSet<OutPoint>,
) -> Result<Weight> {
    let mut tx_builder = coin_selection::build_tx(wallet, max_inputs, false)?;
    exclude_unspendable(&mut tx_builder, unspendable);
    tx_builder.add_recipient(script, amount);
    tx_builder.fee_absolute(Amount::ZERO);

    let psbt = tx_builder
        .finish()
        .context("Failed to select transaction inputs")?;

    estimated_signed_wallet_weight(&psbt)
}

pub fn dummy_drain(
    wallet: &mut bdk_wallet::Wallet,
    locking_script_size: usize,
    max_inputs: Option<usize>,
    apollo: Option<ApolloOutputShape>,
    unspendable: &HashSet<OutPoint>,
) -> Result<(Option<Amount>, Weight)> {
    let dummy_script = ScriptBuf::from(vec![0u8; locking_script_size]);
    let apollo_dummy_script = apollo.map(|shape| ScriptBuf::from(vec![1u8; shape.script_size]));
    let change_weight = apollo
        .map(|shape| {
            bitcoin::TxOut {
                value: Amount::ZERO,
                script_pubkey: ScriptBuf::from(vec![0u8; shape.change_script_size]),
            }
            .weight()
        })
        .unwrap_or(Weight::ZERO);

    let mut tx_builder = coin_selection::build_tx(wallet, max_inputs, true)?;
    exclude_unspendable(&mut tx_builder, unspendable);
    tx_builder.drain_to(dummy_script.clone());
    tx_builder.fee_absolute(Amount::ZERO);
    tx_builder.drain_wallet();
    if let (Some(shape), Some(script)) = (apollo, &apollo_dummy_script) {
        tx_builder.add_recipient(script.clone(), shape.amount);
    }

    match tx_builder.finish() {
        Ok(psbt) => {
            let drain_output = psbt
                .unsigned_tx
                .output
                .iter()
                .find(|output| output.script_pubkey == dummy_script);
            let expected_outputs =
                usize::from(apollo.is_some()) + usize::from(drain_output.is_some());
            if psbt.unsigned_tx.output.len() != expected_outputs {
                bail!("Expected {expected_outputs} outputs in the dummy transaction");
            }

            let weight = estimated_signed_wallet_weight(&psbt)? + change_weight;
            match drain_output {
                Some(output) => Ok((Some(output.value), weight)),
                None if apollo.is_some() => {
                    let drain_weight = bitcoin::TxOut {
                        value: Amount::ZERO,
                        script_pubkey: dummy_script.clone(),
                    }
                    .weight();
                    Ok((None, weight + drain_weight))
                }
                None => bail!("Dummy transaction has no drain output"),
            }
        }
        Err(bdk_wallet::error::CreateTxError::CoinSelection(_)) => {
            let dummy_deposit_address = wallet.peek_address(KeychainKind::External, 0);

            let fake_deposit_txout = bitcoin::TxOut {
                value: DUST_AMOUNT * 5 + apollo.map_or(Amount::ZERO, |shape| shape.amount),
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

            let satisfaction_weight = wallet
                .public_descriptor(KeychainKind::External)
                .max_weight_to_satisfy()
                .context("Failed to compute the satisfaction weight of our descriptor")?;

            let mut tx_builder = coin_selection::build_tx(wallet, max_inputs, true)?;
            exclude_unspendable(&mut tx_builder, unspendable);
            tx_builder.drain_to(dummy_script);
            tx_builder.fee_absolute(Amount::ZERO);
            tx_builder.drain_wallet();
            if let (Some(shape), Some(script)) = (apollo, &apollo_dummy_script) {
                tx_builder.add_recipient(script.clone(), shape.amount);
            }
            tx_builder
                .add_foreign_utxo(
                    fake_deposit_outpoint,
                    fake_deposit_input,
                    satisfaction_weight,
                )
                .context("Failed to add dummy foreign utxo to calculate fee for max_giveable if we had one more utxo")?;

            let psbt = tx_builder.finish()?;
            let weight = estimated_signed_wallet_weight(&psbt)? + change_weight;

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

pub(crate) fn exclude_unspendable<Cs>(
    tx_builder: &mut bdk_wallet::TxBuilder<'_, Cs>,
    unspendable: &HashSet<OutPoint>,
) {
    for outpoint in unspendable {
        tx_builder.add_unspendable(*outpoint);
    }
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

pub fn prove_utxo_ownership(
    xprivkey: &Xpriv,
    psbt: &Psbt,
    challenge: utxo_ownership_proof::Challenge,
) -> Result<Vec<utxo_ownership_proof::OwnershipProof>> {
    let secp = bitcoin::secp256k1::Secp256k1::new();
    let root_fingerprint = xprivkey.fingerprint(&secp);

    psbt.inputs
        .iter()
        .enumerate()
        .map(|(index, input)| {
            let (public_key, (_, path)) = input
                .bip32_derivation
                .iter()
                .find(|(_, (fingerprint, _))| *fingerprint == root_fingerprint)
                .with_context(|| {
                    format!("Input {index} has no derivation entry for our wallet root")
                })?;

            let derived = xprivkey
                .derive_priv(&secp, path)
                .with_context(|| format!("Failed to derive key for input {index}"))?;

            if derived.private_key.public_key(&secp) != *public_key {
                bail!("Derived key for input {index} does not match its derivation entry");
            }

            Ok(utxo_ownership_proof::sign(&derived.private_key, challenge))
        })
        .collect()
}

pub fn estimated_signed_p2wpkh_weight(tx: &Transaction) -> Weight {
    let weight = predict_weight(
        tx.input.iter().map(|_| InputWeightPrediction::P2WPKH_MAX),
        tx.script_pubkey_lens(),
    );
    Weight::from_vb_unchecked(weight.to_vbytes_ceil())
}

fn estimated_signed_wallet_weight(psbt: &Psbt) -> Result<Weight> {
    for input in &psbt.inputs {
        let utxo = input
            .witness_utxo
            .as_ref()
            .context("Wallet transaction input has no witness UTXO")?;
        anyhow::ensure!(
            utxo.script_pubkey.is_p2wpkh(),
            "Wallet transaction input does not spend a P2WPKH output"
        );
    }
    Ok(estimated_signed_p2wpkh_weight(&psbt.unsigned_tx))
}

pub fn burn_output_to_op_return(parent: &Transaction, vout: u32, data: Vec<u8>) -> Result<Psbt> {
    let prevout = parent
        .output
        .get(vout as usize)
        .with_context(|| format!("Transaction has no output {vout}"))?
        .clone();
    let data = bitcoin::script::PushBytesBuf::try_from(data)
        .context("OP_RETURN data is too large for a single push")?;

    let transaction = Transaction {
        version: bitcoin::transaction::Version::TWO,
        lock_time: bitcoin::absolute::LockTime::ZERO,
        input: vec![bitcoin::TxIn {
            previous_output: bitcoin::OutPoint::new(parent.compute_txid(), vout),
            script_sig: ScriptBuf::new(),
            sequence: bitcoin::Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: bitcoin::Witness::new(),
        }],
        output: vec![bitcoin::TxOut {
            value: Amount::ZERO,
            script_pubkey: ScriptBuf::new_op_return(&data),
        }],
    };

    let mut psbt = Psbt::from_unsigned_tx(transaction)
        .context("Failed to create PSBT for the Apollo transaction")?;
    psbt.inputs[0].witness_utxo = Some(prevout);
    psbt.inputs[0].non_witness_utxo = Some(parent.clone());

    Ok(psbt)
}

#[allow(clippy::too_many_arguments)]
pub fn build_psbt_with_apollo_output(
    wallet: &mut bdk_wallet::Wallet,
    network: Network,
    address: Address,
    amount: Amount,
    apollo_address: Address,
    tx_apollo_fee: Amount,
    spending_fee: Amount,
    change_override: Option<Address>,
    max_inputs: Option<usize>,
    unspendable: &HashSet<OutPoint>,
) -> Result<Psbt> {
    let address = bitcoin_address::revalidate_network(address, network)?;
    let apollo_address = bitcoin_address::revalidate_network(apollo_address, network)?;
    let change_override = change_override
        .map(|a| bitcoin_address::revalidate_network(a, network))
        .transpose()
        .context("Change address is not on the correct network")?;

    let script = address.script_pubkey();
    let apollo_script = apollo_address.script_pubkey();

    let mut tx_builder = coin_selection::build_tx(wallet, max_inputs, false)?;
    exclude_unspendable(&mut tx_builder, unspendable);
    tx_builder.ordering(bdk_wallet::TxOrdering::Untouched);
    tx_builder.add_recipient(script.clone(), amount);
    tx_builder.add_recipient(apollo_script.clone(), tx_apollo_fee);
    tx_builder.fee_absolute(spending_fee);

    let mut psbt = tx_builder
        .finish()
        .context("Failed to select transaction inputs")?;

    let outputs = &mut psbt.unsigned_tx.output;
    ensure!(
        matches!(outputs.len(), 2 | 3)
            && outputs[0].script_pubkey == script
            && outputs[0].value == amount
            && outputs[1].script_pubkey == apollo_script
            && outputs[1].value == tx_apollo_fee,
        "Unexpected transaction layout"
    );

    if let (Some(change), Some(change_override)) = (outputs.get_mut(2), change_override) {
        tracing::info!(change_override = ?change_override, "Overwriting change address");
        change.script_pubkey = change_override.script_pubkey();
        psbt.outputs[2].bip32_derivation.clear();
    }

    Ok(psbt)
}

pub fn is_transaction_conflicted(
    wallet: &bdk_wallet::Wallet,
    txid: Txid,
    min_confirmations: u32,
) -> Result<bool> {
    let graph = wallet.tx_graph();
    let Some(tx) = graph.get_tx(txid) else {
        return Ok(false);
    };
    if wallet.get_tx(txid).is_some() {
        return Ok(false);
    }

    let tip_height = wallet.local_chain().tip().height();
    Ok(graph
        .direct_conflicts(&tx)
        .filter_map(|(_, conflicting_txid)| wallet.get_tx(conflicting_txid))
        .any(|conflicting| match conflicting.chain_position {
            ChainPosition::Confirmed { anchor, .. } => {
                tip_height.saturating_sub(anchor.block_id.height) + 1 >= min_confirmations
            }
            ChainPosition::Unconfirmed { .. } => false,
        }))
}

pub fn wallet_spending_transactions(wallet: &bdk_wallet::Wallet) -> Vec<Arc<Transaction>> {
    wallet
        .transactions()
        .map(|wallet_tx| wallet_tx.tx_node.tx)
        .filter(|tx| wallet.sent_and_received(tx).0 > Amount::ZERO)
        .collect()
}
