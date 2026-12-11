use anyhow::{anyhow, Context, Result};
use futures::{
    channel::{mpsc, oneshot},
    future::LocalBoxFuture,
    stream::FuturesUnordered,
    Future, FutureExt, StreamExt,
};
use std::collections::HashSet;
use std::rc::Rc;
use uuid::Uuid;

type WithdrawalFactory = Box<dyn FnOnce() -> LocalBoxFuture<'static, ()>>;

#[derive(Clone)]
pub(crate) struct WithdrawalHandle {
    sender: Rc<mpsc::UnboundedSender<Start>>,
}

pub(crate) struct Withdrawals {
    handle: WithdrawalHandle,
    #[allow(dead_code)]
    shutdown: oneshot::Sender<()>,
}

struct Start {
    flow_id: Uuid,
    withdrawal: WithdrawalFactory,
    reply: oneshot::Sender<Result<()>>,
}

pub(crate) fn start() -> Withdrawals {
    let (withdrawals, actor) = build();
    wasm_bindgen_futures::spawn_local(actor);
    withdrawals
}

fn build() -> (Withdrawals, LocalBoxFuture<'static, ()>) {
    let (sender, receiver) = mpsc::unbounded();
    let (shutdown, stopped) = oneshot::channel();
    let withdrawals = Withdrawals {
        handle: WithdrawalHandle {
            sender: Rc::new(sender),
        },
        shutdown,
    };

    (withdrawals, run(receiver, stopped).boxed_local())
}

impl Withdrawals {
    pub(crate) fn handle(&self) -> WithdrawalHandle {
        self.handle.clone()
    }
}

impl WithdrawalHandle {
    pub(crate) async fn start<F, Fut>(&self, flow_id: Uuid, withdrawal: F) -> Result<()>
    where
        F: FnOnce() -> Fut + 'static,
        Fut: Future<Output = ()> + 'static,
    {
        let withdrawal = Box::new(move || withdrawal().boxed_local());
        let (reply, response) = oneshot::channel();
        self.sender
            .unbounded_send(Start {
                flow_id,
                withdrawal,
                reply,
            })
            .map_err(|_| anyhow!("The withdrawal actor has stopped"))?;
        response
            .await
            .context("The withdrawal actor stopped without answering a start request")?
    }
}

async fn run(mut requests: mpsc::UnboundedReceiver<Start>, shutdown: oneshot::Receiver<()>) {
    let mut running = HashSet::new();
    let mut withdrawals = FuturesUnordered::new();
    let mut shutdown = shutdown.fuse();

    loop {
        futures::select_biased! {
            _ = shutdown => return,
            request = requests.next() => {
                let Some(Start { flow_id, withdrawal, reply }) = request else {
                    return;
                };
                if !running.insert(flow_id) {
                    let _ = reply.send(Err(anyhow!("Withdrawal {flow_id} is already running")));
                    continue;
                }
                withdrawals.push(withdrawal().map(move |()| flow_id));
                let _ = reply.send(Ok(()));
            }
            flow_id = withdrawals.select_next_some() => {
                running.remove(&flow_id);
            }
        }
    }
}

#[cfg(test)]
mod tests;
