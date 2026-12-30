use super::*;
use crate::log::Record;
use automerge::{transaction::Transactable, ReadDoc, ROOT};

async fn open(name: &str, actor: ActorId) -> Result<Document, DocumentError> {
    Document::open(name, actor, || Ok(())).await
}

async fn temporary(actor: ActorId) -> Result<Document, DocumentError> {
    open(&format!("document-test-{}", uuid::Uuid::new_v4()), actor).await
}

fn actor(value: u8) -> ActorId {
    ActorId::from(vec![value; 16])
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn reload_then_append_writes_one_new_change() {
    moksha_test_storage::install();
    let name = format!("document-reload-append-{}", uuid::Uuid::new_v4());
    let document = open(&name, actor(1)).await.expect("open document");
    document
        .change_best_effort(|document| document.put(ROOT, "first", "one").map_err(Into::into))
        .await
        .expect("write first change");
    assert_eq!(document.log_records().expect("read log").len(), 1);
    drop(document);

    let document = open(&name, actor(1)).await.expect("reload document");
    document
        .change_best_effort(|document| document.put(ROOT, "second", "two").map_err(Into::into))
        .await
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
async fn an_orphan_survives_reload_and_resolves_with_its_dependency() {
    moksha_test_storage::install();
    let source = temporary(actor(2)).await.expect("open source");
    source
        .change_best_effort(|document| document.put(ROOT, "first", "one").map_err(Into::into))
        .await
        .expect("write dependency");
    source
        .change_best_effort(|document| document.put(ROOT, "second", "two").map_err(Into::into))
        .await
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
    let target = open(&name, actor(3)).await.expect("open target");
    target
        .receive(changes[1].clone())
        .await
        .expect("queue orphan");
    drop(target);
    let target = open(&name, actor(3)).await.expect("reload orphan");
    target
        .receive(changes[0].clone())
        .await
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
async fn a_skipped_blob_id_is_durable_and_idempotent() {
    moksha_test_storage::install();
    let name = format!("document-skipped-blob-{}", uuid::Uuid::new_v4());
    let document = open(&name, actor(5)).await.expect("open document");
    document.skip([7; 32]).await.expect("record skipped blob");
    document.skip([7; 32]).await.expect("repeat skipped blob");
    assert_eq!(document.log_records().expect("read log").len(), 1);
    drop(document);

    let document = open(&name, actor(5)).await.expect("reload document");
    assert_eq!(
        document.log_records().expect("read reloaded log")[0].record,
        Record::SkippedBlob { blob_id: [7; 32] }
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_refused_best_effort_change_stays_usable_and_heals_on_the_next_write() {
    moksha_test_storage::install();
    let name = format!("document-best-effort-{}", uuid::Uuid::new_v4());
    let document = open(&name, actor(4)).await.expect("open document");
    moksha_test_storage::fail_writes(1);
    document
        .change_best_effort(|document| document.put(ROOT, "first", "one").map_err(Into::into))
        .await
        .expect("keep the change in memory");
    assert!(!document.diagnostics().await.expect("read diagnostics").durable);
    assert_eq!(document.log_records().expect("read log").len(), 1);
    document
        .read(|document| {
            assert!(document.get(ROOT, "first")?.is_some());
            Ok(())
        })
        .expect("read the change from memory");

    document
        .change_best_effort(|document| document.put(ROOT, "second", "two").map_err(Into::into))
        .await
        .expect("write after storage recovered");
    assert!(document.diagnostics().await.expect("read diagnostics").durable);
    drop(document);

    let document = open(&name, actor(4)).await.expect("reload document");
    assert_eq!(document.log_records().expect("read log").len(), 2);
    document
        .read(|document| {
            assert!(document.get(ROOT, "first")?.is_some());
            assert!(document.get(ROOT, "second")?.is_some());
            Ok(())
        })
        .expect("read the healed document");
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn ensure_durable_writes_a_refused_change() {
    moksha_test_storage::install();
    let name = format!("document-ensure-durable-{}", uuid::Uuid::new_v4());
    let document = open(&name, actor(6)).await.expect("open document");
    moksha_test_storage::fail_writes(2);
    document
        .change_best_effort(|document| document.put(ROOT, "first", "one").map_err(Into::into))
        .await
        .expect("keep the change in memory");
    let err = document
        .ensure_durable()
        .await
        .expect_err("ensure_durable must fail while storage fails");
    assert!(
        matches!(err, DocumentError::Log(LogError::Storage(_))),
        "unexpected error: {err:?}"
    );
    assert!(!document.diagnostics().await.expect("read diagnostics").durable);

    document.ensure_durable().await.expect("flush after recovery");
    assert!(document.diagnostics().await.expect("read diagnostics").durable);
    drop(document);

    let document = open(&name, actor(6)).await.expect("reload document");
    assert_eq!(document.log_records().expect("read log").len(), 1);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_refused_required_change_leaves_the_document_unchanged() {
    moksha_test_storage::install();
    let name = format!("document-required-{}", uuid::Uuid::new_v4());
    let document = open(&name, actor(7)).await.expect("open document");
    moksha_test_storage::fail_writes(1);
    let err = document
        .change_durable(|document| document.put(ROOT, "lost", "one").map_err(Into::into))
        .await
        .expect_err("required change must fail");
    assert!(
        matches!(err, DocumentError::Log(LogError::Storage(_))),
        "unexpected error: {err:?}"
    );
    assert!(document.diagnostics().await.expect("read diagnostics").durable);
    assert!(document.log_records().expect("read log").is_empty());
    document
        .read(|document| {
            assert!(document.get(ROOT, "lost")?.is_none());
            Ok(())
        })
        .expect("read the unchanged document");

    document
        .change_durable(|document| document.put(ROOT, "kept", "two").map_err(Into::into))
        .await
        .expect("write after the refusal");
    drop(document);

    let document = open(&name, actor(7)).await.expect("reload document");
    assert_eq!(document.log_records().expect("read log").len(), 1);
    document
        .read(|document| {
            assert!(document.get(ROOT, "lost")?.is_none());
            assert!(document.get(ROOT, "kept")?.is_some());
            Ok(())
        })
        .expect("read the reloaded document");
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_refused_required_receive_leaves_the_document_unchanged() {
    moksha_test_storage::install();
    let mut source = AutoCommit::new();
    for value in [1, 2] {
        source.put(ROOT, "remote", value).expect("write source");
        source.commit();
    }
    let changes: Vec<_> = source
        .get_changes(&[])
        .iter()
        .map(|change| change.raw_bytes().to_vec())
        .collect();
    let document = temporary(actor(8)).await.expect("open document");
    moksha_test_storage::fail_writes(1);
    let err = document
        .receive_all_durable(changes.clone())
        .await
        .expect_err("required receive must fail");
    assert!(
        matches!(err, DocumentError::Log(LogError::Storage(_))),
        "unexpected error: {err:?}"
    );
    assert!(document.log_records().expect("read log").is_empty());
    document
        .read(|document| {
            assert!(document.get(ROOT, "remote")?.is_none());
            Ok(())
        })
        .expect("read the unchanged document");

    document
        .receive_all_durable(changes)
        .await
        .expect("receive after the refusal");
    assert_eq!(document.log_records().expect("read log").len(), 2);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_change_that_landed_after_an_error_is_replaced_by_the_next_write() {
    moksha_test_storage::install();
    let name = format!("document-landed-{}", uuid::Uuid::new_v4());
    let document = open(&name, actor(9)).await.expect("open document");
    moksha_test_storage::land_then_fail_writes(1);
    let err = document
        .change_durable(|document| document.put(ROOT, "landed", "one").map_err(Into::into))
        .await
        .expect_err("required change must fail");
    assert!(
        matches!(err, DocumentError::Log(LogError::Storage(_))),
        "unexpected error: {err:?}"
    );
    document
        .change_durable(|document| document.put(ROOT, "next", "two").map_err(Into::into))
        .await
        .expect("write after the unknown outcome");
    drop(document);

    let document = open(&name, actor(9)).await.expect("reload document");
    assert_eq!(document.log_records().expect("read log").len(), 1);
    document
        .read(|document| {
            assert!(document.get(ROOT, "landed")?.is_none());
            assert!(document.get(ROOT, "next")?.is_some());
            Ok(())
        })
        .expect("read the reloaded document");
}
