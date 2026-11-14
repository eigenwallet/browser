use crate::log::{ChangeLog, ChangeRecord, Record, StoredRecord};
use anyhow::{Context, Result};
use automerge::{ActorId, AutoCommit, Change};
use futures::{
    channel::oneshot,
    lock::{Mutex, OwnedMutexGuard},
};
use std::{cell::RefCell, rc::Rc, sync::Arc};

#[derive(Clone)]
pub(crate) struct Document {
    inner: Rc<LoggedDocument>,
}

struct LoggedDocument {
    document: RefCell<Option<AutoCommit>>,
    records: RefCell<Vec<StoredRecord>>,
    log: Arc<Mutex<ChangeLog>>,
}

struct PendingWrite<'a> {
    inner: &'a LoggedDocument,
    completed: bool,
}

impl Drop for PendingWrite<'_> {
    fn drop(&mut self) {
        if !self.completed {
            self.inner.document.borrow_mut().take();
        }
    }
}

impl Document {
    pub(crate) async fn open(name: &str, actor: ActorId) -> Result<Self> {
        let log = ChangeLog::open(name).await?;
        let mut document = AutoCommit::new().with_actor(actor);
        for record in log.records() {
            let Record::Change(change) = &record.record else {
                continue;
            };
            let change = Change::from_bytes(change.bytes.clone())
                .with_context(|| format!("Invalid Automerge change at log byte {}", record.id))?;
            document
                .apply_changes([change])
                .with_context(|| format!("Failed to apply change at log byte {}", record.id))?;
        }
        Ok(Self {
            inner: Rc::new(LoggedDocument {
                document: RefCell::new(Some(document)),
                records: RefCell::new(log.records().to_vec()),
                log: Arc::new(Mutex::new(log)),
            }),
        })
    }

    #[cfg(test)]
    pub(crate) async fn temporary(actor: ActorId) -> Result<Self> {
        Self::open(&format!("document-test-{}", uuid::Uuid::new_v4()), actor).await
    }

    pub(crate) fn read<T>(&self, operation: impl FnOnce(&AutoCommit) -> Result<T>) -> Result<T> {
        let slot = self
            .inner
            .document
            .try_borrow()
            .context("The Automerge document is already borrowed")?;
        operation(
            slot.as_ref()
                .context("This Automerge document handle is poisoned")?,
        )
    }

    pub(crate) async fn change<T>(
        &self,
        operation: impl FnOnce(&mut AutoCommit) -> Result<T>,
    ) -> Result<T> {
        let log = self.inner.log.clone().lock_owned().await;
        let mut document = self.read(|document| Ok(document.clone()))?;
        let created_at_ms = now_millis()?;
        let heads = document.get_heads();
        let value = operation(&mut document).context("Failed to mutate the Automerge document")?;
        if document.commit().is_none() {
            return Ok(value);
        }
        let mut changes = document.get_changes(&heads);
        anyhow::ensure!(
            changes.len() == 1,
            "One Automerge transaction produced {} changes",
            changes.len()
        );
        let record = Record::Change(ChangeRecord {
            created_at_ms,
            ours: true,
            bytes: changes.remove(0).raw_bytes().to_vec(),
        });
        self.append(log, Some(document), record, true).await?;
        Ok(value)
    }

    pub(crate) async fn receive(&self, bytes: Vec<u8>) -> Result<()> {
        self.receive_created_at(bytes, now_millis()?).await
    }

    pub(crate) async fn receive_created_at(
        &self,
        bytes: Vec<u8>,
        created_at_ms: i64,
    ) -> Result<()> {
        let change =
            Change::from_bytes(bytes.clone()).context("Invalid remote Automerge change")?;
        let log = self.inner.log.clone().lock_owned().await;
        let mut document = self.read(|document| Ok(document.clone()))?;
        document
            .apply_changes([change])
            .context("Failed to apply a remote Automerge change")?;
        let record = Record::Change(ChangeRecord {
            created_at_ms,
            ours: false,
            bytes,
        });
        self.append(log, Some(document), record, false).await
    }

    async fn append(
        &self,
        mut log: OwnedMutexGuard<ChangeLog>,
        document: Option<AutoCommit>,
        record: Record,
        notify_sync: bool,
    ) -> Result<()> {
        let inner = self.inner.clone();
        let (reply, response) = oneshot::channel();
        wasm_bindgen_futures::spawn_local(async move {
            let result = async {
                let mut pending = PendingWrite {
                    inner: &inner,
                    completed: false,
                };
                let id = log
                    .append(record.clone())
                    .await
                    .context("Failed to make the Automerge record durable")?;
                if let Some(document) = document {
                    inner.document.borrow_mut().replace(document);
                }
                inner.records.borrow_mut().push(StoredRecord { id, record });
                pending.completed = true;
                if notify_sync {
                    if let Err(error) = crate::sync::wake() {
                        tracing::warn!(
                            target: "moksha_engine",
                            error = format!("{error:#}"),
                            "Could not tell wallet synchronization about a new change",
                        );
                    }
                }
                Ok(())
            }
            .await;
            if let Err(Err(error)) = reply.send(result) {
                tracing::error!(%error, "A document write failed after its caller stopped");
            }
        });
        response
            .await
            .context("The document writer stopped without an acknowledgement")?
    }

    pub(crate) async fn wait_for_writes(&self) -> Result<()> {
        let _log = self.inner.log.lock().await;
        self.read(|_| Ok(()))
    }

    pub(crate) fn validate_merge(&self, changes: &[Change]) -> Result<()> {
        self.read(|document| {
            let mut merged = document.clone();
            merged
                .apply_changes(changes.iter().cloned())
                .context("Could not merge backup changes")?;
            anyhow::ensure!(
                merged.get_missing_deps(&[]).is_empty(),
                "The merged backup has missing changes"
            );
            crate::database::validate_backup_document(&merged)
        })
    }

    pub(crate) async fn receive_missing_changes(&self, changes: &[Change]) -> Result<()> {
        let mut stored = std::collections::HashSet::new();
        for record in self.log_records()? {
            if let Record::Change(change) = record.record {
                stored.insert(Change::from_bytes(change.bytes)?.hash());
            }
        }
        let mut merged = false;
        for change in changes {
            if stored.insert(change.hash()) {
                self.receive(change.raw_bytes().to_vec()).await?;
                merged = true;
            }
        }
        if merged {
            crate::apollo::wake();
        }
        Ok(())
    }

    pub(crate) async fn skip(&self, blob_id: [u8; 32]) -> Result<()> {
        let log = self.inner.log.clone().lock_owned().await;
        self.read(|_| Ok(()))?;
        if self.log_records()?.iter().any(|record| matches!(&record.record, Record::SkippedBlob { blob_id: stored } if *stored == blob_id)) { return Ok(()); }
        let record = Record::SkippedBlob { blob_id };
        self.append(log, None, record, false).await
    }

    pub(crate) fn log_records(&self) -> Result<Vec<StoredRecord>> {
        self.read(|_| Ok(self.inner.records.borrow().clone()))
    }

    pub(crate) fn actor(&self) -> Result<ActorId> {
        self.read(|document| Ok(document.get_actor().clone()))
    }

    #[cfg(test)]
    fn close_log_for_test(&self) {
        self.inner
            .log
            .try_lock()
            .expect("idle log")
            .close_for_test();
    }
}

fn now_millis() -> Result<i64> {
    Ok(crate::wallet::now_micros() / 1_000)
}

#[cfg(test)]
mod browser_tests;
