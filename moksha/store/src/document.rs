use crate::log::{ChangeLog, ChangeRecord, Durability, LogError, Record, StoredRecord};
use automerge::{ActorId, AutoCommit, Change};
use futures::{
    channel::oneshot,
    lock::{Mutex, OwnedMutexGuard},
};
use std::{
    cell::{Cell, RefCell},
    rc::{Rc, Weak},
    sync::Arc,
};
use tracing::{Instrument, Span};
use wasm_bindgen::{prelude::wasm_bindgen, JsValue};

#[derive(Debug, thiserror::Error)]
pub enum DocumentError {
    #[error(transparent)]
    Log(#[from] LogError),
    #[error("The Automerge document is already borrowed")]
    AlreadyBorrowed,
    #[error("The Automerge log records are already borrowed")]
    RecordsAlreadyBorrowed,
    #[error("Invalid Automerge change at log byte {offset}: {message}")]
    InvalidChange { offset: i64, message: String },
    #[error("Failed to apply Automerge change at log byte {offset}: {message}")]
    ApplyChange { offset: i64, message: String },
    #[error("Invalid remote Automerge change: {0}")]
    InvalidRemoteChange(String),
    #[error("Failed to apply a remote Automerge change: {0}")]
    ApplyRemoteChange(String),
    #[error("Failed to read the Automerge document")]
    Read(#[source] anyhow::Error),
    #[error("Failed to mutate the Automerge document")]
    Mutation(#[source] anyhow::Error),
    #[error("One Automerge transaction produced {0} changes")]
    UnexpectedChangeCount(usize),
    #[error("The document writer stopped without an acknowledgement")]
    WriterStopped,
}

const _: () = assert!(usize::BITS == 32);

const RETRY_INITIAL_MS: i32 = 4_000;
const RETRY_MAX_MS: i32 = 10_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DocumentStats {
    pub bytes: u64,
    pub durable: bool,
    pub unflushed_bytes: u64,
    pub last_flush_error: Option<String>,
    pub records: u32,
    pub changes: u32,
    pub ours_changes: u32,
    pub skipped_blobs: u32,
    pub heads: u32,
    pub missing_deps: u32,
}

#[derive(Clone)]
pub struct Document {
    inner: Rc<LoggedDocument>,
}

struct LoggedDocument {
    document: RefCell<AutoCommit>,
    records: RefCell<Vec<StoredRecord>>,
    log: Arc<Mutex<ChangeLog>>,
    wake_sync: fn() -> anyhow::Result<()>,
    retry_running: Cell<bool>,
}

impl Document {
    pub async fn open(
        name: &str,
        actor: ActorId,
        wake_sync: fn() -> anyhow::Result<()>,
    ) -> Result<Self, DocumentError> {
        let log = ChangeLog::open(name).await?;
        let mut document = AutoCommit::new().with_actor(actor);
        for record in log.records() {
            let Record::Change(change) = &record.record else {
                continue;
            };
            let change = Change::from_bytes(change.bytes.clone()).map_err(|error| {
                DocumentError::InvalidChange {
                    offset: record.id,
                    message: error.to_string(),
                }
            })?;
            document
                .apply_changes([change])
                .map_err(|error| DocumentError::ApplyChange {
                    offset: record.id,
                    message: error.to_string(),
                })?;
        }
        Ok(Self {
            inner: Rc::new(LoggedDocument {
                document: RefCell::new(document),
                records: RefCell::new(log.records().to_vec()),
                retry_running: Cell::new(false),
                log: Arc::new(Mutex::new(log)),
                wake_sync,
            }),
        })
    }

    pub fn with_document<T>(
        &self,
        operation: impl FnOnce(&AutoCommit) -> T,
    ) -> Result<T, DocumentError> {
        let document = self
            .inner
            .document
            .try_borrow()
            .map_err(|_| DocumentError::AlreadyBorrowed)?;
        Ok(operation(&document))
    }

    pub fn read<T>(
        &self,
        operation: impl FnOnce(&AutoCommit) -> anyhow::Result<T>,
    ) -> Result<T, DocumentError> {
        self.with_document(operation)?.map_err(DocumentError::Read)
    }

    pub async fn change_best_effort<T>(
        &self,
        operation: impl FnOnce(&mut AutoCommit) -> anyhow::Result<T>,
    ) -> Result<T, DocumentError> {
        self.change_with(operation, Durability::BestEffort).await
    }

    pub async fn change_durable<T>(
        &self,
        operation: impl FnOnce(&mut AutoCommit) -> anyhow::Result<T>,
    ) -> Result<T, DocumentError> {
        self.change_with(operation, Durability::Required).await
    }

    async fn change_with<T>(
        &self,
        operation: impl FnOnce(&mut AutoCommit) -> anyhow::Result<T>,
        durability: Durability,
    ) -> Result<T, DocumentError> {
        let log = self.inner.log.clone().lock_owned().await;
        let mut document = self.with_document(AutoCommit::clone)?;
        let created_at_ms = now_millis();
        let heads = document.get_heads();
        let value = operation(&mut document).map_err(DocumentError::Mutation)?;
        if document.commit().is_none() {
            return Ok(value);
        }
        let mut changes = document.get_changes(&heads);
        if changes.len() != 1 {
            return Err(DocumentError::UnexpectedChangeCount(changes.len()));
        }
        let record = Record::Change(ChangeRecord {
            created_at_ms,
            ours: true,
            bytes: changes.remove(0).raw_bytes().to_vec(),
        });
        self.append(log, Some(document), vec![record], durability, true)
            .await?;
        Ok(value)
    }

    pub async fn receive(&self, bytes: Vec<u8>) -> Result<(), DocumentError> {
        self.receive_with(vec![bytes], now_millis(), Durability::BestEffort)
            .await
    }

    pub async fn receive_all_durable(&self, changes: Vec<Vec<u8>>) -> Result<(), DocumentError> {
        self.receive_with(changes, now_millis(), Durability::Required)
            .await
    }

    pub async fn receive_created_at(
        &self,
        bytes: Vec<u8>,
        created_at_ms: i64,
    ) -> Result<(), DocumentError> {
        self.receive_with(vec![bytes], created_at_ms, Durability::BestEffort)
            .await
    }

    async fn receive_with(
        &self,
        changes: Vec<Vec<u8>>,
        created_at_ms: i64,
        durability: Durability,
    ) -> Result<(), DocumentError> {
        let decoded = changes
            .iter()
            .map(|bytes| Change::from_bytes(bytes.clone()))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| DocumentError::InvalidRemoteChange(error.to_string()))?;
        let log = self.inner.log.clone().lock_owned().await;
        let mut document = self.with_document(AutoCommit::clone)?;
        document
            .apply_changes(decoded)
            .map_err(|error| DocumentError::ApplyRemoteChange(error.to_string()))?;
        let records = changes
            .into_iter()
            .map(|bytes| {
                Record::Change(ChangeRecord {
                    created_at_ms,
                    ours: false,
                    bytes,
                })
            })
            .collect();
        self.append(log, Some(document), records, durability, false)
            .await
    }

    async fn append(
        &self,
        mut log: OwnedMutexGuard<ChangeLog>,
        document: Option<AutoCommit>,
        records: Vec<Record>,
        durability: Durability,
        notify_sync: bool,
    ) -> Result<(), DocumentError> {
        let inner = self.inner.clone();
        let (reply, response) = oneshot::channel();
        wasm_bindgen_futures::spawn_local(
            async move {
                let result = inner
                    .append(&mut log, document, records, durability, notify_sync)
                    .await;
                if let Err(Err(error)) = reply.send(result) {
                    tracing::error!(
                        error = %error,
                        "A document write failed after its caller stopped"
                    );
                }
            }
            .instrument(Span::current()),
        );
        response.await.map_err(|_| DocumentError::WriterStopped)?
    }

    pub async fn wait_for_writes(&self) {
        let _log = self.inner.log.lock().await;
    }

    pub async fn ensure_durable(&self) -> Result<(), DocumentError> {
        let mut log = self.inner.log.lock().await;
        log.ensure_durable().await.map_err(Into::into)
    }

    pub async fn diagnostics(&self) -> Result<DocumentStats, DocumentError> {
        let log = self.inner.log.lock().await;
        let records = log.records();
        let mut document = self
            .inner
            .document
            .try_borrow_mut()
            .map_err(|_| DocumentError::AlreadyBorrowed)?;
        let heads = document.get_heads().len();
        let missing_deps = document.get_missing_deps(&[]).len();
        drop(document);

        let mut changes = 0;
        let mut ours_changes = 0;
        let mut skipped_blobs = 0;
        for record in records {
            match &record.record {
                Record::Change(change) => {
                    changes += 1;
                    ours_changes += u32::from(change.ours);
                }
                Record::SkippedBlob { .. } => skipped_blobs += 1,
                Record::Baseline => {}
            }
        }
        Ok(DocumentStats {
            bytes: log.byte_len() as u64,
            durable: log.is_durable(),
            unflushed_bytes: log.unflushed_bytes() as u64,
            last_flush_error: log.last_flush_error().map(str::to_owned),
            records: records.len() as u32,
            changes,
            ours_changes,
            skipped_blobs,
            heads: heads as u32,
            missing_deps: missing_deps as u32,
        })
    }

    pub async fn skip(&self, blob_id: [u8; 32]) -> Result<(), DocumentError> {
        let log = self.inner.log.clone().lock_owned().await;
        let skipped = log.records().iter().any(|record| {
            matches!(&record.record, Record::SkippedBlob { blob_id: stored } if *stored == blob_id)
        });
        if skipped {
            return Ok(());
        }
        let record = Record::SkippedBlob { blob_id };
        self.append(log, None, vec![record], Durability::BestEffort, false)
            .await
    }

    pub fn log_records(&self) -> Result<Vec<StoredRecord>, DocumentError> {
        Ok(self
            .inner
            .records
            .try_borrow()
            .map_err(|_| DocumentError::RecordsAlreadyBorrowed)?
            .clone())
    }

    pub fn actor(&self) -> Result<ActorId, DocumentError> {
        self.with_document(|document| document.get_actor().clone())
    }
}

impl LoggedDocument {
    async fn append(
        self: &Rc<Self>,
        log: &mut ChangeLog,
        document: Option<AutoCommit>,
        records: Vec<Record>,
        durability: Durability,
        notify_sync: bool,
    ) -> Result<(), DocumentError> {
        let stored = log.append(records, durability).await?;
        if let Some(document) = document {
            *self.document.borrow_mut() = document;
        }
        self.records.borrow_mut().extend_from_slice(stored);
        if !log.is_durable() {
            self.start_retry();
        }
        if !notify_sync {
            return Ok(());
        }
        if let Err(error) = (self.wake_sync)() {
            tracing::warn!(
                error = format!("{error:#}"),
                "Could not tell wallet synchronization about a new change",
            );
        }
        Ok(())
    }

    fn start_retry(self: &Rc<Self>) {
        if self.retry_running.replace(true) {
            return;
        }
        let document = Rc::downgrade(self);
        wasm_bindgen_futures::spawn_local(async move {
            let retried = retry_until_durable(&document).await;
            if let Some(document) = document.upgrade() {
                document.retry_running.set(false);
            }
            if let Err(error) = retried {
                tracing::error!(
                    error = %error,
                    "The retry of a refused Automerge log write stopped"
                );
            }
        });
    }

    async fn flush_if_dirty(self: &Rc<Self>) -> bool {
        let mut log = self.log.lock().await;
        if Rc::strong_count(self) == 1 {
            return true;
        }
        if log.flush_if_dirty().await.is_err() {
            tracing::warn!(
                error = log.last_flush_error(),
                unflushed_bytes = log.unflushed_bytes(),
                log_bytes = log.byte_len(),
                "Storage still refuses the Automerge log; retrying later"
            );
        }
        log.is_durable()
    }
}

async fn retry_until_durable(document: &Weak<LoggedDocument>) -> Result<(), String> {
    let mut delay = RETRY_INITIAL_MS;
    loop {
        sleep(delay).await?;
        let Some(document) = document.upgrade() else {
            return Ok(());
        };
        if document.flush_if_dirty().await {
            return Ok(());
        }
        delay = (delay * 2).min(RETRY_MAX_MS);
    }
}

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_name = setTimeout)]
    fn set_timeout(handler: &js_sys::Function, timeout_ms: i32) -> JsValue;
}

async fn sleep(milliseconds: i32) -> Result<(), String> {
    let promise = js_sys::Promise::new(&mut |resolve, _reject| {
        set_timeout(&resolve, milliseconds);
    });
    wasm_bindgen_futures::JsFuture::from(promise)
        .await
        .map_err(|error| format!("The retry timer failed: {error:?}"))?;
    Ok(())
}

fn now_millis() -> i64 {
    moksha_time::now_micros() / 1_000
}

#[cfg(test)]
mod browser_tests;
