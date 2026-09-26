use crate::log::{ChangeLog, ChangeRecord, Record, StoredRecord};
use anyhow::{bail, Context, Result};
use automerge::{ActorId, AutoCommit, Change};
use std::{cell::RefCell, rc::Rc};

#[derive(Clone)]
pub(crate) struct Document {
    inner: Rc<RefCell<Option<LoggedDocument>>>,
}

struct LoggedDocument {
    document: AutoCommit,
    log: ChangeLog,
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
            inner: Rc::new(RefCell::new(Some(LoggedDocument { document, log }))),
        })
    }

    #[cfg(test)]
    pub(crate) async fn temporary(actor: ActorId) -> Result<Self> {
        Self::open(&format!("document-test-{}", uuid::Uuid::new_v4()), actor).await
    }

    pub(crate) fn read<T>(&self, operation: impl FnOnce(&AutoCommit) -> Result<T>) -> Result<T> {
        let inner = self.inner.try_borrow().map_err(|_| {
            anyhow::anyhow!("The Automerge document is already borrowed by another operation")
        })?;
        let document = inner
            .as_ref()
            .context("This Automerge document handle is poisoned")?;
        operation(&document.document)
    }

    pub(crate) fn change<T>(
        &self,
        operation: impl FnOnce(&mut AutoCommit) -> Result<T>,
    ) -> Result<T> {
        let mut slot = self.inner.try_borrow_mut().map_err(|_| {
            anyhow::anyhow!("The Automerge document is already borrowed by another operation")
        })?;
        let Some(inner) = slot.as_mut() else {
            bail!("This Automerge document handle is poisoned");
        };
        let created_at_ms = now_millis()?;
        let heads = inner.document.get_heads();
        let value = match operation(&mut inner.document) {
            Ok(value) => value,
            Err(error) => {
                slot.take();
                return Err(error).context("Failed to mutate the Automerge document");
            }
        };
        let Some(_) = inner.document.commit() else {
            return Ok(value);
        };
        let mut changes = inner.document.get_changes(&heads);
        if changes.len() != 1 {
            let count = changes.len();
            slot.take();
            bail!("One Automerge transaction produced {count} changes");
        }
        let change = changes.remove(0);
        let record = Record::Change(ChangeRecord {
            created_at_ms,
            ours: true,
            bytes: change.raw_bytes().to_vec(),
        });
        if let Err(error) = inner.log.append(record) {
            slot.take();
            return Err(error).context("Failed to make the Automerge change durable");
        }
        crate::sync::wake();

        Ok(value)
    }

    pub(crate) fn receive(&self, bytes: Vec<u8>) -> Result<()> {
        let change =
            Change::from_bytes(bytes.clone()).context("Invalid remote Automerge change")?;
        let mut slot = self.inner.try_borrow_mut().map_err(|_| {
            anyhow::anyhow!("The Automerge document is already borrowed by another operation")
        })?;
        let Some(inner) = slot.as_mut() else {
            bail!("This Automerge document handle is poisoned");
        };

        let mut updated = inner.document.clone();
        updated
            .apply_changes([change])
            .context("Failed to apply a remote Automerge change")?;
        let record = Record::Change(ChangeRecord {
            created_at_ms: now_millis()?,
            ours: false,
            bytes,
        });
        if let Err(error) = inner.log.append(record) {
            slot.take();
            return Err(error).context("Failed to make a remote Automerge change durable");
        }
        inner.document = updated;

        Ok(())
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

    pub(crate) fn receive_missing_changes(&self, changes: &[Change]) -> Result<()> {
        let mut stored = std::collections::HashSet::new();
        for record in self.log_records()? {
            if let Record::Change(change) = record.record {
                stored.insert(Change::from_bytes(change.bytes)?.hash());
            }
        }
        for change in changes {
            if stored.insert(change.hash()) {
                self.receive(change.raw_bytes().to_vec())?;
            }
        }
        Ok(())
    }

    pub(crate) fn skip(&self, blob_id: [u8; 32]) -> Result<()> {
        if self.log_records()?.iter().any(|record| {
            matches!(
                &record.record,
                Record::SkippedBlob { blob_id: stored } if *stored == blob_id
            )
        }) {
            return Ok(());
        }
        self.append_metadata(Record::SkippedBlob { blob_id })
    }

    pub(crate) fn log_records(&self) -> Result<Vec<StoredRecord>> {
        let inner = self.inner.try_borrow().map_err(|_| {
            anyhow::anyhow!("The Automerge document is already borrowed by another operation")
        })?;
        let document = inner
            .as_ref()
            .context("This Automerge document handle is poisoned")?;
        Ok(document.log.records().to_vec())
    }

    pub(crate) fn actor(&self) -> Result<ActorId> {
        self.read(|document| Ok(document.get_actor().clone()))
    }

    fn append_metadata(&self, record: Record) -> Result<()> {
        let mut slot = self.inner.try_borrow_mut().map_err(|_| {
            anyhow::anyhow!("The Automerge document is already borrowed by another operation")
        })?;
        let Some(inner) = slot.as_mut() else {
            bail!("This Automerge document handle is poisoned");
        };
        if let Err(error) = inner.log.append(record) {
            slot.take();
            return Err(error).context("Failed to append Automerge sync metadata");
        }
        Ok(())
    }

    #[cfg(test)]
    fn close_log_for_test(&self) {
        self.inner
            .borrow()
            .as_ref()
            .expect("live document")
            .log
            .close_for_test();
    }
}

fn now_millis() -> Result<i64> {
    Ok(crate::wallet::now_micros() / 1_000)
}

#[cfg(test)]
mod browser_tests {
    use super::*;
    use automerge::{transaction::Transactable, ReadDoc, ROOT};

    fn actor(value: u8) -> ActorId {
        ActorId::from(vec![value; 16])
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires dedicated browser worker OPFS"]
    async fn reload_then_append_writes_one_new_change() {
        let name = format!("document-reload-append-{}", uuid::Uuid::new_v4());
        let document = Document::open(&name, actor(1))
            .await
            .expect("open document");
        document
            .change(|document| document.put(ROOT, "first", "one").map_err(Into::into))
            .expect("write first change");
        assert_eq!(document.log_records().expect("read log").len(), 1);
        drop(document);

        let document = Document::open(&name, actor(1))
            .await
            .expect("reload document");
        document
            .change(|document| document.put(ROOT, "second", "two").map_err(Into::into))
            .expect("write second change");
        let records = document.log_records().expect("read log");
        assert_eq!(records.len(), 2);
        let Record::Change(second) = &records[1].record else {
            panic!("second record is not a change")
        };
        assert!(
            second.bytes.len()
                < records
                    .iter()
                    .map(|record| match &record.record {
                        Record::Change(change) => change.bytes.len(),
                        _ => 0,
                    })
                    .sum()
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires dedicated browser worker OPFS"]
    async fn an_orphan_survives_reload_and_resolves_with_its_dependency() {
        let source = Document::temporary(actor(2)).await.expect("open source");
        source
            .change(|document| document.put(ROOT, "first", "one").map_err(Into::into))
            .expect("write dependency");
        source
            .change(|document| document.put(ROOT, "second", "two").map_err(Into::into))
            .expect("write dependent change");
        let records = source.log_records().expect("read source log");
        let changes: Vec<Vec<u8>> = records
            .iter()
            .filter_map(|record| match &record.record {
                Record::Change(change) => Some(change.bytes.clone()),
                _ => None,
            })
            .collect();

        let name = format!("document-orphan-reload-{}", uuid::Uuid::new_v4());
        let target = Document::open(&name, actor(3)).await.expect("open target");
        target.receive(changes[1].clone()).expect("queue orphan");
        drop(target);
        let target = Document::open(&name, actor(3))
            .await
            .expect("reload orphan");
        target
            .receive(changes[0].clone())
            .expect("apply dependency");
        target
            .read(|document| {
                assert!(document.get(ROOT, "first")?.is_some());
                assert!(document.get(ROOT, "second")?.is_some());
                Ok(())
            })
            .expect("read converged document");
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires dedicated browser worker OPFS"]
    async fn a_skipped_blob_id_is_durable_and_idempotent() {
        let name = format!("document-skipped-blob-{}", uuid::Uuid::new_v4());
        let document = Document::open(&name, actor(5))
            .await
            .expect("open document");
        document.skip([7; 32]).expect("record skipped blob");
        document.skip([7; 32]).expect("repeat skipped blob");
        assert_eq!(document.log_records().expect("read log").len(), 1);
        drop(document);

        let document = Document::open(&name, actor(5))
            .await
            .expect("reload document");
        assert_eq!(
            document.log_records().expect("read reloaded log")[0].record,
            Record::SkippedBlob { blob_id: [7; 32] }
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires dedicated browser worker OPFS"]
    async fn a_failed_change_append_drops_the_document() {
        let document = Document::temporary(actor(4)).await.expect("open document");
        document.close_log_for_test();
        assert!(document
            .change(|document| document.put(ROOT, "first", "one").map_err(Into::into))
            .is_err());
        assert!(document.read(|_| Ok(())).is_err());
        assert!(document
            .change(|document| document.put(ROOT, "second", "two").map_err(Into::into))
            .is_err());
    }
}

#[cfg(test)]
mod browser_tests_contract {
    use super::*;

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires dedicated browser worker OPFS"]
    async fn document_contract() {
        use automerge::{transaction::Transactable, ReadDoc, ROOT};

        fn actor(value: u8) -> ActorId {
            ActorId::from(vec![value; 16])
        }

        let source_name = format!("document-contract-source-{}", uuid::Uuid::new_v4());
        let source = Document::open(&source_name, actor(1))
            .await
            .expect("open source document");
        source
            .change(|document| document.put(ROOT, "first", "one").map_err(Into::into))
            .expect("write dependency");
        let first_size = source
            .log_records()
            .expect("read source log")
            .iter()
            .map(|record| match &record.record {
                Record::Change(change) => change.bytes.len(),
                _ => 0,
            })
            .sum::<usize>();
        drop(source);

        let source = Document::open(&source_name, actor(1))
            .await
            .expect("reload source document");
        source
            .change(|document| document.put(ROOT, "second", "two").map_err(Into::into))
            .expect("write dependent change");
        let records = source.log_records().expect("read source log");
        let changes = records
            .iter()
            .filter_map(|record| match &record.record {
                Record::Change(change) => Some(change.bytes.clone()),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(records.len(), 2);
        assert_eq!(changes.len(), 2);
        assert_eq!(changes[0].len(), first_size);

        let target_name = format!("document-contract-target-{}", uuid::Uuid::new_v4());
        let target = Document::open(&target_name, actor(2))
            .await
            .expect("open target document");
        target
            .change(|document| document.put(ROOT, "target", "three").map_err(Into::into))
            .expect("write target profile change");
        let target_change = target
            .log_records()
            .expect("read target log")
            .into_iter()
            .find_map(|record| match record.record {
                Record::Change(change) => Some(change.bytes),
                _ => None,
            })
            .expect("target profile change");
        source
            .receive(target_change)
            .expect("merge target profile into source profile");
        target.receive(changes[1].clone()).expect("queue orphan");
        drop(target);
        let target = Document::open(&target_name, actor(2))
            .await
            .expect("reload orphan");
        target
            .receive(changes[0].clone())
            .expect("apply dependency");
        target
            .read(|document| {
                assert!(document.get(ROOT, "first")?.is_some());
                assert!(document.get(ROOT, "second")?.is_some());
                assert!(document.get(ROOT, "target")?.is_some());
                Ok(())
            })
            .expect("read converged document");
        source
            .read(|document| {
                assert!(document.get(ROOT, "first")?.is_some());
                assert!(document.get(ROOT, "second")?.is_some());
                assert!(document.get(ROOT, "target")?.is_some());
                Ok(())
            })
            .expect("read source profile after convergence");

        let poisoned_name = format!("document-contract-poison-{}", uuid::Uuid::new_v4());
        let poisoned = Document::open(&poisoned_name, actor(3))
            .await
            .expect("open document for append failure");
        poisoned.close_log_for_test();
        assert!(poisoned
            .change(|document| document.put(ROOT, "lost", "change").map_err(Into::into))
            .is_err());
        assert!(poisoned.read(|_| Ok(())).is_err());
        assert!(poisoned
            .change(|document| document.put(ROOT, "later", "change").map_err(Into::into))
            .is_err());
    }
}
