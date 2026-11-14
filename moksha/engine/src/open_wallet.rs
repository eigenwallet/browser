use crate::document::Document;
use crate::swap::{EngineSession, MakerSubscription};
use crate::sync::WalletSync;
use crate::wallet::WalletState;
use anyhow::{Context, Result};
use std::cell::RefCell;
use std::rc::Rc;

pub(crate) const NO_WALLET: &str = "No wallet yet — create or restore one first";

pub(crate) struct OpenWallet {
    pub(crate) wallet: WalletState,
    pub(crate) document: Document,
    pub(crate) sync: WalletSync,
    pub(crate) session: RefCell<Option<EngineSession>>,
    pub(crate) maker: RefCell<Option<MakerSubscription>>,
}

thread_local! {
    static OPEN_WALLET: RefCell<Option<Rc<OpenWallet>>> = const { RefCell::new(None) };
}

impl OpenWallet {
    pub(crate) fn new(wallet: WalletState, document: Document, sync: WalletSync) -> Self {
        Self {
            wallet,
            document,
            sync,
            session: RefCell::new(None),
            maker: RefCell::new(None),
        }
    }

    pub(crate) fn if_still_open<R>(self: &Rc<Self>, f: impl FnOnce(&Self) -> R) -> Result<R> {
        let open = open()?;
        anyhow::ensure!(
            Rc::ptr_eq(&open, self),
            "The wallet was replaced while this was built for the previous one"
        );

        Ok(f(&open))
    }

    pub(crate) async fn shut_down(&self) -> Result<()> {
        drop(self.session.borrow_mut().take());
        drop(self.maker.borrow_mut().take());

        self.sync.stop().await
    }
}

pub(crate) fn open() -> Result<Rc<OpenWallet>> {
    OPEN_WALLET.with(|slot| {
        slot.try_borrow()
            .context("The open wallet is already borrowed")?
            .clone()
            .context(NO_WALLET)
    })
}

pub(crate) fn with_open<R>(f: impl FnOnce(&OpenWallet) -> R) -> Result<R> {
    let open = open()?;

    Ok(f(&open))
}

pub(crate) fn is_open() -> Result<bool> {
    OPEN_WALLET.with(|slot| {
        Ok(slot
            .try_borrow()
            .context("The open wallet is already borrowed")?
            .is_some())
    })
}

pub(crate) fn install(wallet: OpenWallet) -> Result<Option<Rc<OpenWallet>>> {
    OPEN_WALLET.with(|slot| {
        Ok(slot
            .try_borrow_mut()
            .context("The open wallet is already borrowed")?
            .replace(Rc::new(wallet)))
    })
}
