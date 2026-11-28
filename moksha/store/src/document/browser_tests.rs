use super::*;
use crate::log::Record;
use automerge::{transaction::Transactable, ReadDoc, ROOT};

async fn open(name: &str, actor: ActorId) -> Result<Document> {
    Document::open(name, actor, || Ok(())).await
}

async fn temporary(actor: ActorId) -> Result<Document> {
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
        .change(|document| document.put(ROOT, "first", "one").map_err(Into::into))
        .await
        .expect("write first change");
    assert_eq!(document.log_records().expect("read log").len(), 1);
    drop(document);

    let document = open(&name, actor(1)).await.expect("reload document");
    document
        .change(|document| document.put(ROOT, "second", "two").map_err(Into::into))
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
        .change(|document| document.put(ROOT, "first", "one").map_err(Into::into))
        .await
        .expect("write dependency");
    source
        .change(|document| document.put(ROOT, "second", "two").map_err(Into::into))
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
async fn a_failed_change_append_drops_the_document() {
    moksha_test_storage::install();
    let document = temporary(actor(4)).await.expect("open document");
    document.close_log_for_test();
    assert!(document
        .change(|document| document.put(ROOT, "first", "one").map_err(Into::into))
        .await
        .is_err());
    assert!(document.read(|_| Ok(())).is_err());
    assert!(document
        .change(|document| document.put(ROOT, "second", "two").map_err(Into::into))
        .await
        .is_err());
}
