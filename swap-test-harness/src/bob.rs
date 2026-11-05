use crate::moksha;
use anyhow::{Context, Result, ensure};
use std::sync::Arc;
use uuid::Uuid;

pub use ::swap::protocol::bob::*;

pub struct Swap {
    pub id: Uuid,
    pub state: BobState,
    pub bitcoin_wallet: BitcoinWallet,
    pub db: Arc<dyn ::swap::protocol::Database + Send + Sync>,
    pub event_loop_handle: SwapEventLoopHandle,
    taker: Taker,
}

enum Taker {
    Desktop(Box<DesktopSwap>),
    Moksha {
        bob: Arc<moksha::Bob>,
        stored: bool,
    },
}

pub struct DesktopSwap {
    pub bitcoin_wallet: Arc<dyn bitcoin_wallet::BitcoinWallet>,
    monero_wallet: Arc<dyn swap_bob::MoneroWallet>,
    env_config: swap_env::env::Config,
    monero_receive_pool: ::swap::monero::MoneroAddressPool,
    secret_keys: SwapSecretKeys,
    apollo_encryption_key: swap_bob::apollo::ApolloEncryptionKey,
    event_emitter: Option<Arc<dyn swap_bob::SwapProgressEmitter>>,
    apollo: Option<Arc<dyn swap_bob::apollo::ApolloManager>>,
}

impl Swap {
    pub(crate) fn from_desktop(swap: ::swap::protocol::bob::Swap) -> Self {
        let swap_bob::Swap {
            state,
            event_loop_handle,
            db,
            bitcoin_wallet,
            monero_wallet,
            env_config,
            id,
            monero_receive_pool,
            secret_keys,
            apollo_encryption_key,
            event_emitter,
            apollo,
        } = ::swap::protocol::bob::swap::into_driver_swap(swap);

        Swap {
            id,
            state,
            bitcoin_wallet: BitcoinWallet(Wallet::Desktop(bitcoin_wallet.clone())),
            db,
            event_loop_handle: SwapEventLoopHandle(Handle::Desktop(Some(event_loop_handle))),
            taker: Taker::Desktop(Box::new(DesktopSwap {
                bitcoin_wallet,
                monero_wallet,
                env_config,
                monero_receive_pool,
                secret_keys,
                apollo_encryption_key,
                event_emitter,
                apollo,
            })),
        }
    }

    pub(crate) fn from_moksha(bob: Arc<moksha::Bob>, id: Uuid, state: BobState) -> Self {
        Self::moksha(bob, id, state, false)
    }

    pub(crate) fn from_moksha_storage(bob: Arc<moksha::Bob>, id: Uuid, state: BobState) -> Self {
        Self::moksha(bob, id, state, true)
    }

    fn moksha(bob: Arc<moksha::Bob>, id: Uuid, state: BobState, stored: bool) -> Self {
        Swap {
            id,
            state,
            bitcoin_wallet: BitcoinWallet(Wallet::Moksha(bob.clone())),
            db: Arc::new(moksha::EngineDatabase(bob.clone())),
            event_loop_handle: SwapEventLoopHandle(Handle::Moksha {
                bob: bob.clone(),
                swap_id: id,
            }),
            taker: Taker::Moksha { bob, stored },
        }
    }

    pub fn is_desktop(&self) -> bool {
        matches!(self.taker, Taker::Desktop(_))
    }

    pub fn desktop(&self) -> &DesktopSwap {
        let Taker::Desktop(swap) = &self.taker else {
            panic!(
                "This test uses the desktop Bob's wallet, which a moksha Bob does not have. \
                 It cannot run with SWAP_TEST_TAKER=moksha."
            );
        };
        swap
    }
}

pub struct SwapEventLoopHandle(Handle);

enum Handle {
    Desktop(Option<swap_bob::SwapEventLoopHandle>),
    Moksha {
        bob: Arc<moksha::Bob>,
        swap_id: Uuid,
    },
}

impl SwapEventLoopHandle {
    pub async fn abort_swap_setup(&mut self) -> Result<()> {
        match &mut self.0 {
            Handle::Desktop(handle) => {
                handle
                    .as_mut()
                    .context("The event loop handle is lent to the driver")?
                    .abort_swap_setup()
                    .await
            }
            Handle::Moksha { bob, swap_id } => bob.abort_swap_setup(*swap_id).await,
        }
    }
}

pub async fn run(swap: Swap) -> Result<BobState> {
    run_until(swap, is_swap_complete).await
}

pub async fn run_until(mut swap: Swap, is_target_state: fn(&BobState) -> bool) -> Result<BobState> {
    run_swap_until(&mut swap, is_target_state).await
}

pub async fn run_swap_until(
    swap: &mut Swap,
    is_target_state: fn(&BobState) -> bool,
) -> Result<BobState> {
    match &mut swap.taker {
        Taker::Desktop(desktop) => {
            let Handle::Desktop(handle) = &mut swap.event_loop_handle.0 else {
                unreachable!("a desktop swap has a desktop event loop handle");
            };
            let mut driver = swap_bob::Swap {
                state: swap.state.clone(),
                event_loop_handle: handle.take().context("The event loop handle is lent")?,
                db: swap.db.clone(),
                bitcoin_wallet: desktop.bitcoin_wallet.clone(),
                monero_wallet: desktop.monero_wallet.clone(),
                env_config: desktop.env_config,
                id: swap.id,
                monero_receive_pool: desktop.monero_receive_pool.clone(),
                secret_keys: desktop.secret_keys.clone(),
                apollo_encryption_key: desktop.apollo_encryption_key.clone(),
                event_emitter: desktop.event_emitter.clone(),
                apollo: desktop.apollo.clone(),
            };
            let result = swap_bob::run_swap_until(&mut driver, is_target_state).await;
            swap.state = driver.state;
            handle.replace(driver.event_loop_handle);
            result
        }
        Taker::Moksha { bob, stored } => {
            if *stored {
                let loaded = bob.resume(swap.id).await?;
                ensure!(
                    loaded == swap.state,
                    "The engine resumed swap {} in {loaded}, not in {}",
                    swap.id,
                    swap.state
                );
                *stored = false;
            }
            let state = bob
                .run_until(swap.id, swap.state.clone(), is_target_state)
                .await?;
            swap.state = state.clone();
            Ok(state)
        }
    }
}

pub struct BitcoinWallet(Wallet);

enum Wallet {
    Desktop(Arc<dyn bitcoin_wallet::BitcoinWallet>),
    Moksha(Arc<moksha::Bob>),
}

impl BitcoinWallet {
    pub async fn subscribe_to(&self, tx: Box<dyn bitcoin_wallet::Watchable>) -> Subscription {
        match &self.0 {
            Wallet::Desktop(wallet) => Subscription(Watch::Desktop(wallet.subscribe_to(tx).await)),
            Wallet::Moksha(bob) => Subscription(Watch::Moksha {
                bob: bob.clone(),
                txid: tx.id(),
                script: tx.script(),
            }),
        }
    }
}

pub struct Subscription(Watch);

enum Watch {
    Desktop(bitcoin_wallet::Subscription),
    Moksha {
        bob: Arc<moksha::Bob>,
        txid: bitcoin::Txid,
        script: bitcoin::ScriptBuf,
    },
}

impl Subscription {
    pub async fn wait_until_confirmed_with<T>(&self, target: T) -> Result<()>
    where
        T: Into<u32> + Copy,
    {
        match &self.0 {
            Watch::Desktop(subscription) => subscription.wait_until_confirmed_with(target).await,
            Watch::Moksha { bob, txid, script } => {
                bob.wait_until_confirmed(*txid, script.clone(), target.into())
                    .await
            }
        }
    }
}

pub(crate) enum BobBitcoin<'a> {
    Desktop(&'a bitcoin_wallet::Wallet),
    Moksha(&'a moksha::Bob),
}

impl BobBitcoin<'_> {
    pub(crate) async fn sync(&self) -> Result<()> {
        match self {
            BobBitcoin::Desktop(wallet) => wallet.sync().await,
            BobBitcoin::Moksha(bob) => bob.sync().await,
        }
    }

    pub(crate) async fn balance(&self) -> Result<bitcoin::Amount> {
        match self {
            BobBitcoin::Desktop(wallet) => wallet.balance().await,
            BobBitcoin::Moksha(bob) => bob.balance().await,
        }
    }

    pub(crate) async fn transaction_fee(&self, txid: bitcoin::Txid) -> Result<bitcoin::Amount> {
        match self {
            BobBitcoin::Desktop(wallet) => wallet.transaction_fee(txid).await,
            BobBitcoin::Moksha(bob) => bob.transaction_fee(txid).await,
        }
    }

    pub(crate) async fn wallet_spending_transactions(
        &self,
    ) -> Result<Vec<Arc<bitcoin::Transaction>>> {
        match self {
            BobBitcoin::Desktop(wallet) => Ok(wallet.wallet_spending_transactions().await),
            BobBitcoin::Moksha(bob) => bob.wallet_spending_transactions().await,
        }
    }
}

impl crate::Wallet for BobBitcoin<'_> {
    type Amount = bitcoin::Amount;

    async fn refresh(&self) -> Result<()> {
        self.sync().await
    }

    async fn get_balance(&self) -> Result<Self::Amount> {
        self.balance().await
    }
}
