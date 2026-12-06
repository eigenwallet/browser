use anyhow::Result;
use automerge::ActorId;
use moksha_store::document::Document;
use moksha_sync::WalletSync;

pub(crate) async fn open(name: &str, actor: ActorId) -> Result<Document> {
    Ok(Document::open(name, actor, wake_sync).await?)
}

fn wake_sync() -> Result<()> {
    if !crate::open_wallet::is_open()? {
        return Ok(());
    }

    let WalletSync::Running(active) = crate::open_wallet::with_open(|open| open.sync.clone())?
    else {
        return Ok(());
    };

    active.log_changed();

    Ok(())
}
