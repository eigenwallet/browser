use crate::BitcoinWallet;
use anyhow::{Context, Result};
use bdk_wallet::bitcoin::{self, OutPoint, Psbt, Transaction, TxIn, TxOut};
use bdk_wallet::chain::ChainPosition;
use bdk_wallet::{LocalOutput, Wallet};
use std::collections::{HashMap, HashSet};
use utxo_ownership_proof::{Challenge, OwnershipProof};

impl BitcoinWallet {
    pub fn prove_funds(
        &self,
        challenge: Challenge,
        min_sats: u64,
        min_confirmations: u32,
        max_inputs: u32,
    ) -> Result<Vec<(OutPoint, TxOut, OwnershipProof)>> {
        let reserved = crate::btc_wallet::reserved();
        let Some(psbt) = self.with_wallet(|wallet| {
            proof_psbt(wallet, &reserved, min_sats, min_confirmations, max_inputs)
        })??
        else {
            return Ok(Vec::new());
        };
        let proofs = self.prove_utxo_ownership(&psbt, challenge)?;
        psbt.unsigned_tx
            .input
            .into_iter()
            .zip(psbt.inputs)
            .zip(proofs)
            .map(|((input, map), proof)| {
                Ok((
                    input.previous_output,
                    map.witness_utxo.context("Missing proof input")?,
                    proof,
                ))
            })
            .collect()
    }
}

fn proof_psbt(
    wallet: &mut Wallet,
    reserved: &HashSet<OutPoint>,
    min_sats: u64,
    min_confirmations: u32,
    max_inputs: u32,
) -> Result<Option<Psbt>> {
    let tip = wallet.latest_checkpoint().height();
    let coins = wallet
        .list_unspent()
        .filter(|coin| {
            !reserved.contains(&coin.outpoint)
                && coin.txout.script_pubkey.is_p2wpkh()
                && meets_confirmations(&coin.chain_position, tip, min_confirmations)
        })
        .collect();
    let Some(coins) = select_proof_coins(coins, min_sats, max_inputs) else {
        return Ok(None);
    };
    let transaction = Transaction {
        version: bitcoin::transaction::Version::TWO,
        lock_time: bitcoin::absolute::LockTime::ZERO,
        input: coins
            .iter()
            .map(|coin| TxIn {
                previous_output: coin.outpoint,
                ..TxIn::default()
            })
            .collect(),
        output: Vec::new(),
    };
    let mut psbt =
        Psbt::from_unsigned_tx(transaction).context("Could not build the Bitcoin funds PSBT")?;
    psbt.inputs = coins
        .into_iter()
        .map(|coin| {
            wallet
                .get_psbt_input(coin, None, true)
                .context("Could not describe a Bitcoin funds proof input")
        })
        .collect::<Result<_>>()?;
    Ok(Some(psbt))
}

const MAX_SELECTION_STEPS: usize = 100_000;

fn select_proof_coins(
    mut coins: Vec<LocalOutput>,
    min_sats: u64,
    max_inputs: u32,
) -> Option<Vec<LocalOutput>> {
    coins.sort_unstable_by_key(|coin| {
        (
            coin.txout.value,
            !coin.chain_position.is_confirmed(),
            coin.outpoint,
        )
    });
    let mut largest_sums = vec![0];
    let mut total = 0;
    for coin in coins.iter().rev().take(max_inputs.min(10) as usize) {
        total += coin.txout.value.to_sat();
        if total >= min_sats {
            let count = largest_sums.len();
            let mut search = ProofSelection {
                coins: &coins,
                largest_sums,
                score: (total - min_sats, usize::MAX),
                path: Vec::with_capacity(count),
                best: Vec::with_capacity(count),
                earliest_start: HashMap::new(),
                budget: MAX_SELECTION_STEPS,
            };
            search.visit(0, count, min_sats, 0)?;
            let indices = search.best;
            return Some(
                indices
                    .into_iter()
                    .rev()
                    .map(|i| coins.swap_remove(i))
                    .collect(),
            );
        }
        largest_sums.push(total);
    }
    None
}

struct ProofSelection<'a> {
    coins: &'a [LocalOutput],
    largest_sums: Vec<u64>,
    score: (u64, usize),
    path: Vec<usize>,
    best: Vec<usize>,
    earliest_start: HashMap<(usize, u64, usize), usize>,
    budget: usize,
}

impl ProofSelection<'_> {
    fn visit(&mut self, start: usize, count: usize, needed: u64, pending: usize) -> Option<()> {
        if count > 1 {
            let earliest = self
                .earliest_start
                .entry((count, needed, pending))
                .or_insert(usize::MAX);
            if start >= *earliest {
                return Some(());
            }
            *earliest = start;
        }
        let minimum = needed - self.largest_sums[count - 1];
        let end = self.coins.len() - count + 1;
        let mut i =
            start + self.coins[start..end].partition_point(|c| c.txout.value.to_sat() < minimum);
        while i < end {
            let coin = &self.coins[i];
            let sats = coin.txout.value.to_sat();
            let least_excess = (sats * count as u64).saturating_sub(needed);
            if (least_excess, pending) >= self.score {
                break;
            }
            self.budget = self.budget.checked_sub(1)?;
            let unconfirmed = pending + usize::from(!coin.chain_position.is_confirmed());
            self.path.push(i);
            if count == 1 {
                let score = (sats - needed, unconfirmed);
                if score < self.score {
                    self.score = score;
                    self.best.clone_from(&self.path);
                }
                self.path.pop();
                break;
            }
            self.visit(i + 1, count - 1, needed - sats, unconfirmed)?;
            self.path.pop();
            i += self.coins[i..end].partition_point(|c| c.txout.value == coin.txout.value);
        }
        Some(())
    }
}

fn meets_confirmations(
    position: &ChainPosition<bdk_wallet::chain::ConfirmationBlockTime>,
    tip: u32,
    minimum: u32,
) -> bool {
    match position {
        ChainPosition::Unconfirmed { last_seen, .. } => minimum == 0 && last_seen.is_some(),
        ChainPosition::Confirmed { anchor, .. } => tip
            .checked_sub(anchor.block_id.height)
            .is_some_and(|depth| depth.saturating_add(1) >= minimum),
    }
}

#[cfg(test)]
#[wasm_bindgen_test::wasm_bindgen_test]
fn proof_respects_reservations_and_requested_confirmations() {
    use bdk_wallet::chain::{BlockId, ConfirmationBlockTime, TxUpdate};
    use bdk_wallet::{template::Bip84, KeychainKind, Update};
    use bitcoin::{bip32::Xpriv, hashes::Hash, Amount, BlockHash, Network, Txid};
    let master = Xpriv::new_master(Network::Regtest, &[7; 64]).unwrap();
    let mut wallet = Wallet::create(
        Bip84(master, KeychainKind::External),
        Bip84(master, KeychainKind::Internal),
    )
    .network(Network::Regtest)
    .create_wallet_no_persist()
    .unwrap();
    let deposit = Transaction {
        version: bitcoin::transaction::Version::TWO,
        lock_time: bitcoin::absolute::LockTime::ZERO,
        input: vec![TxIn {
            previous_output: OutPoint::new(Txid::from_byte_array([1; 32]), 0),
            ..Default::default()
        }],
        output: [30_000, 50_000, 90_000]
            .into_iter()
            .map(|value| TxOut {
                value: Amount::from_sat(value),
                script_pubkey: wallet
                    .reveal_next_address(KeychainKind::External)
                    .address
                    .script_pubkey(),
            })
            .collect(),
    };
    let txid = deposit.compute_txid();
    let reserved = HashSet::from([OutPoint::new(txid, 2)]);
    let block = BlockId {
        height: 1,
        hash: BlockHash::from_byte_array([3; 32]),
    };
    let disconnected = ChainPosition::Unconfirmed {
        first_seen: None,
        last_seen: None,
    };
    assert!(!meets_confirmations(&disconnected, block.height, 0));
    let mut tx_update = TxUpdate::default();
    tx_update.txs.push(deposit.clone().into());
    tx_update.seen_ats.insert((txid, 1));
    wallet
        .apply_update(Update {
            tx_update,
            ..Default::default()
        })
        .unwrap();
    assert!(proof_psbt(&mut wallet, &reserved, 1, 1, 10)
        .unwrap()
        .is_none());
    let pending = proof_psbt(&mut wallet, &reserved, 80_000, 0, 2)
        .unwrap()
        .unwrap();
    assert_eq!(pending.unsigned_tx.input.len(), 2);
    let challenge = utxo_ownership_proof::challenge(b"guard");
    let proofs = bitcoin_wallet::prove_utxo_ownership(&master, &pending, challenge).unwrap();
    utxo_ownership_proof::verify_psbt(&pending, &proofs, challenge).unwrap();
    let mut tx_update = TxUpdate::default();
    tx_update.anchors.insert((
        ConfirmationBlockTime {
            block_id: block,
            confirmation_time: 1,
        },
        txid,
    ));
    wallet
        .apply_update(Update {
            chain: Some(wallet.latest_checkpoint().insert(block)),
            tx_update,
            ..Default::default()
        })
        .unwrap();
    for (minimum, confirmations, limit) in [(80_001, 1, 10), (80_000, 2, 10), (80_000, 1, 1)] {
        assert!(
            proof_psbt(&mut wallet, &reserved, minimum, confirmations, limit)
                .unwrap()
                .is_none()
        );
    }
    let psbt = proof_psbt(&mut wallet, &reserved, 80_000, 1, 2)
        .unwrap()
        .unwrap();
    assert_eq!(psbt.unsigned_tx, pending.unsigned_tx);
    utxo_ownership_proof::verify_psbt(&psbt, &proofs, challenge).unwrap();

    let mut deposit = deposit;
    deposit.input[0].previous_output = OutPoint::new(Txid::from_byte_array([2; 32]), 0);
    deposit.output.truncate(2);
    deposit.output[0].value = Amount::from_sat(100_000);
    deposit.output[1].value = Amount::from_sat(80_000);
    let fresh = OutPoint::new(deposit.compute_txid(), 0);
    let second = OutPoint::new(deposit.compute_txid(), 1);
    wallet.apply_unconfirmed_txs([(deposit, 2)]);
    let confirmed = OutPoint::new(txid, 1);
    for (minimum, limit, expected) in [
        (50_000, 1, vec![confirmed]),
        (80_000, 1, vec![second]),
        (150_000, 2, vec![fresh, confirmed]),
        (150_001, 2, vec![fresh, second]),
    ] {
        let psbt = proof_psbt(&mut wallet, &reserved, minimum, 0, limit)
            .unwrap()
            .unwrap();
        let inputs: Vec<_> = psbt
            .unsigned_tx
            .input
            .iter()
            .map(|input| input.previous_output)
            .collect();
        assert_eq!(inputs, expected);
    }
    assert!(proof_psbt(&mut wallet, &reserved, 180_001, 0, 2)
        .unwrap()
        .is_none());
}

#[cfg(test)]
fn proof_coin(index: usize, sats: u64, confirmed: bool) -> LocalOutput {
    use bdk_wallet::chain::{BlockId, ConfirmationBlockTime};
    use bitcoin::{hashes::Hash, Amount, BlockHash, Txid};

    LocalOutput {
        outpoint: OutPoint::new(Txid::all_zeros(), index as u32),
        txout: TxOut {
            value: Amount::from_sat(sats),
            script_pubkey: Default::default(),
        },
        keychain: bdk_wallet::KeychainKind::External,
        is_spent: false,
        derivation_index: index as u32,
        chain_position: if confirmed {
            ChainPosition::Confirmed {
                anchor: ConfirmationBlockTime {
                    block_id: BlockId {
                        height: 1,
                        hash: BlockHash::all_zeros(),
                    },
                    confirmation_time: 1,
                },
                transitively: None,
            }
        } else {
            ChainPosition::Unconfirmed {
                first_seen: Some(1),
                last_seen: Some(1),
            }
        },
    }
}

#[cfg(test)]
#[wasm_bindgen_test::wasm_bindgen_test]
fn proof_minimizes_inputs_then_value_then_pending_coins() {
    let select = |values: &[(u64, bool)]| {
        let coins = values
            .iter()
            .enumerate()
            .map(|(i, &(sats, confirmed))| proof_coin(i, sats, confirmed))
            .collect();
        select_proof_coins(coins, 100_000, 10)
            .unwrap()
            .into_iter()
            .map(|coin| coin.outpoint.vout)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        select(&[
            (500_000_000, true),
            (50_000, true),
            (50_000, true),
            (105_000, false)
        ]),
        [3]
    );
    assert_eq!(select(&[(100_000, false), (100_000, true)]), [1]);
    assert_eq!(
        select(&[
            (78_000, true),
            (55_000, false),
            (45_000, true),
            (30_000, true)
        ]),
        [1, 2]
    );
    assert_eq!(
        select(&[
            (60_000, true),
            (55_000, false),
            (45_000, true),
            (40_000, true)
        ]),
        [0, 3]
    );
    let coins: Vec<_> = (0..7).map(|i| (16_400 + 1_000 * i, i != 0)).collect();
    assert_eq!(select(&coins), [6, 5, 4, 2, 1]);
    let coins: Vec<_> = (0..6)
        .map(|i| (22_250 + 1_000 * i, i != 0 && i != 2))
        .collect();
    assert_eq!(select(&coins), [5, 3, 2, 1]);
}

#[cfg(test)]
#[wasm_bindgen_test::wasm_bindgen_test]
fn proof_selection_bounds_work_on_fragmented_wallets() {
    let coins = (0..24)
        .map(|i| proof_coin(i, 9_901 + 8 * i as u64, true))
        .collect();
    let selected = select_proof_coins(coins, 100_000, 10).unwrap();
    assert_eq!(selected.len(), 10);
    assert_eq!(
        selected
            .iter()
            .map(|coin| coin.txout.value.to_sat())
            .sum::<u64>(),
        100_002
    );
    let coins = (0..32)
        .map(|i| proof_coin(i, 10_000 + 2 * (i * i) as u64, true))
        .collect();
    assert!(select_proof_coins(coins, 106_511, 10).is_none());
}
